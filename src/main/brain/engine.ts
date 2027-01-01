import type { ToolRequest } from './policy'

export interface EngineSetup {
  /** Zorqel's own model endpoint. The engine gets no other address and no real key. */
  endpoint: { url: string; token: string }
  contextSize: number | null
  maxOutput: number | null
  /** Commands run in the sandbox, and the model should know its limits. */
  sandboxed: boolean
  /** Commands may use the internet. */
  online?: boolean
}

export type EngineEvent = { session: string } & (
  | { type: 'text' | 'reasoning'; part: string; text: string }
  | { type: 'text_end'; part: string }
  | { type: 'tool_preparing'; call: string; tool: string }
  | { type: 'tool'; call: string; tool: string; input: Record<string, unknown> }
  | { type: 'ask'; id: string; call: string; action: string; resources: string[]; files: ToolRequest['files'] }
  | { type: 'result'; call: string; ok: boolean; /** The engine's own copy of the rules refused it. */ denied?: boolean; output: string; exit?: number }
  | { type: 'retry'; attempt: number; message: string }
  | { type: 'done' | 'stopped' }
  | { type: 'failed'; message: string }
)

/** Everything Zorqel needs from a coding agent. No type from the agent itself leaves its adapter. */
export interface AgentEngine {
  onEvent: (event: EngineEvent) => void
  /** Called when the engine ends without being asked to. */
  onCrash: () => void
  start(setup: EngineSetup): Promise<void>
  /** Opens a session, or continues an old one. `fresh` is true when the earlier conversation is not available. */
  open(folder: string, session: string | null, title: string): Promise<{ session: string; fresh: boolean }>
  send(session: string, text: string): Promise<void>
  answer(session: string, id: string, allow: boolean, message?: string): Promise<void>
  stop(session: string): Promise<void>
  remove(session: string): Promise<void>
  dispose(): Promise<void>
}
