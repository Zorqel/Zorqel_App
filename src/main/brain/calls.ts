import type { BrainProject, ErrorInfo, Model, Usage } from '../../shared/types'
import type { Connections } from '../connections'
import type { Db } from '../db'
import type { Gateway, GatewayEvent, GatewayRequest } from '../gateway'
import { explain, ModelError, type Turn } from '../providers/common'
import type { Budget, Reservation } from './budget'
import { removeSecrets } from './redact'

export type Role = 'main' | 'rescue' | 'final' | 'note' | 'planner' | 'handover' | 'eyes' | 'questions'
export interface Caller { task: string; project: BrainProject; role: Role; modelRef: string }
export interface CallResult { usage: Usage | null; ms: number; outcome: 'ok' | 'stopped' | ErrorInfo['code']; /** Bytes of reply that arrived. */ received: number; /** What went wrong, with the provider's own words. */ detail?: string }
export interface Grant { model: Model; cloud: boolean; anthropic: boolean; prepare(request: GatewayRequest): GatewayRequest; done(result: CallResult): void }

const BILLED = ['ok', 'stopped', 'dropped', 'timeout', 'cut_off', 'bad_response', 'refused']

/** Every model call for a task passes here, whoever makes it: privacy rules, spending limits, and the record of who influenced the task. */
export class ModelCalls {
  constructor(private db: Db, private connections: Connections, private gateway: Gateway, private budget: Budget, private changed: (task: string) => void) {}

  /** Where a model runs, and whether this project's code may go there. */
  route(project: BrainProject, modelRef: string): { model: Model; connection: { id: string; name: string; type: string }; host: string; cloud: boolean; allowed: boolean } {
    const model = this.connections.model(modelRef), c = this.connections.list().find((x) => x.id === model.connectionId)!
    const cloud = !c.own, host = new URL(c.baseUrl).host
    if (cloud && project.localOnly) throw new ModelError('unsupported', `"${project.name}" is set to local only, and ${model.name} runs in the cloud. Choose a local model, or change the project's settings.`)
    const allowed = !cloud || !!this.db.get('SELECT 1 FROM cloud_consents WHERE project_id = ? AND connection_id = ? AND host = ?', project.id, c.id, host)
    return { model, connection: { id: c.id, name: c.name, type: c.type }, host, cloud, allowed }
  }

  /** Checked again for each call, so a changed setting takes effect at once. */
  grant({ task, project, role, modelRef }: Caller): Grant {
    const { model, connection, host, cloud, allowed } = this.route(project, modelRef)
    if (!allowed) throw new ModelError('unsupported', `Code from this project may not be sent to ${connection.name} yet.`)
    let held: Reservation | null = null
    return {
      model, cloud, anthropic: connection.type === 'anthropic',
      prepare: (request) => {
        if (!cloud) return request
        const wanted = request.maxTokens ?? Math.min(model.maxOutput ?? 16_384, 16_384)
        held = this.budget.reserve(task, { in: model.priceIn, out: model.priceOut }, Buffer.byteLength(JSON.stringify([request.system, request.turns, request.tools])), wanted)
        return { ...request, maxTokens: held.maxTokens }
      },
      done: ({ usage, ms, outcome, received, detail }) => {
        held?.settle(usage, received, BILLED.includes(outcome) || received > 0)
        if (!this.db.raw.isOpen || !this.db.get('SELECT 1 FROM tasks WHERE id = ?', task)) return
        this.db.run('INSERT INTO model_calls (task_id, at, role, model_ref, model_label, model_id, host, tokens_in, tokens_out, cost, ms, outcome, local, received, cached, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          task, Date.now(), role, modelRef, model.name, model.modelId, host,
          usage && usage.input !== null ? usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) : null, usage?.output ?? null, usage?.cost ?? null, Math.round(ms), outcome, cloud ? 0 : 1, received, usage?.cacheRead ?? null, detail ?? '')
        this.changed(task)
      }
    }
  }

  /** A complete call for the rescue model or the planner. The main model's calls come through the endpoint and use `grant` directly. */
  async *stream(caller: Caller, request: Omit<GatewayRequest, 'modelRef'>, signal: AbortSignal): AsyncGenerator<GatewayEvent> {
    const grant = this.grant(caller), began = Date.now()
    let received = 0, usage: Usage | null = null, outcome: CallResult['outcome'] = 'stopped', detail = ''
    try {
      const ready = grant.prepare({ ...(grant.cloud ? clean(request) : request), modelRef: caller.modelRef })
      for await (const e of this.gateway.stream(ready, signal)) {
        if (e.type === 'done') { usage = e.usage; outcome = 'ok' } else received += Buffer.byteLength(e.text)
        yield e
      }
    } catch (e) { outcome = signal.aborted ? 'stopped' : e instanceof ModelError ? e.code : 'internal'; if (outcome !== 'stopped') detail = explain(e); throw e } finally { if (outcome !== 'limit') grant.done({ usage, ms: Date.now() - began, outcome, received, detail }) }
  }
}

function clean(request: Omit<GatewayRequest, 'modelRef'>): Omit<GatewayRequest, 'modelRef'> {
  const turns = request.turns.map((t): Turn => t.role === 'tool' ? { ...t, results: t.results.map((r) => ({ ...r, text: removeSecrets(r.text) })) } : { ...t, text: removeSecrets(t.text) })
  return { ...request, system: removeSecrets(request.system), turns }
}
