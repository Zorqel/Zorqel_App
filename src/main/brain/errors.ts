import type { BrainSettings, Panel, Step, Task } from '../../shared/types'

/**
 * A file that a user can put into a public report. It works with lists of what may be in it: known programs, known kinds of errors, known
 * messages. Everything else is left out, because a list of what must not be in it would always miss something. So no words of the user, no
 * file names, no code, no addresses and no names ever reach it, also not inside an error message of the user's own program.
 */
export interface ErrorSource {
  about: string[]
  task: Pick<Task, 'type' | 'state'> & { startedAt: number; workedMs: number }
  models: { role: string; name: string; server: string; context: number | null }[]
  limits: BrainSettings
  steps: Step[]
  panel: Pick<Panel, 'log' | 'troubles' | 'rescues' | 'tryout'>
}

const words = (s: string) => new Set(s.split(' '))
const PROGRAMS = words('python py pip pip3 node npm npx pnpm yarn bun git pytest cargo rustc go dotnet java javac mvn gradle gcc g++ clang cmake make cmd powershell pwsh tsc vite vitest jest playwright eslint uv poetry ruby gem php composer curl where echo type dir cd ls cat mkdir')
const CMDLETS = words('Get-ChildItem Get-Content Set-Content Add-Content Out-File New-Item Remove-Item Copy-Item Move-Item Test-Path Select-String Select-Object Where-Object ForEach-Object Write-Output Write-Host Start-Sleep Start-Process Stop-Process Set-Location Invoke-WebRequest Expand-Archive Compress-Archive Get-Command Get-Process Measure-Object')
const ACTIONS = words('install i ci add remove uninstall update upgrade run test build start init create exec download list freeze check status diff log commit push pull clone checkout sync fmt lint -c -e -m -v --version --test')
const MODULES = words('venv pip pytest unittest http.server json.tool compileall py_compile PyInstaller pyinstaller build ensurepip')
/** Well-known packages. An unknown name could be the user's own. */
const PACKAGES = words('pygame pygame-ce numpy pandas requests flask django fastapi uvicorn pillow matplotlib scipy scikit-learn torch tensorflow pytest pyinstaller opencv-python beautifulsoup4 lxml selenium playwright sqlalchemy pydantic httpx aiohttp rich typer click tkinter customtkinter pyqt5 pyqt6 pyside6 kivy arcade pyglet openpyxl react react-dom vue svelte next express vite vitest jest typescript eslint tailwindcss three phaser electron axios lodash chalk commander dotenv jsdom webpack esbuild prettier')
const KINDS = words('Exception BaseException ArithmeticError AssertionError AttributeError EOFError FileExistsError FileNotFoundError FloatingPointError ImportError IndentationError IndexError IsADirectoryError KeyError KeyboardInterrupt LookupError MemoryError ModuleNotFoundError NameError NotADirectoryError NotImplementedError OSError OverflowError PermissionError RecursionError RuntimeError StopIteration SyntaxError SystemError TabError TimeoutError TypeError UnboundLocalError UnicodeDecodeError UnicodeEncodeError UnicodeError ValueError ZeroDivisionError ConnectionError ConnectionRefusedError ConnectionResetError JSONDecodeError TclError Error EvalError RangeError ReferenceError URIError AggregateError')
const pack = (name: string) => (PACKAGES.has(name.toLowerCase()) ? name.toLowerCase() : '<package>')

