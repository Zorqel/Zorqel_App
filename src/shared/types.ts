import type { LoadKey, LoadSettings, Measured } from './load'
import type { ModelSetup } from './setup'

export const PROVIDER_TYPES = ['anthropic', 'openai', 'gemini', 'deepseek', 'mistral', 'openrouter', 'custom'] as const
export type ProviderType = (typeof PROVIDER_TYPES)[number]
export type Tri = 'yes' | 'no' | 'unknown'

/** The connection of the model that Zorqel runs itself. */
export const BUILT_IN = 'built-in'
export type SettingsTab = 'Connections' | 'Models' | 'Tools' | 'Brain' | 'Sandbox' | 'General'

export interface Connection {
  id: string
  name: string
  type: ProviderType
  baseUrl: string
  hasKey: boolean
  /** Runs on the user's own hardware. Everything else is cloud: it needs consent, and spending limits apply. */
  own: boolean
  /** The user says that plain http is safe here, because a VPN encrypts it. */
  vpn: boolean
  /** Seconds to wait for the first answer, and between two pieces. null uses Zorqel's values. */
  firstSeconds: number | null; idleSeconds: number | null
}

export interface Model {
  id: string
  connectionId: string
  modelId: string
  /** The user's own name, or the one from the provider. */
  name: string
  alias: string | null
  source: 'fetched' | 'manual'
  streaming: Tri
  tools: Tri
  images: Tri
  reasoning: Tri
  contextSize: number | null
  /** The context size was read from the running server. */
  contextLive: boolean
  own: boolean
  maxOutput: number | null
  /** US dollars per million tokens; null means unknown. */
  priceIn: number | null
  priceOut: number | null
  priceSource: 'provider' | 'models.dev' | 'built-in' | 'user' | null
  /** Why it is left out of the lists, or null when it is shown. */
  hidden: HiddenReason | 'user' | null
  /** The user's own choice. null follows the rules. */
  show: boolean | null
  setup: ModelSetup
}
/** other_use: not for conversations. old: replaced or being switched off. duplicate: the same model under another name. */
/** unused: another built-in model is in use now. */
export type HiddenReason = 'other_use' | 'old' | 'duplicate' | 'unused'

export interface AttachmentInfo {
  id: string
  name: string
  kind: 'text' | 'pdf' | 'image'
  mime: string
  size: number
}

export interface ErrorInfo {
  code:
    | 'auth' | 'billing' | 'rate_limit' | 'timeout' | 'dropped' | 'offline' | 'not_found' | 'context'
    | 'refused' | 'bad_request' | 'server' | 'bad_response' | 'unsupported' | 'cut_off' | 'tool_limit' | 'limit' | 'internal'
  message: string
  detail?: string
}

export interface Usage {
  input: number | null
  output: number | null
  cacheRead?: number
  cacheWrite?: number
  /** Tokens of the last request and its reply. The other numbers cover all requests of a reply that used tools. */
  context?: number
  /** Estimated US dollars; null means unknown. */
  cost: number | null
}

/** ask: every time. here: in this chat or task, until Zorqel closes. always: everywhere, until the user changes it. */
export type Permission = 'ask' | 'here' | 'always'
/** since: when this phase began. perSecond is an estimate while a reply is written. */
export interface Speed { phase: 'reading' | 'thinking' | 'writing' | 'preparing'; since: number; perSecond: number | null; /** How much of the request the server has read, from 0 to 1. */ read?: number }
/** ms leaves out the time spent waiting for the user. */
export interface Timing { ms: number; thinkingMs: number; perSecond: number | null }

export interface ToolActivity {
  id: string
  server: string
  tool: string
  input: string
  output: string | null
  status: 'waiting' | 'running' | 'done' | 'failed' | 'denied'
}

export type MessageStatus = 'streaming' | 'complete' | 'stopped' | 'error'

export interface Message {
  id: string
  chatId: string
  parentId: string | null
  role: 'user' | 'assistant'
  text: string
  reasoning: string
  tools: ToolActivity[]
  attachments: AttachmentInfo[]
  modelRef: string | null
  modelLabel: string | null
  status: MessageStatus
  error: ErrorInfo | null
  usage: Usage | null
  timing: Timing | null
  createdAt: number
  /** Other versions of this message, oldest first, including itself. */
  versions: string[]
}

