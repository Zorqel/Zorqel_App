import { fork } from 'node:child_process'
import type { Helper } from './sandbox'

/** Only what Windows needs, so the helper cannot pass on a key by mistake. */
export function helperEnv(): Record<string, string> {
  return Object.fromEntries(['SystemRoot', 'windir', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramData', 'ProgramFiles', 'PATH', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])))
}
/** For tests, which run in Node. The app uses Electron's utility process. */
export function nodeHelper(file: string): Helper {
  const child = fork(file, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: helperEnv(), execArgv: [], windowsHide: true })
  child.on('error', () => {})
  return { send: (m) => { if (child.connected) child.send(m, () => {}) }, onMessage: (l) => void child.on('message', l), onExit: (l) => void child.on('exit', l), kill: () => void child.kill('SIGKILL') }
}
