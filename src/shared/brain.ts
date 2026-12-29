import type { BrainSettings, NoteCategory, SandboxLimits } from './types'

export const BRAIN_DEFAULTS: BrainSettings = {
  taskUsd: 0.5, dayUsd: 5, taskTokens: 200_000, dayTokens: 1_000_000,
  sameCalls: 3, sameErrors: 3, fixAttempts: 3, idleMinutes: 10, unfinished: 2, thinkingTokens: 60_000, thinkingPart: 8000, thinkingMinutes: 60,
  rescues: 3, rescueAuto: true, finalCheck: false,
  notes: true, noteTokens: 500,
  askFirst: true, eyes: null, runMinutes: 10, runMemoryMb: 4096, runProcesses: 100
}
export const sandboxLimits = (s: BrainSettings): SandboxLimits => ({ minutes: s.runMinutes, memoryMb: s.runMemoryMb, processes: s.runProcesses })
export const NOTE_CATEGORIES: NoteCategory[] = ['tests', 'build', 'ui', 'database', 'network', 'files', 'logic', 'other']