export interface Chat {
  id: string
  title: string
  projectId: string | null
  modelRef: string | null
  pinned: boolean
  createdAt: number
  updatedAt: number
}

export interface SearchHit { chat: Chat; snippet: string }
export interface ProjectFile { id: string; name: string; size: number }
export interface Project { id: string; name: string; instructions: string; files: ProjectFile[] }

export interface McpServer {
  id: string
  name: string
  transport: 'stdio' | 'http'
  command: string
  args: string[]
  url: string
  enabled: boolean
  /** Set for a server from Zorqel's own list, with its chosen folder. */
  preset: string | null; option: string
  /** always: its tools run without asking, in every chat and task. */
  mode: Exclude<Permission, 'here'>
  /** An online service, so it is not offered in local-only projects. */
  web: boolean
  /** Names only. Values are encrypted and never sent to the interface. */
  secretNames: string[]
  state: 'off' | 'connecting' | 'ready' | 'error'
  error: string | null
  tools: { name: string; description: string }[]
}

/** progress: a part of 1 while it is downloaded. ready: it is downloaded and checked. */
export interface UpdateState { current: string; auto: boolean; checkedAt: number | null; found: { version: string; size: number; notes: string; page: string } | null; progress: number | null; ready: boolean; error: string }
export interface Settings { theme: 'system' | 'light' | 'dark'; defaultModel: string | null; enterSends: boolean; /** The left sidebar is shown. */ sidebar: boolean; brain: BrainSettings }

export interface TestResult { ok: boolean; message: string; modelCount?: number; /** How long the server took to answer. */ ms?: number }

/** paused: the installation can go on. asleep: loads by itself with the next message. */
export type StrataPhase = 'none' | 'paused' | 'installing' | 'stopped' | 'asleep' | 'starting' | 'ready' | 'stopping' | 'failed'
/** The model that Zorqel runs itself. */
export interface StrataState {
  phase: StrataPhase
  /** What this is about: the model in use, or the one that is being installed. */
  id: string; name: string; build: string
  /** Of the engine this model runs with. null: the model is not installed yet. */
  version: string | null
  /** The engine has a number of its own. This gives it for each version of Strata, as shown to the user. */
  engines: Record<string, string>
  /** The model in use, all that are installed, and one whose installation is not done. */
  chosen: string | null; installed: string[]; pending: string | null
  /** The version to go back to. */
  previous: string | null
  /** A tested version that is newer than the installed one. */
  newer: string | null
  /** What it does now, or why it failed. */
  text: string; done: number; total: number
  /** Seconds, as far as that can be said. */
  left: number | null
  /** Memory was short, so it runs with less. */
  lowered: boolean
  /** What runs with less than was chosen, in words. Only known since the last start. */
  less: string[]
  settings: LoadSettings
  /** The last settings it loaded with. */
  worked: LoadSettings | null
  /** Measured on this device, the newest first. */
  speeds: Measured[]
  /** What this model offers. drafting: recommended tokens ahead, 0 when it has none. pictures.size: bytes to download first. */
  can: { drafting: number; pictures: { size: number } | null; context: number; perToken: Record<string, number> | null; /** Its settings. */ fields: LoadKey[]; engine: string }
  /** Where the model's files are, and whether Zorqel downloaded them. */
  folder: string | null; own: boolean
  /** Unloads after so many minutes without use. 0: never. */
  idleMinutes: number
}
/** What the engine reports about itself and the device now. null: it does not say. Speeds are in tokens per second. */
export interface Monitor {
  phase: StrataPhase
  reading: number | null; writing: number | null
  /** The most that fits, and what the running request takes. */
  context: number | null; used: number | null
  active: number | null; waiting: number | null
  /** The last answer that was finished. */
  last: { reading: number | null; writing: number | null; used: number | null } | null
  card: { name: string | null; used: number | null; total: number | null; load: number | null; temperature: number | null } | null
  memory: { used: number | null; total: number | null } | null
}
/** well: all of it is on the graphics card. slow: it shares graphics memory and memory. */
export type Level = 'well' | 'slow' | 'too_big' | 'unsupported'
export interface StrataPart { name: string; by: string; licence: string; page: string; /** Bytes that are still to be downloaded. null: not known for this device. */ size: number | null }
/** One version of a model, in the two menus. */
export interface StrataChoice {
  id: string; /** The model it stands under. */ group: string; model: string; /** Of this version. */ label: string; name: string; build: string; about: string
  /** What must fit into graphics memory and memory, and all that is downloaded. */
  bytes: number; download: number
  /** An estimate for this device. tested: somebody ran exactly this with Zorqel on such a card. */
  level: Level; tested: boolean; reason: string; recommended: boolean
  installed: boolean; /** Its installation is not done. */ begun: boolean
  /** All its files are on this device, looked up just now. folder: where an installed one should have them. */
  downloaded: boolean; folder: string | null
  /** A file that the user added. It is not in the menus. */
  own: boolean
}
/** Everything the user sees before the installation. */
export interface StrataOffer {
  /** A file of the user, which nobody checked. */
  mine: boolean
  level: Level
  /** Somebody ran Zorqel with it on such a card. */
  tested: boolean
  reason: string
  /** Something that may stop it from starting, such as an old driver. */
  note: string | null
  /** Why it cannot be installed there: the disk is too full, or the path too long. */
  problem: string | null
  id: string
  model: StrataPart; engine: StrataPart
  /** Beside the model: for pictures and for drafting. */
  parts: StrataPart[]
  /** Where the model goes, or already is. own: Zorqel downloaded it. fresh: where it goes when nothing is chosen. */
  folder: string; own: boolean; downloaded: boolean; fresh: string
  /** Where the engine goes, and the bytes it needs there. */
  home: string; needs: number
}

