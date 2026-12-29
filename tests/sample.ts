import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** Copies the committed sample, because the one on disk may have been fixed by hand or by a model. */
export function copySample(folder: string): void {
  const git = (...args: string[]) => execFileSync('git', args)
  for (const name of git('ls-tree', '-r', '--name-only', 'HEAD', 'samples/failing-test/').toString().trim().split('\n')) {
    const target = path.join(folder, path.posix.relative('samples/failing-test', name))
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, git('show', `HEAD:${name}`))
  }
}
