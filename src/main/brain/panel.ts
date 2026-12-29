import type { Panel, Rescue, TroubleRule } from '../../shared/types'
import type { Db } from '../db'
import type { Budget } from './budget'

/** What the screen shows next to a task, read from the database. */
export function panelOf(db: Db, budget: Budget, task: string, limit: number): Omit<Panel, 'notes' | 'verified' | 'suggestions' | 'tryout'> {
  return {
    taskId: task,
    rescues: {
      limit, list: db.all('SELECT * FROM rescues WHERE task_id = ? ORDER BY id DESC', task).map((r): Rescue => {
        const c = db.get("SELECT coalesce(sum(coalesce(tokens_in, 0) + coalesce(tokens_out, 0)), 0) tokens, coalesce(sum(cost), 0) usd, coalesce(sum(local = 0 AND cost IS NULL AND outcome = 'ok'), 0) unpriced, coalesce(min(local), 1) local FROM model_calls WHERE task_id = ? AND role = 'rescue' AND id > ? AND id <= ?", task, r.first_call, r.last_call)!
        const restored = JSON.parse(r.restored)
        return { id: r.id, at: r.at, rule: r.rule, why: r.why, model: r.model, state: r.state, report: r.report, answer: JSON.parse(r.answer), message: r.message, problem: r.problem, restored: restored && { files: restored.files, taken: restored.taken }, cost: { usd: c.unpriced ? null : c.usd, tokens: c.tokens, local: !!c.local } }
      })
    },
    final: JSON.parse(db.get('SELECT final FROM tasks WHERE id = ?', task)?.final ?? 'null'),
    troubles: db.all('SELECT * FROM troubles WHERE task_id = ? ORDER BY id DESC', task).map((r) => ({ id: r.id, at: r.at, rule: r.rule as TroubleRule, found: r.found, action: r.action })),
    log: db.all('SELECT * FROM model_calls WHERE task_id = ? ORDER BY id DESC LIMIT 300', task).map((r) => ({ id: r.id, at: r.at, model: r.model_label, role: r.role, outcome: r.outcome, input: r.tokens_in, cached: r.cached, output: r.tokens_out, ms: r.ms, detail: r.detail })),
    spend: budget.spend(task),
    sources: db.all(`SELECT model_ref, model_label, host, min(local) local, group_concat(DISTINCT role) roles, count(*) calls, count(cost) priced, sum(cost) cost, sum(coalesce(tokens_in, 0) + coalesce(tokens_out, 0)) tokens FROM model_calls WHERE task_id = ? AND (outcome = 'ok' OR coalesce(tokens_out, 0) > 0) GROUP BY model_ref, model_id, host ORDER BY min(id)`, task)
      .map((r) => ({ modelRef: r.model_ref, model: r.model_label, host: r.host, local: !!r.local, roles: r.roles.split(','), calls: r.calls, tokens: r.tokens, cost: r.priced === r.calls ? r.cost : null }))
  }
}