/** encrypted: Tailscale protects what is sent. The home network does not. */
export interface ShareNetwork { id: string; address: string; encrypted: boolean }
/** Other devices of the user can use the built-in model. The key is never part of this. */
export interface ShareState {
  on: boolean
  /** waiting: the chosen network is not there now. */
  status: 'off' | 'on' | 'waiting' | 'failed'
  text: string
  networks: ShareNetwork[]; network: string | null; port: number
  /** For the other devices, while it can be reached. */
  address: string | null
  devices: { address: string; /** Requests now. */ active: number; last: number }[]
  keepAwake: boolean
  /** null: only the installed app can do this. */
  startWithWindows: boolean | null
}

export type AppEvent =
  | { type: 'share'; state: ShareState }
  | { type: 'strata'; state: StrataState }
  | { type: 'voice'; state: VoiceState }
  | { type: 'message'; message: Message }
  /** at is where this piece starts, so a piece that arrives twice or late cannot damage the text. */
  | { type: 'delta'; chatId: string; messageId: string; kind: 'text' | 'reasoning'; at: number; text: string }
  | { type: 'chat'; chat: Chat }
  | { type: 'approval'; request: ApprovalRequest }
  | { type: 'approval_closed'; id: string }
  | { type: 'mcp'; servers: McpServer[] }
  | { type: 'models' }
  /** id is a chat or a task. null: the model is not writing now. */
  | { type: 'speed'; id: string; speed: Speed | null }
  | { type: 'task'; task: Task }
  | { type: 'step'; taskId: string; step: Step }
  | { type: 'panel'; panel: Panel }
  | { type: 'projects' }
  | { type: 'update'; state: UpdateState }
  | { type: 'sandbox'; status: SandboxStatus }
  | { type: 'tool'; id: ToolId; done: number; total: number }
  | { type: 'step_delta'; taskId: string; stepId: number; at: number; text: string }

export interface McpPreset {
  id: string; name: string; group: string; by: string; about: string
  /** node and uv: a program on this device. web: an online service. */
  needs: 'node' | 'uv' | 'web'
  option?: { kind: 'folder' | 'token'; label: string; help?: string; link?: string }
  note?: string; source: string
  /** The exact command or address. */
  runs: string
  ready: boolean; missing: string | null
}

export interface ApprovalRequest {
  id: string
  chatId: string
  serverId: string
  server: string
  tool: string
  description: string
  input: string
}

