import { brainKit, say, shell, write } from './brain-kit'
import type { Play } from './fake-server'

// What the tests of rescue mode share.
export type Kit = Awaited<ReturnType<typeof brainKit>>

export const TEST = 'node --test'
/** Each test compares one export of a.js, so the number of failures says how good the file is. */
export const files = {
  'package.json': '{"type":"module","scripts":{"test":"node --test"}}',
  'a.test.js': `import test from 'node:test'\nimport assert from 'node:assert'\nimport * as a from './a.js'\nfor (const n of ['one', 'two', 'three']) test('exports ' + n, () => assert.equal(a[n], n))\n`
}
/** `good` names the exports that are right. The mark makes every version different. */
export const version = (mark: string, ...good: string[]): Play => write('a.js', `${['one', 'two', 'three'].map((n) => `export const ${n} = '${good.includes(n) ? n : `wrong ${mark}`}'`).join('\n')}\n// ${mark}\n`)
export const all = ['one', 'two', 'three'], run = shell(TEST)
export const starter = (k: Kit) => (o: { rescue?: string | null; text?: string; files?: Record<string, string> } = {}) => {
  const p = k.project(o.files ?? files)
  return { p, id: k.brain.start({ projectId: p.id, modelRef: k.main, rescueRef: o.rescue === undefined ? k.helper : o.rescue, text: o.text ?? 'Write a.js. It must export one, two and three with their own names. The tests must pass.' }).id }
}
export const rescuesOf = (k: Kit) => (id: string) => k.brain.panel(id).rescues.list
export const troublesOf = (k: Kit) => (id: string) => k.brain.panel(id).troubles.map((t) => t.rule)
/** Three different fixes, and the test still fails. */
export const failing = [version('first'), run, version('OLD-TRY-1'), run, version('OLD-TRY-2'), run, version('OLD-TRY-3'), run]
export const solving = [version('right', ...all), run, say('Done.')]
