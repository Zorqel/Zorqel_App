import { randomBytes } from 'node:crypto'

export interface SpeedStep { kind: 'reading' | 'code' | 'text'; prompt: string; tokens: number }

/** What the speed test asks. Code and normal text apart, because drafting helps them differently. Each begins with something new, so nothing comes from a conversation read before. */
export function speedSteps(): SpeedStep[] {
  const fresh = () => `Test ${randomBytes(6).toString('hex')}.`
  const lines = Array.from({ length: 260 }, (_, i) => `${i + 1}. ${randomBytes(3).toString('hex')}: the lamp in room ${(i * 37) % 97} was checked and works.`).join('\n')
  const step = (kind: SpeedStep['kind'], prompt: string, tokens: number): SpeedStep => ({ kind, prompt: `${fresh()}\n${prompt}`, tokens })
  return [
    step('reading', `${lines}\n\nHow many lines are in this list?`, 16),
    step('code', 'Write a TypeScript class for a priority queue with push, pop, peek and size, and then tests for it.', 400),
    step('text', 'Write a short story about a lighthouse keeper who finds an old map.', 400),
    step('code', 'Write a Python program that reads a CSV file and prints the average of each column, with error handling.', 400),
    step('text', 'Explain to a child why the sky is blue and why sunsets are red.', 400)
  ]
}