/** small: more exact. base: smaller and faster. */
export type VoiceSize = 'small' | 'base'
export interface VoiceState { installed: VoiceSize | null; /** Is being downloaded. */ getting: VoiceSize | null; done: number; sizes: Record<VoiceSize, number>; error: string }

// ---- Zorqel Brain ----

/** What the main model may do without asking. Risky steps always ask. */
export interface Rules {
  edits: Exclude<Permission, 'here'>
  shell: Exclude<Permission, 'here'>
  /** Packages that stay in the project's own folders, from the known package sites. */
  packages: Exclude<Permission, 'here'>
  /** Exact commands that may run without asking. */
  commands: string[]
}

export interface BrainProject extends Rules {
  id: string
  name: string
  folder: string
  localOnly: boolean
  /** The model that is asked when the main model is stuck. It only gives advice. */
  rescue: string | null
  /** Web sites from which Zorqel may always get files, and that commands may reach. */
  sites: string[]
  /** The sandbox may use the whole internet, but never the home network or this device. Off until the user turns it on. */
  online: boolean
}

export interface PlanStep { text: string; status: 'todo' | 'doing' | 'done' }
export interface ChangedFile { file: string; status: 'added' | 'modified' | 'deleted'; additions: number; deletions: number; binary: boolean; /** Also changed by the user, or by nobody knows whom. */ conflict: boolean }
export interface FileDiff { patch: string; additions: number; deletions: number; binary: boolean }
export interface UndoResult { restored: string[]; kept: string[]; failed: { file: string; reason: string }[] }

export interface Task {
  id: string
  projectId: string
  title: string
  modelRef: string | null
  modelLabel: string
  type: TaskType
  /** The model that is asked when the main model is stuck. */
  rescue: { ref: string; label: string } | null
  /** Where rescue mode is. null: no help was needed. */
  phase: RescuePhase | null
  /** The model is being paused. Zorqel waits for the step that is running. */
  pausing: boolean
  state: 'running' | 'waiting' | 'done' | 'stopped' | 'failed'
  /** open: the changes can still be undone. */
  review: 'none' | 'open' | 'accepted' | 'undone'
  plan: PlanStep[]
  /** Step mode: the model that splits the task, and the steps. */
  planner: { ref: string; label: string } | null
  parts: TaskPart[]
  /** Set while the task waits for a choice by the user. */
  decision: Decision | null
  changes: ChangedFile[]
  /** Files and folders that undo does not cover. */
  skipped: string[]
  /** The cost covers cloud calls only. */
  usage: Usage | null
  /** A cloud model took part. */
  cloud: boolean
  /** Tokens in the main model's last request and reply. */
  context: number | null
  /** How long the last run took. */
  timing: Timing | null
  createdAt: number
  updatedAt: number
}

/** One small step of step mode. by: who finished it. */
export interface TaskPart { title: string; goal: string; test: string; status: 'todo' | 'doing' | 'done'; attempts: number; /** rescue: with advice from the rescue model. */ by?: 'alone' | 'rescue' | 'handover'; model?: string }

/** working: again on its own. solved: a test or a real result showed it. */
export type RescuePhase = 'working' | 'stuck' | 'asking' | 'trying' | 'solved'
/** What the rescue model answers, in at most 300 words. */
export interface Advice { cause: string; approach: string; firstStep: string; check: string }
export interface Rescue {
  id: number; at: number; rule: TroubleRule; why: string; model: string
  /** failed: no answer came. open: the work ended before anything showed whether it helped. */
  state: 'asking' | 'trying' | 'solved' | 'open' | 'failed'
  report: string; answer: Advice | null; message: string; problem: string
  /** Files that were put back to a better version. taken: the user took that back. */
  restored: { files: string[]; taken: boolean } | null
  cost: { usd: number | null; tokens: number; local: boolean }
}
export interface FinalClaim {
  requirement: string; claim: string; file: string; code: string; command: string
  /** passed: the test passes, so the claim was wrong. broken: the test could not run properly. */
  result: 'waiting' | 'dropped' | 'skipped' | 'passed' | 'failed' | 'broken'; output: string
}
export interface FinalCheck { model: string; claims: FinalClaim[]; note: string }
export interface Question { question: string; options: { label: string; why: string }[]; /** Which option the model recommends. */ recommended: number | null }
export interface Decision {
  id: string; kind: 'stuck' | 'still_stuck' | 'final_test' | 'planner' | 'questions' | 'tool'; title: string; text: string
  /** Open choices, with an answer for each. */
  questions?: Question[]
  /** Code to look at before the choice. */
  code?: string; warnings?: string[]
  /** model: the user picks a model for it. */
  choices: { id: string; label: string; model?: boolean; primary?: boolean }[]
}