/** Known messages, and how they appear. The texts on the right are ours, and only listed values are filled in. */
const MESSAGES: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/EOF when reading a line/, () => 'It asked for input, and there is none (EOF when reading a line)'],
  [/Press (any key|enter|return)\b/i, () => 'The program asked for a key'],
  [/No module named ['"]?([\w.-]+)/, (m) => `No module named ${pack(m[1]!.split('.')[0]!)}`],
  [/Cannot find (?:module|package) ['"]([^'"]+)['"]/, (m) => `Cannot find module ${pack(m[1]!)}`],
  [/No matching distribution found for ([\w.-]+)/, (m) => `No matching distribution found for ${pack(m[1]!)}`],
  [/Could not find a version that satisfies the requirement ([\w.-]+)/, (m) => `Could not find a version that satisfies the requirement ${pack(m[1]!)}`],
  [/\bnpm (?:ERR!|error) code (E[A-Z0-9]{2,20})\b/, (m) => `npm error code ${m[1]}`],
  [/\b(ENOENT|EACCES|EPERM|EBUSY|EEXIST|ENOTDIR|EISDIR|EMFILE|ENOSPC|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EADDRINUSE|ERR_MODULE_NOT_FOUND|ERR_REQUIRE_ESM|ERR_UNKNOWN_FILE_EXTENSION|MODULE_NOT_FOUND)\b/, (m) => m[1]!],
  [/\b(TS\d{4,5}|CS\d{4}|E0\d{3})\b/, (m) => `Compiler error ${m[1]}`],
  [/is not recognized as (?:the name of a cmdlet|an internal or external command)/i, () => 'A program was not found'],
  [/access (?:is|to the path .* is) denied|permission denied|UnauthorizedAccess/i, () => 'Access denied'],
  [/could not resolve|NameResolutionError|getaddrinfo failed|failed to establish a new connection/i, () => 'No network'],
  [/\bout of memory\b|heap out of memory/i, () => 'Out of memory'],
  [/invalid syntax|unexpected token|unterminated string/i, () => 'Invalid syntax'],
  [/\b(\d{1,6}) failed\b/i, (m) => `${m[1]} tests failed`],
  [/^\W*(?:fail|failures?|errors?)[\s:=(]+(\d{1,6})\b/i, (m) => `${m[1]} tests failed`],
  [/\[Zorqel\] Stopped by Zorqel after/, () => 'Zorqel: ended at the time limit for one command'],
  [/\[Zorqel\] (?:There is no internet|The package sites are closed)/, () => 'Zorqel: no internet for this command'],
  [/\[Zorqel\] The sandbox did not let this command reach/, () => 'Zorqel: a web site was closed for this command'],
  [/\[Zorqel\] The sandbox allows writing only/, () => 'Zorqel: writing outside the project was blocked'],
  [/test room (?:failed|is not available)/, () => 'Zorqel: the sandbox did not work'],
  [/The text to replace was not found|oldString|not found in (?:the )?file/i, () => 'The text to replace was not found in the file'],
  [/refused|not allowed|does not let/i, () => 'Refused by Zorqel or the user']
]
/** What providers and servers say. */
const PROVIDER: [RegExp, string][] = [
  [/context (?:length|size|window)|maximum context|too many tokens|exceeds? the (?:available )?context/i, 'The conversation did not fit into the context'],
  [/rate limit|too many requests|quota/i, 'Too many requests, or the quota is used up'], [/\b(?:api key|unauthori[sz]ed|authentication|invalid key)\b/i, 'The key was not accepted'],
  [/model .*(?:not found|does not exist|not loaded)|unknown model/i, 'The model was not found'], [/tool(?:s|_calls?)? .*(?:not supported|unsupported)|--jinja/i, 'The server does not support tools'],
  [/image.*(?:not supported|unsupported)|mmproj/i, 'The server does not support pictures'], [/timed? ?out|no answer|did not answer/i, 'No answer in time'], [/ECONNREFUSED|could not be reached|connection refused/i, 'The server could not be reached'],
  [/ECONNRESET|socket hang up|terminated|connection (?:was )?(?:lost|closed)/i, 'The connection was lost'], [/grammar|json schema/i, 'The server did not accept the form of a tool'], [/scripted failure/, 'Test failure'],
  [/overloaded|unavailable/i, 'The server was overloaded']
]
const RULE: Record<string, string> = { loop: 'the same call again and again', same_error: 'the same error again and again', fix_attempts: 'a command still failed after several different fixes', no_progress: 'no progress in the set time', endless_thinking: 'thinking without an end', unfinished: 'said it was finished while tests failed or did not run', reported: 'the model reported that it is stuck', manual: 'the user asked for help', unsupported_claim: 'it claimed something that is not so' }

/** What kind of command it was, without anything the user or the model named. */
export function shapeOf(command: string): string {
  const parts = command.replace(/"[^"]*"|'[^']*'/g, ' … ').split(/;|&&|\|\|?|\r?\n/).map((s) => s.trim()).filter(Boolean)
  const shapes = parts.slice(0, 6).map((part) => {
    const [first = '', ...rest] = part.replace(/^&\s*/, '').split(/\s+/), name = first.split(/[\\/]/).pop()!.replace(/\.(exe|cmd|bat)$/i, '')
    if (CMDLETS.has(name)) return name
    if (!PROGRAMS.has(name.toLowerCase())) return '<program>'
    const out = [name.toLowerCase()]
    for (let i = 0; i < rest.length && out.length < 6; i++) {
      const w = rest[i]!
      if (w === '-m') { out.push('-m', MODULES.has(rest[i + 1] ?? '') ? rest[i + 1]! : '<module>'); i++ }
      else if (ACTIONS.has(w)) out.push(w)
      else if (PACKAGES.has(w.toLowerCase()) && out.some((o) => /^(install|i|add|download)$/.test(o))) out.push(w.toLowerCase())
      else if (out.at(-1) !== '…') out.push('…')
    }
    return out.join(' ')
  })
  return shapes.join('; ') + (parts.length > 6 ? '; …' : '')
}

/** Known errors in an output, each once. */
export function knownErrors(output: string): string[] {
  const found = new Set<string>()
  for (const line of output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/).slice(-2000)) {
    if (found.size >= 8) break
    const kind = /^\s*(?:Uncaught\s+)?(?:[a-z_]+\.)*([A-Z]\w{2,60})(?:\s\[[A-Z_]+\])?:/.exec(line)?.[1], known = MESSAGES.find(([p]) => p.test(line))
    const said = known?.[1](line.match(known[0])!)
    if (kind && KINDS.has(kind)) found.add(said && !said.startsWith('Refused') ? `${kind}: ${said}` : kind)
    else if (said) found.add(said)
    else if (kind && /(Error|Exception)$/.test(kind)) found.add('An error that the program defines itself')
  }
  return [...found]
}

/** Local servers often use the path of the file as the name of the model. */
export function modelName(id: string): string {
  const name = /^[a-z]:|^[\\/~.]|\\/i.test(id) || id.split('/').length > 2 ? id.split(/[\\/]/).pop()! : id
  return /^[\w.:@+/-]{1,100}$/.test(name) && !/@.*\./.test(name) ? name : '<model>'
}

const time = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`)
const TOOLS = words('shell read glob grep edit write update_plan report_stuck search_notes ask_user get_file find_pictures start_test use_test finish_test')
const OUTCOMES = words('auth billing rate_limit timeout dropped offline not_found context refused bad_request server bad_response unsupported cut_off tool_limit limit internal')

export function errorLog(s: ErrorSource): string {
  const found: { at: number; text: string; more: string[] }[] = [], add = (at: number, text: string, more: string[] = []) => found.push({ at, text, more })
  for (const x of s.steps) {
    if (x.kind === 'tool' && (['failed', 'denied', 'held'].includes(x.status) || x.exit)) {
      const tool = x.server ? 'A tool of a tool server' : TOOLS.has(x.tool) ? x.tool : 'A tool', shell = x.tool === 'shell' || x.tool === 'start_test'
      const known = x.server ? [] : knownErrors(x.output ?? '')
      add(x.at, `${shell ? `Command: ${shapeOf(x.target)}` : tool}. ${x.status === 'denied' ? 'Refused by the user or a rule' : x.status === 'held' ? 'Held back by Zorqel' : 'Failed'}${x.exit ? `, exit code ${Number(x.exit)}` : ''}${x.ms ? `, after ${time(x.ms)}` : ''}`, known.length || !shell ? known : ['Its error text is not on the list of known ones, so it is left out'])
    } else if (x.kind === 'note' && x.level === 'error') add(x.at, 'Zorqel showed an error', [...knownErrors(x.text), ...said(`${x.text} ${x.detail ?? ''}`)])
  }
  for (const c of s.panel.log) if (!['ok', 'stopped'].includes(c.outcome)) add(c.at, `Model call (${['main', 'rescue', 'planner', 'questions', 'final', 'note', 'eyes', 'handover'].includes(c.role) ? c.role : 'other'}): ${OUTCOMES.has(c.outcome) ? c.outcome : 'failed'}, after ${time(c.ms)}`, said(c.detail))
  for (const t of s.panel.troubles) add(t.at, `Noticed by Zorqel: ${RULE[t.rule] ?? 'the model was stuck'}`)
  for (const r of s.panel.rescues.list) if (['failed', 'open'].includes(r.state)) add(r.at, `Rescue: ${r.state}`, said(r.problem ?? ''))
  for (const f of s.panel.tryout?.found ?? []) add(s.panel.tryout!.at, 'Problem while the result was tried out', [/exit code (-?\d+)/.exec(f)?.[0] ?? (/did not react|stopped reacting/.test(f) ? 'The window stopped reacting' : /was empty/.test(f) ? 'A picture was empty' : /does not load|needs .* closed/.test(f) ? 'Something from the internet did not load' : knownErrors(f)[0] ?? 'Other')])
  found.sort((a, b) => a.at - b.at)
  const lines: string[] = [], clock = (at: number) => { const n = Math.max(0, Math.round((at - s.task.startedAt) / 1000)); return `+${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}` }
  for (let i = 0; i < found.length; i++) {
    const f = found[i]!, same = (g?: typeof f) => !!g && g.text.replace(/, after .*/, '') === f.text.replace(/, after .*/, '') && g.more.join() === f.more.join()
    let n = 1
    while (same(found[i + 1])) { n++; i++ }
    lines.push(`${clock(f.at)}  ${f.text}${n > 1 ? ` (${n} times in a row)` : ''}`, ...f.more.map((m) => `        ${m}`))
  }
  const l = s.limits
  return [
    '# Zorqel error log', '',
    'Errors only. Your messages, file names, code, web addresses, keys and names are left out. Unknown error texts are left out too.', '',
    ...s.about.map((a) => `- ${a}`), ...s.models.map((m) => `- ${m.role}: ${modelName(m.name)}, ${m.server}${m.context ? `, context ${m.context}` : ''}`),
    `- Task: ${s.task.type}, ${s.task.state}${s.task.workedMs ? `, worked ${time(s.task.workedMs)}` : ''}, ${s.steps.length} steps, ${s.panel.log.length} model calls`,
    `- Limits: command ${l.runMinutes} min, ${l.runMemoryMb} MB, ${l.runProcesses} processes. Stuck after ${l.fixAttempts} fixes, ${l.sameErrors} same errors, ${l.idleMinutes} min without progress`, '',
    '## Errors, by time since the task began', '', '```text', ...(lines.length ? lines.slice(-3000) : ['No errors were recorded in this task.']), '```', ''
  ].join('\n')
}
/** The kind of a provider's message, and its number. Never the message itself. */
function said(detail: string): string[] {
  const status = /\b(?:HTTP|status|code)?\s*\(?([45]\d\d)\b/i.exec(detail)?.[1]
  return [...(status ? [`HTTP ${status}`] : []), ...PROVIDER.filter(([p]) => p.test(detail)).map(([, t]) => t)].slice(0, 4)
}
