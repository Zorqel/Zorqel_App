import { z } from 'zod'
import type { ServerInfo } from './setup'
import { PROVIDER_TYPES } from './types'
import type { AttachmentInfo, BrainProject, Chat, Connection, FileDiff, McpPreset, McpServer, Message, Model, Panel, Progress, Project, ProjectNote, ResetPreview, SandboxStatus, SearchHit, Settings, SetupState, Monitor, ShareState, StartCheck, Step, StrataChoice, StrataOffer, StrataState, Task, TestResult, UndoResult, UpdateState, VoiceState } from './types'

const id = z.string().min(1).max(100)
const text = z.string().max(4_000_000)
const name = z.string().trim().min(1).max(200)
const scope = id
const url = z.string().trim().max(2000)
const tri = z.enum(['yes', 'no', 'unknown'])
const price = z.number().min(0).max(100_000).nullable()
const seconds = z.number().int().min(5).max(7200).nullable()
const secrets = z.record(z.string().min(1).max(200), z.string().max(20_000))

const between = (min: number, max: number) => z.number().min(min).max(max).nullable()
const whole = (min: number, max: number) => z.number().int().min(min).max(max).nullable()
const setup = z.object({
  temperature: between(0, 5), topP: between(0, 1), topK: whole(0, 10_000), minP: between(0, 1), presence: between(-2, 2), reasoning: z.string().regex(/^[a-z]{1,20}$/).nullable(), preserve: z.boolean().nullable(),
  maxTokens: whole(1, 1e7), contextLimit: whole(1024, 1e8), prompt: z.object({ text: z.string().max(100_000), on: z.boolean(), chat: z.boolean(), brain: z.boolean() })
})

/** Every message the interface may send. Anything that does not match is rejected in the main process. */
/** folder: where the model goes or is. null: Zorqel's own place. reuse: the files are there already and are only read. */
const modelName = z.string().min(1).max(200)
const place = z.object({ folder: z.string().min(1).max(1000).nullable(), reuse: z.boolean(), id: modelName.optional() })
const taskType = z.enum(['fix', 'feature', 'refactor', 'tests', 'docs', 'other'])

const period = z.enum(['today', 'week', 'all'])
const tag = z.array(z.string().trim().max(30)).max(6), tags = z.object({ languages: tag, frameworks: tag, systems: tag })