export type Step = { id: number; at: number } & (
  | { kind: 'user'; text: string; files?: AttachmentInfo[] }
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string; ms?: number }
  | { kind: 'note'; level: 'info' | 'error'; text: string; detail?: string }
  | ToolStep
)
export interface ToolStep {
  kind: 'tool'
  tool: string
  /** The path, search or command. */
  target: string
  /** For a tool from a tool server. */
  server?: string
  input?: string
  ms?: number
  status: 'preparing' | 'waiting' | 'running' | 'done' | 'failed' | 'denied' | 'held' | 'stopped'
  output: string
  patch?: string
  exit?: number
  /** Zorqel ran it itself, to be sure. */
  by?: 'zorqel'
  /** Numbers of pictures from a visual test. */
  pictures?: number[]
  /** It began to run. Without a result, nobody knows how far it came. */
  ran?: boolean
  /** Set while the user must decide. */
  ask?: { id: string; reasons: string[]; /** What "Always allow" would cover: the name of a tool server, "edits" or "shell". Missing for risky steps. */ always?: string }
}

export interface StartCheck {
  /** Providers that would get code from this project for the first time. */
  consents: { connectionId: string; name: string; host: string; models: string[] }[]
  warnings: string[]
}

export interface TryoutCheck { text: string; result: 'open' | 'met' | 'not_met' | 'not_checked'; proof: string }
/** A visual test: Zorqel started the result unseen, and a model tried it out. */
export interface Tryout {
  id: number; at: number; command: string; state: 'running' | 'done' | 'closed'; checks: TryoutCheck[]
  /** Problems that Zorqel measured itself. */
  found: string[]
  /** The model that looked at the pictures. null: nobody did. */
  looked: string | null
  pictures: { id: number; note: string }[]
}
export interface SandboxLimits { /** For one command. */ minutes: number; memoryMb: number; processes: number }
/** unknown: not checked yet. off: it cannot be used, so nothing can run. */
export interface SandboxStatus { state: 'unknown' | 'ready' | 'off'; reason: string; /** Where it failed. notice: the user has not read the notice yet. */ part?: 'notice' | 'files' | 'support' | 'test' }

export type ToolId = 'python' | 'node' | 'git'
/** pc: the user installed it. zorqel: Zorqel got it for the user, in its own folder. */
export interface ToolState { id: ToolId; name: string; version: string; by: string; from: string; size: number; about: string; where: 'pc' | 'zorqel' | 'none'; busy: boolean }
export interface SetupItem {
  id: 'windows' | 'support' | 'once' | 'test'; name: string; state: 'ready' | 'action' | 'unsupported'; text: string
  /** One button that helps, and what it does. */
  fix?: { id: 'update' | 'repair'; label: string; about: string }
}
export interface SetupState { /** The notice about the sandbox was not read yet. */ notice: boolean; ready: boolean; /** Windows or Zorqel changed since the last good test. */ changed: boolean; items: SetupItem[]; tools: ToolState[] }

