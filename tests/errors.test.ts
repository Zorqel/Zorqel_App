import { expect, it } from 'vitest'
import { errorLog, knownErrors, modelName, shapeOf, type ErrorSource } from '../src/main/brain/errors'
import { BRAIN_DEFAULTS } from '../src/shared/brain'
import type { Step } from '../src/shared/types'

// Everything here is private. Each piece is put into every place that reaches the file.
const PRIVATE = ['Anna', 'Schmidt', 'anna.schmidt@example.com', 'C:\\Users\\Anna\\Clients\\Acme', '/home/anna/acme', 'acme-invoices', 'PayrollError', 'invoice_4711.py', 'https://intranet.acme.example/login?token=abc', '192.168.1.44', 'lm.annas-server.example', 'sk-abcdefghijklmnopqrstuvwx', 'hunter2-password', 'DESKTOP-ANNA', 'salary = 4200', 'acme_secret_module', 'Build the payroll for Acme'], ALL = PRIVATE.join(' ')
const SHOWS = /anna|schmidt|acme|payroll|4711|intranet|192\.168|sk-abc|hunter2|salary|4200/i
const tool = (target: string, output: string, more: object = {}): Step => ({ id: 1, at: 61_000, kind: 'tool', tool: 'shell', target, status: 'failed', output, exit: 1, ms: 601_000, ...more } as Step)
const source = (steps: Step[], panel: object = {}): ErrorSource => ({
  about: ['Zorqel 1.2.3', 'Windows 25H2, build 26200.1, Core', 'Sandbox: ready'], task: { type: 'feature', state: 'done', startedAt: 1000, workedMs: 60_000 } as any, models: [{ role: 'Model (main)', name: 'C:\\Users\\Anna\\models\\qwen4-35b-a3b.gguf', server: 'own server', context: 131072 }], limits: BRAIN_DEFAULTS, steps,
  panel: { log: [], troubles: [], rescues: { limit: 3, list: [] }, tryout: null, ...panel } as any
})

it('shows the error of the first issue, so that somebody can help', () => {
  const text = errorLog(source([tool('python -m venv D:\\Anna\\.venv2; D:\\Anna\\.venv2\\Scripts\\python.exe -c "import metro_dash"', "ERROR: No matching distribution found for pygame\nPlease run this command yourself:  pip install pygame\nPress Enter to exit...\n[Zorqel] Stopped by Zorqel after 10 minutes.\n[Zorqel] There is no internet in the sandbox.", { exit: undefined })], { troubles: [{ id: 1, at: 121_000, rule: 'no_progress', found: ALL, action: ALL }] }))
  expect(text).toContain('+01:00  Command: python -m venv …; python -c …. Failed, after 10 min 1 s')
  for (const t of ['No matching distribution found for pygame', 'The program asked for a key', 'ended at the time limit for one command', 'no internet for this command', '+02:00  Noticed by Zorqel: no progress in the set time', 'Zorqel 1.2.3', 'qwen4-35b-a3b.gguf, own server, context 131072', 'command 10 min']) expect(text).toContain(t)
  expect(text).not.toMatch(SHOWS)
})

it('never contains anything of the user, wherever it stands', () => {
  const outputs = [ALL, ...PRIVATE.flatMap((p) => [`ValueError: ${p}`, `PayrollError: ${p}`, `FileNotFoundError: [Errno 2] No such file: '${p}'`, `No module named '${p}'`, `Cannot find module '${p}'`, `No matching distribution found for ${p}`, `npm error code ${p}`, `Error: ${p}`, `acme.billing.PayrollError: ${p}`, `  File "${p}", line 3, in ${p}`])]
  const steps: Step[] = [
    ...outputs.map((o) => tool(ALL, o)), ...PRIVATE.flatMap((p) => [tool(`${p} --run`, p), tool(`python ${p}`, p), tool(`python -m ${p}`, p), tool(`npm run ${p}`, p), tool(`pip install ${p}`, p), tool(`& "${p}" ${p}`, p), tool(p, p, { tool: 'read' }), tool(p, p, { tool: p, server: p }), tool(p, p, { tool: 'edit', status: 'denied' })]),
    { id: 2, at: 5000, kind: 'user', text: ALL }, { id: 3, at: 5000, kind: 'text', text: ALL }, { id: 4, at: 5000, kind: 'reasoning', text: ALL }, { id: 5, at: 5000, kind: 'note', level: 'error', text: ALL, detail: ALL }, { id: 6, at: 5000, kind: 'note', level: 'info', text: ALL }
  ] as Step[]
  const text = errorLog(source(steps, {
    log: PRIVATE.map((p, i) => ({ id: i, at: 9000, model: p, role: p, outcome: i % 2 ? 'bad_request' : p, input: 1, cached: 0, output: 0, ms: 10, detail: `HTTP 400 context length exceeded: ${p}` })),
    troubles: [{ id: 1, at: 9000, rule: ALL, found: ALL, action: ALL }], rescues: { limit: 3, list: [{ id: 1, at: 9000, rule: 'loop', why: ALL, model: ALL, state: 'failed', report: ALL, answer: null, message: ALL, problem: ALL, restored: null, cost: {} }] },
    tryout: { id: 1, at: 9000, command: ALL, state: 'done', checks: [{ text: ALL, result: 'not_met', proof: ALL }], found: [ALL, `The page needs ${ALL}, which was closed in the test.`, 'The program ended with exit code 1.'], looked: ALL, pictures: [{ id: 1, note: ALL }] }
  }))
  expect(text.match(SHOWS)?.[0]).toBeUndefined()
  for (const t of ['HTTP 400', 'did not fit into the context', 'An error that the program defines itself', 'ValueError', '<package>', '<program>', 'exit code 1']) expect(text).toContain(t)
})

it('knows programs, errors and models by lists, and says when there was none', () => {
  expect(['npm install left-pad --save', 'git push origin main', '.venv\\Scripts\\pip install pygame', 'Get-ChildItem C:\\Users\\Anna', 'my-tool.exe --key abc', 'python -m acme_secret_module'].map(shapeOf)).toEqual(['npm install …', 'git push …', 'pip install pygame', 'Get-ChildItem', '<program>', 'python -m <module>'])
  expect(knownErrors('Traceback\n  x\nEOFError: EOF when reading a line')).toEqual(['EOFError: It asked for input, and there is none (EOF when reading a line)'])
  expect(['qwen4-35b-a3b', 'google/gemma-4-26B', '/home/anna/m/x.gguf', 'D:\\m\\y.gguf', 'anna@acme.example'].map(modelName)).toEqual(['qwen4-35b-a3b', 'google/gemma-4-26B', 'x.gguf', 'y.gguf', '<model>'])
  expect(errorLog(source([]))).toContain('No errors were recorded in this task.')
})
