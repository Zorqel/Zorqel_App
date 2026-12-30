// One helper process for each program in the sandbox. It holds no keys and no settings, only the one request it gets.
// It first puts itself into a Windows job with limits. Everything it starts inherits them, and ends when the helper ends.
import { spawn as run } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import koffi from 'koffi'
import { probe, spawn } from '@microsoft/mxc-sdk/v1'

/**
 * If Zorqel crashes, nobody can stop the program any more, so this process must end with it, and everything in its job.
 * JavaScript no longer runs here then, so Windows does it: when the parent process ends, it calls TerminateProcess(this process, 0).
 */
function endWithParent() {
  const k = koffi.load('kernel32.dll'), parent = k.func('void* OpenProcess(uint32, bool, uint32)')(0x100000, false, process.ppid)
  const end = k.func('void* GetProcAddress(void*, str)')(k.func('void* GetModuleHandleW(str16)')('kernel32.dll'), 'TerminateProcess')
  if (!parent || !k.func('bool RegisterWaitForSingleObject(_Out_ void**, void*, void*, intptr, uint32, uint32)')([null], parent, end, -1, 0xffffffff, 8)) throw new Error('The sandbox helper could not watch Zorqel.')
}
endWithParent()

const port = process.parentPort
const post = (m) => { if (port) port.postMessage(m); else if (process.connected) process.send(m) }
let program = null, guard = null

/** JOBOBJECT_EXTENDED_LIMIT_INFORMATION: end everything with the job, and limits for memory and processes. */
function limit({ memoryMb, processes }) {
  const k = koffi.load('kernel32.dll'), job = k.func('void* CreateJobObjectW(void*, void*)')(null, null), info = Buffer.alloc(144)
  info.writeUInt32LE(0x2000 | 0x200 | 0x8, 16)
  info.writeUInt32LE(processes + 2, 40)
  info.writeBigUInt64LE(BigInt(memoryMb) * 1048576n, 120)
  if (!k.func('bool SetInformationJobObject(void*, int, void*, uint32)')(job, 9, info, 144) || !k.func('bool AssignProcessToJobObject(void*, void*)')(job, k.func('void* GetCurrentProcess()')())) throw new Error('The limits for memory and processes could not be set.')
  return job
}

/**
 * A desktop of its own for the program, without the user's windows and screen. The first program inside, zorqel-desk.exe, goes there.
 * Windows removes the desktop when this process and the last program on it have ended.
 */
function ownDesktop() {
  const u = koffi.load('user32.dll'), a = koffi.load('advapi32.dll'), name = `Zorqel-${randomUUID()}`, rights = [null], attributes = Buffer.alloc(24)
  // For the user, Windows, and programs in a sandbox. The name is random, and nothing else is on it.
  if (!a.func('bool ConvertStringSecurityDescriptorToSecurityDescriptorW(str16, uint32, _Out_ void**, void*)')('D:(A;;GA;;;OW)(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;IU)(A;;GA;;;AC)S:(ML;;NW;;;LW)', 1, rights, null)) throw new Error('The sandbox could not prepare its own desktop.')
  attributes.writeUInt32LE(24, 0); attributes.writeBigUInt64LE(koffi.address(rights[0]), 8)
  if (!u.func('void* CreateDesktopW(str16, void*, void*, uint32, uint32, void*)')(name, null, null, 0, 0x10000000, attributes)) throw new Error('The sandbox could not make its own desktop.')
  return name
}

/** The ports on which this program waits for calls. A program in the sandbox may not ask Windows for that, so it happens here. */
function watchPorts(job) {
  const table = koffi.load('iphlpapi.dll').func('uint32 GetExtendedTcpTable(void*, _Inout_ uint32*, bool, uint32, int, uint32)'), list = koffi.load('kernel32.dll').func('bool QueryInformationJobObject(void*, int, void*, uint32, void*)')
  let last = ''
  setInterval(() => {
    const ids = Buffer.alloc(8 + 8 * 1024), mine = new Set(), found = new Set()
    if (!list(job, 3, ids, ids.length, null)) return
    for (let i = 0; i < ids.readUInt32LE(4); i++) mine.add(Number(ids.readBigUInt64LE(8 + i * 8)))
    mine.delete(process.pid)
    for (const [family, row, portAt, pidAt] of [[2, 24, 8, 20], [23, 56, 20, 52]]) {
      const rows = Buffer.alloc(262144)
      if (table(rows, [rows.length], false, family, 3, 0) !== 0) continue
      for (let i = 0, n = rows.readUInt32LE(0); i < n; i++) if (mine.has(rows.readUInt32LE(4 + i * row + pidAt))) found.add(rows.readUInt16BE(4 + i * row + portAt))
    }
    const ports = [...found].sort((a, b) => a - b)
    if (ports.join() !== last) { last = ports.join(); post({ type: 'ports', ports }) }
  }, 400).unref()
}

async function start({ request, limits, ports }) {
  try {
    const job = limit(limits)
    if (ports) watchPorts(job)
    // Keeps windows and sound of the program away from the user. It is in the same job, so it ends with everything else.
    if (ports) await new Promise((ok, no) => { const g = run(fileURLToPath(new URL('zorqel-guard.exe', import.meta.url)), [String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'] }); guard = g; g.stdin.on('error', () => {}); g.once('error', no); g.stdout.once('data', ok); g.once('exit', () => no(new Error('The guard for unseen tests closed.'))) })
    request.command = `"${fileURLToPath(new URL('relay/zorqel-desk.exe', import.meta.url))}" ${ownDesktop()} ${request.command}`
    program = await spawn(request)
    program.standardOutput?.on('data', (data) => post({ type: 'out', data }))
    program.standardError?.on('data', (data) => post({ type: 'err', data }))
    program.standardInput?.on('error', () => {})
    // Nobody can type here. Without this, a program that asks for a key would wait until its time is over. The relay needs its input, and closes that of the program itself.
    if (!ports) program.standardInput?.end()
    const drained = Promise.all([program.standardOutput, program.standardError].map((s) => s && new Promise((r) => { s.once('end', r); s.once('close', r); s.once('error', r) })))
    post({ type: 'started' })
    const { exitCode, timedOut } = await program.wait()
    // A child that is still alive can hold the pipe open. Its output does not matter any more.
    await Promise.race([drained, new Promise((r) => setTimeout(r, 1000))])
    post({ type: 'exit', code: exitCode, timedOut })
  } catch (e) { post({ type: 'failed', code: String(e?.code ?? ''), message: String(e?.message ?? e) }) }
}

function receive(m) {
  if (m.type === 'support') { try { post({ type: 'support', support: probe({ command: 'cmd.exe', containment: { type: 'processcontainer' } }) }) } catch (e) { post({ type: 'failed', code: String(e?.code ?? ''), message: String(e?.message ?? e) }) } }
  else if (m.type === 'start') void start(m)
  else if (m.type === 'pause') guard?.stdin.write(m.on ? 'pause\n' : 'go\n')
  else if (m.type === 'in') program?.standardInput?.write(Buffer.from(m.data))
}
if (port) port.on('message', (e) => receive(e.data)); else { process.on('message', receive); process.on('disconnect', () => process.exit()) }
post({ type: 'ready' })