export const schemas = {
  'connections.list': z.void(),
  'connections.save': z.object({
    id: id.optional(), name, type: z.enum(PROVIDER_TYPES), baseUrl: url,
    /** For a custom server with an internet address: does the user run it? */
    own: z.boolean().optional(),
    /** undefined keeps the saved key, empty removes it. */
    apiKey: z.string().max(20_000).optional(),
    vpn: z.boolean().optional(), firstSeconds: seconds.optional(), idleSeconds: seconds.optional()
  }),
  'connections.test': id,
  'connections.remove': id,
  'connections.refreshModels': id,
  'models.list': z.void(),
  'models.add': z.object({ connectionId: id, modelId: name }),
  'models.update': z.object({ id, tools: tri, images: tri, reasoning: tri, contextSize: z.number().int().positive().max(1e9).nullable(), priceIn: price, priceOut: price }),
  'models.check': id,
  'models.remove': id,
  'models.setup': z.object({ id, setup }),
  'models.server': id,
  'models.monitor': id,
  'models.tokens': z.object({ id, text: z.string().max(200_000) }),
  'chats.list': z.void(),
  'chats.create': z.object({ projectId: id.nullable(), modelRef: id.nullable(), adopt: z.boolean().optional() }),
  'chats.update': z.object({ id, title: name.optional(), pinned: z.boolean().optional(), modelRef: id.optional(), projectId: id.nullable().optional() }),
  'chats.remove': id,
  'chats.messages': id,
  'chats.search': z.string().max(500),
  'chats.export': id,
  'chats.send': z.object({ chatId: id, text, attachmentIds: z.array(id).max(20), modelRef: id }),
  'chats.retry': z.object({ messageId: id, modelRef: id }),
  'chats.edit': z.object({ messageId: id, text, modelRef: id }),
  'chats.selectVersion': id,
  'chats.fork': id,
  'chats.stop': id,
  'attachments.add': z.object({ name, mime: z.string().max(200), kind: z.enum(['text', 'pdf', 'image']), text: text.nullable(), data: z.instanceof(Uint8Array).nullable() }),
  'attachments.data': id,
  'voice.get': z.void(),
  'voice.install': z.enum(['small', 'base']),
  'voice.stop': z.void(),
  'voice.remove': z.void(),
  /** 16-bit sound, 16,000 values per second, at most five minutes. */
  'voice.hear': z.instanceof(Uint8Array).refine((d) => d.byteLength <= 9_700_000, 'The recording is too long.'),
  'projects.list': z.void(),
  'projects.save': z.object({ id: id.optional(), name, instructions: z.string().max(200_000) }),
  'projects.remove': id,
  'projects.addFile': z.object({ projectId: id, name, text }),
  'projects.removeFile': id,
  'mcp.list': z.void(),
  'mcp.save': z.object({
    id: id.optional(), name, transport: z.enum(['stdio', 'http']), command: z.string().trim().max(2000),
    args: z.array(z.string().max(4000)).max(100), url, secrets: secrets.optional()
  }),
  'mcp.setEnabled': z.object({ id, enabled: z.boolean() }),
  'mcp.remove': id,
  'mcp.presets': z.void(),
  'mcp.usePreset': z.object({ presetId: z.string().min(1).max(40), enabled: z.boolean(), option: z.string().trim().min(1).max(2000).optional() }),
  /** group: the id of a tool server, or "edits" or "shell" for a project. scope: a chat, a task, or one that has no id yet. */
  'tools.permit': z.object({ group: z.union([id, z.enum(['edits', 'shell', 'packages'])]), mode: z.enum(['ask', 'here', 'always']), scope, projectId: id.optional() }),
  'tools.here': scope,
  'models.context': id,
  'models.show': z.object({ id, show: z.boolean().nullable() }),
  'models.rename': z.object({ id, alias: z.string().trim().min(1).max(60).nullable() }),
  'approvals.reply': z.object({ id, decision: z.enum(['once', 'always', 'deny']) }),
  'settings.get': z.void(),
  'settings.set': z.object({ theme: z.enum(['system', 'light', 'dark']), defaultModel: id.nullable(), enterSends: z.boolean(), sidebar: z.boolean(), brain: z.object({
    taskUsd: z.number().min(0).max(10_000), dayUsd: z.number().min(0).max(10_000), taskTokens: z.number().int().min(0).max(1e9), dayTokens: z.number().int().min(0).max(1e9),
    sameCalls: z.number().int().min(2).max(50), sameErrors: z.number().int().min(2).max(50), fixAttempts: z.number().int().min(1).max(50), idleMinutes: z.number().min(0.5).max(600), unfinished: z.number().int().min(1).max(20), thinkingTokens: z.number().int().min(500).max(1e6), thinkingPart: z.number().int().min(500).max(1e6), thinkingMinutes: z.number().min(0.5).max(240),
    rescues: z.number().int().min(0).max(50), rescueAuto: z.boolean(), finalCheck: z.boolean(),
    notes: z.boolean(), noteTokens: z.number().int().min(100).max(8000),
    askFirst: z.boolean(), eyes: id.nullable(), runMinutes: z.number().min(0.5).max(600), runMemoryMb: z.number().int().min(256).max(1_000_000), runProcesses: z.number().int().min(5).max(5000)
  }) }),
  'brain.projects': z.void(),
  'brain.pickFolder': z.void(),
  'brain.addProject': z.object({ folder: z.string().min(1).max(2000), localOnly: z.boolean() }),
  'brain.updateProject': z.object({ id, name: name.optional(), edits: z.enum(['ask', 'always']).optional(), shell: z.enum(['ask', 'always']).optional(), packages: z.enum(['ask', 'always']).optional(), localOnly: z.boolean().optional(), rescue: id.nullable().optional(), commands: z.array(z.string().trim().min(1).max(4000)).max(200).optional(), sites: z.array(z.string().min(1).max(260)).max(500).optional(), online: z.boolean().optional() }),
  'brain.removeProject': id,
  'brain.check': z.object({ projectId: id, modelRef: id, rescueRef: id.nullable().optional(), plannerRef: id.optional() }),
  'brain.consent': z.object({ projectId: id, connectionId: id }),
  'brain.tasks': z.void(),
  'brain.steps': id,
  /** rescueRef: asked when the main model is stuck. plannerRef: this model splits the task into steps. */
  'brain.start': z.object({ projectId: id, modelRef: id, rescueRef: id.nullable().optional(), text, plannerRef: id.optional(), attachmentIds: z.array(id).max(20).optional() }),
  'brain.send': z.object({ taskId: id, modelRef: id, rescueRef: id.nullable().optional(), text, attachmentIds: z.array(id).max(20).optional() }),
  'brain.decide': z.object({ taskId: id, id, choice: z.string().min(1).max(40), modelRef: id.optional(), note: z.string().max(4000).optional(), answers: z.array(z.string().max(2000)).max(10).optional() }),
  'brain.panel': id,
  'brain.refreshPanel': id,
  'brain.setType': z.object({ taskId: id, type: taskType }),
  /** null: the general lessons. */
  'brain.notes': id.nullable(),
  'brain.approveNote': z.number().int().positive(),
  'brain.moveNote': z.object({ id: z.number().int().positive(), projectId: id.nullable() }),
  'brain.exportNotes': id.nullable(),
  'brain.importNotes': id.nullable(),
  'brain.saveNote': z.object({ id: z.number().int().positive().optional(), projectId: id.nullable(), tags: tags.optional(), situation: z.string().trim().min(1).max(1000), wrong: z.string().trim().max(1000), worked: z.string().trim().min(1).max(1000), category: z.enum(['tests', 'build', 'ui', 'database', 'network', 'files', 'logic', 'other']), enabled: z.boolean() }),
  'brain.removeNote': z.number().int().positive(),
  'brain.progress': z.object({ type: taskType.nullable() }),
  'brain.resetPreview': period,
  'brain.exportProgress': period,
  'brain.resetProgress': period,
  'brain.export': id,
  'brain.errors': id,
  /** Ask the rescue model now. */
  'brain.askNow': id,
  /** Takes back that Zorqel restored a better version. */
  'brain.takeBack': z.object({ taskId: id, rescueId: z.number().int().positive() }),
  'brain.stop': id,
  'brain.openFolder': id,
  'brain.picture': z.number().int().positive(),
  'sandbox.status': z.void(),
  'update.get': z.void(),
  'update.check': z.void(),
  'update.auto': z.boolean(),
  'update.download': z.void(),
  'update.install': z.void(),
  'setup.get': z.void(),
  'setup.accept': z.void(),
  'setup.check': z.void(),
  'setup.repair': z.void(),
  'setup.update': z.void(),
  'setup.addTool': z.enum(['python', 'node', 'git']),
  'setup.removeTool': z.enum(['python', 'node', 'git']),
  'brain.reply': z.object({ id, decision: z.enum(['once', 'always', 'deny']), note: z.string().max(4000).optional() }),
  'brain.diff': z.object({ taskId: id, file: z.string().min(1).max(4000) }),
  'brain.undo': z.object({ taskId: id, files: z.array(z.string().max(4000)).max(50_000).nullable(), force: z.array(z.string().max(4000)).max(50_000) }),
  'brain.accept': id,
  'brain.removeTask': id,
  'strata.get': z.void(),
  'strata.models': z.void(),
  'strata.offer': place,
  'strata.pick': z.object({ reuse: z.boolean(), id: modelName.optional() }),
  /** null: go on with what was chosen before. */
  'strata.addOwn': z.enum(['folder', 'file']),
  'strata.install': place.nullable(),
  /** Another installed model. */
  'strata.use': modelName,
  'strata.start': z.void(),
  'strata.stop': z.void(),
  'strata.restart': z.void(),
  'strata.back': z.void(),
  'strata.idle': z.number().int().min(0).max(1440),
  /** Checked by the same list that the page shows. */
  'strata.settings': z.record(z.string().max(60), z.union([z.string().max(60), z.number(), z.boolean(), z.null()])),
  'strata.speed': z.void(),
  /** files: also the model, when Zorqel downloaded it. */
  'strata.remove': z.object({ files: z.boolean(), id: modelName.optional() }),
  'strata.monitor': z.void(),
  'share.get': z.void(),
  'share.on': z.object({ network: z.string().min(1).max(200) }),
  'share.off': z.void(),
  'share.key': z.void(),
  /** own: the user's own key. Without it, a random one. */
  'share.newKey': z.object({ own: z.string().max(1000).optional() }),
  'share.port': z.number().int().min(1024).max(65_535),
  'share.otherPort': z.void(),
  'share.choose': z.object({ keepAwake: z.boolean().optional(), startWithWindows: z.boolean().optional() }),
  'preview.create': z.object({ kind: z.enum(['html', 'svg']), source: text }),
  'app.info': z.void(),
  'app.openLink': url
} as const