export interface BrainSettings {
  /** Before new work, the model asks about choices that belong to the user. */
  askFirst: boolean
  /** Looks at the pictures of visual tests when the main model cannot. */
  eyes: string | null
  /** Limits of the sandbox. */
  runMinutes: number
  runMemoryMb: number
  runProcesses: number
  /** US dollars for cloud models with a known price. */
  taskUsd: number
  dayUsd: number
  /** Tokens for cloud models without a known price. */
  taskTokens: number
  dayTokens: number
  sameCalls: number
  sameErrors: number
  /** Different fixes after which the same command still fails. */
  fixAttempts: number
  /** The model's own working time without progress. */
  idleMinutes: number
  /** How often it says that it is finished while required tests fail or did not run. */
  unfinished: number
  thinkingTokens: number
  /** After this much thinking in one go, a llama.cpp model has to write or act. Then it may think again. */
  thinkingPart: number
  thinkingMinutes: number
  /** Rescues per task. */
  rescues: number
  /** false: ask the user before each rescue. */
  rescueAuto: boolean
  /** Ask the rescue model once more after all tests pass. */
  finalCheck: boolean
  /** Save lessons from verified fixes as project notes. */
  notes: boolean
  /** The most that notes may add to a task without being asked for. */
  noteTokens: number
}

export type TroubleRule = 'loop' | 'same_error' | 'fix_attempts' | 'no_progress' | 'endless_thinking' | 'unfinished' | 'reported' | 'manual' | 'unsupported_claim'
export interface Amount { usd: number; tokens: number }
export interface Spend { task: Amount; day: Amount; limits: Pick<BrainSettings, 'taskUsd' | 'dayUsd' | 'taskTokens' | 'dayTokens'> }
export interface Panel {
  taskId: string
  troubles: { id: number; at: number; rule: TroubleRule; found: string; action: string }[]
  rescues: { limit: number; list: Rescue[] }
  final: FinalCheck | null
  /** Every call to a model, the newest first. */
  log: { id: number; at: number; model: string; role: string; outcome: string; input: number | null; /** Of these, how many the server had read before. */ cached: number | null; output: number | null; ms: number; detail: string }[]
  spend: Spend
  /** Every model that took part in the task. */
  sources: { modelRef: string; model: string; host: string; local: boolean; roles: string[]; calls: number; tokens: number; cost: number | null }[]
  notes: { id: number; situation: string; general: boolean; model: string | null; outcome: NoteOutcome }[]
  /** Notes from this task that wait for the user's approval. */
  suggestions: ProjectNote[]
  verified: { ok: boolean; reason: string } | null
  /** The newest visual test. */
  tryout: Tryout | null
}

// ---- learning ----

export type TaskType = 'fix' | 'feature' | 'refactor' | 'tests' | 'docs' | 'other'
export interface Source { role: string; modelRef: string; model: string; host: string; local: boolean }
/** What a note is about. A model sees only these and looks up what it needs. */
export type NoteCategory = 'tests' | 'build' | 'ui' | 'database' | 'network' | 'files' | 'logic' | 'other'
/** Lower case. Empty lists mean that it holds everywhere. */
export interface NoteTags { languages: string[]; frameworks: string[]; systems: string[] }
export type NoteOutcome = 'helped' | 'failed' | 'unknown'
export interface ProjectNote {
  /** null: a general lesson, which holds in every project and names none. */
  id: number; projectId: string | null; taskId: string | null; at: number; origin: 'task' | 'user' | 'import' | 'review' | 'handover' | 'rescue'
  /** Suggested notes are not used until the user approves them. */
  approved: boolean; tags: NoteTags
  situation: string; wrong: string; worked: string; evidence: string; files: string[]; sources: Source[]; category: NoteCategory
  enabled: boolean; edited: boolean
  /** Why it is not used until the user confirms it. Empty when there is no doubt. */
  flag: string
  uses: number; usesVerified: number; usesFailed: number
  /** The newest tasks that got it. */
  tasks: { title: string; at: number; outcome: NoteOutcome }[]
}
export interface Totals { tasks: number; /** Verified and not undone. */ verified: number; /** Of those, without any outside model. */ alone: number; rescues: number; /** Rescues after which the problem was solved. */ rescued: number; loops: number; troubles: number; usd: number; unpricedTokens: number; /** Steps of step mode that passed their test. */ stepsAlone: number; stepsHelped: number; stepsHanded: number }
export type Period = 'today' | 'week' | 'all'
export interface Progress { all: Totals; today: Totals; week: Totals; months: ({ month: string } & Totals)[] }
export interface ResetPreview { period: Period; /** The first moment that is removed. null for all. */ from: number | null; totals: Totals; first: number | null; last: number | null }