export type Channel = keyof typeof schemas
export type Payload<C extends Channel> = z.infer<(typeof schemas)[C]>

export interface Results {
  'connections.list': Connection[]
  'connections.save': Connection
  'connections.test': TestResult
  'connections.remove': void
  'connections.refreshModels': TestResult
  'models.list': Model[]
  'models.add': Model
  'models.update': Model
  'models.check': { model: Model; notes: string[] }
  'models.remove': void
  'models.setup': void
  'models.server': ServerInfo
  /** null: this server has none. */
  'models.monitor': Monitor | null
  'models.tokens': { count: number; exact: boolean }
  'chats.list': Chat[]
  'chats.create': Chat
  'chats.update': Chat
  'chats.remove': void
  'chats.messages': Message[]
  'chats.search': SearchHit[]
  'chats.export': string | null
  'chats.send': void
  'chats.retry': void
  'chats.edit': void
  'chats.selectVersion': void
  'chats.fork': Chat
  'chats.stop': void
  'attachments.add': AttachmentInfo
  'attachments.data': Uint8Array | null
  'voice.get': VoiceState
  'voice.install': void
  'voice.stop': void
  'voice.remove': void
  'voice.hear': string
  'projects.list': Project[]
  'projects.save': Project
  'projects.remove': void
  'projects.addFile': Project
  'projects.removeFile': void
  'mcp.list': McpServer[]
  'mcp.save': McpServer
  'mcp.setEnabled': void
  'mcp.remove': void
  'mcp.presets': McpPreset[]
  'mcp.usePreset': void
  'tools.permit': void
  'tools.here': string[]
  'models.context': void
  'models.show': void
  'models.rename': void
  'approvals.reply': void
  'settings.get': Settings
  'settings.set': Settings
  'brain.projects': BrainProject[]
  'brain.pickFolder': string | null
  'brain.addProject': BrainProject
  'brain.updateProject': BrainProject
  'brain.removeProject': void
  'brain.check': StartCheck
  'brain.consent': void
  'brain.tasks': Task[]
  'brain.steps': Step[]
  'brain.start': Task
  'brain.send': void
  'brain.decide': void
  'brain.panel': Panel
  'brain.refreshPanel': void
  'brain.setType': void
  'brain.notes': ProjectNote[]
  'brain.saveNote': void
  'brain.removeNote': void
  'brain.approveNote': void
  'brain.moveNote': void
  'brain.exportNotes': string | null
  'brain.importNotes': { added: number; skipped: string[] } | null
  'brain.resetPreview': ResetPreview
  'brain.exportProgress': string | null
  'brain.resetProgress': void
  'brain.progress': Progress
  'brain.export': string | null
  'brain.errors': string | null
  'brain.askNow': void
  'brain.takeBack': UndoResult
  'brain.stop': void
  'brain.openFolder': void
  'brain.picture': string
  'sandbox.status': SandboxStatus
  'update.get': UpdateState
  'update.check': UpdateState
  'update.auto': UpdateState
  'update.download': void
  'update.install': void
  'setup.get': SetupState
  'setup.accept': SetupState
  'setup.check': SetupState
  'setup.repair': SetupState
  'setup.update': void
  'setup.addTool': SetupState
  'setup.removeTool': SetupState
  'brain.reply': void
  'brain.diff': FileDiff
  'brain.undo': UndoResult
  'brain.accept': void
  'brain.removeTask': void
  'strata.get': StrataState
  'strata.models': StrataChoice[]
  'strata.offer': StrataOffer
  /** reuse: the model is already there. */
  'strata.pick': { folder: string; reuse: boolean } | null
  /** The id of the model, or null when nothing was chosen. */
  'strata.addOwn': string | null
  'strata.install': void
  'strata.use': void
  'strata.start': void
  'strata.stop': void
  'strata.restart': void
  'strata.back': void
  'strata.idle': void
  'strata.settings': void
  'strata.speed': void
  'strata.remove': void
  'strata.monitor': Monitor
  'share.get': ShareState
  'share.on': void
  'share.off': void
  'share.key': string
  'share.newKey': void
  'share.port': void
  'share.otherPort': void
  'share.choose': void
  'preview.create': string
  'app.info': { version: string; dataFolder: string; encryption: boolean }
  'app.openLink': void
}

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string }
