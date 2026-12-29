import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Tryout, TryoutCheck } from '../../shared/types'
import type { Db } from '../db'
import type { ImagePart } from '../providers/common'
import type { Action, Shot } from '../sandbox/trial'

export const TRY = ['start_test', 'use_test', 'finish_test']
const RESULTS = ['met', 'not_met', 'not_checked'] as const

/** Remembers every visual test: what the task asks for, what was seen, and the pictures. */
export class Tryouts {
  constructor(private db: Db, private folder: string) { db.run("UPDATE tryouts SET state = 'closed' WHERE state = 'running'") }

  begin(task: string, command: string, checks: string[]): number {
    this.db.run('INSERT INTO tryouts (task_id, at, command, checks) VALUES (?, ?, ?, ?)', task, Date.now(), command, JSON.stringify(checks.map((text): TryoutCheck => ({ text, result: 'open', proof: '' }))))
    return this.db.get('SELECT last_insert_rowid() id')!.id
  }
  checks(id: number): TryoutCheck[] { return JSON.parse(this.db.get('SELECT checks FROM tryouts WHERE id = ?', id)!.checks) }

  /** Returns the numbers of the pictures. */
  keep(task: string, tryout: number, call: string, shots: Shot[]): number[] {
    mkdirSync(path.join(this.folder, task), { recursive: true })
    return shots.map((s) => {
      this.db.run('INSERT INTO task_pictures (task_id, tryout_id, call_id, note) VALUES (?, ?, ?, ?)', task, tryout, call, s.note)
      const id = this.db.get('SELECT last_insert_rowid() id')!.id as number
      writeFileSync(path.join(this.folder, task, `${id}.png`), s.png)
      return id
    })
  }
  count(task: string): number { return this.db.get('SELECT count(*) n FROM task_pictures WHERE task_id = ?', task)!.n }
  looked(id: number, by: string): void { this.db.run('UPDATE tryouts SET looked = ? WHERE id = ?', by, id) }
  close(id: number, found: string[]): void { this.db.run("UPDATE tryouts SET state = 'closed', found = ? WHERE id = ? AND state = 'running'", JSON.stringify(found), id) }
  finish(id: number, checks: TryoutCheck[], found: string[], files: Record<string, string>): void { this.db.run("UPDATE tryouts SET state = 'done', checks = ?, found = ?, files = ? WHERE id = ?", JSON.stringify(checks), JSON.stringify(found), JSON.stringify(files), id) }

  latest(task: string): (Tryout & { files: Record<string, string> }) | null {
    const r = this.db.get("SELECT * FROM tryouts WHERE task_id = ? ORDER BY state = 'done' DESC, id DESC LIMIT 1", task)
    return r ? { id: r.id, at: r.at, command: r.command, state: r.state, checks: JSON.parse(r.checks), found: JSON.parse(r.found), looked: r.looked, files: JSON.parse(r.files), pictures: this.db.all('SELECT id, note FROM task_pictures WHERE tryout_id = ? ORDER BY id', r.id).map((p) => ({ id: p.id, note: p.note })) } : null
  }
  /** The pictures that belong to one tool call. */
  of(task: string, call: string): ImagePart[] { return this.db.all('SELECT id FROM task_pictures WHERE task_id = ? AND call_id = ? ORDER BY id', task, call).flatMap((p) => { const file = this.file(task, p.id); return existsSync(file) ? [{ mime: 'image/png', base64: readFileSync(file).toString('base64') }] : [] }) }
  private file(task: string, id: number): string { return path.join(this.folder, task, `${id}.png`) }
  picture(id: number): string { const r = this.db.get('SELECT task_id FROM task_pictures WHERE id = ?', id), file = r && this.file(r.task_id, id); if (!file || !existsSync(file)) throw new Error('This picture no longer exists.'); return `data:image/png;base64,${readFileSync(file).toString('base64')}` }
  remove(task: string): void { rmSync(path.join(this.folder, task), { recursive: true, force: true }) }
}

/** The model's list of checks with its results. A point without proof counts as not checked. */
export function judge(checks: TryoutCheck[], input: unknown): TryoutCheck[] {
  const given = Array.isArray(input) ? input : []
  return checks.map((c, i) => {
    const g = given.find((x) => Number(x?.number) === i + 1), result = RESULTS.find((r) => r === g?.result) ?? 'not_checked', proof = typeof g?.proof === 'string' ? g.proof.trim().slice(0, 1000) : ''
    return result === 'met' && !proof ? { ...c, result: 'not_checked', proof: 'No proof was given.' } : { ...c, result, proof }
  })
}

/** Reads what a model wrote. Returns a text when something is wrong with it. */
export function readActions(input: unknown): Action[] | string {
  if (!Array.isArray(input) || !input.length) return 'Give a list of actions.'
  if (input.length > 60) return 'At most 60 actions at a time.'
  const list: Action[] = []
  for (const a of input) {
    const n = (v: unknown) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v))
    if (a?.do === 'press' && typeof a.key === 'string') list.push({ do: 'press', key: a.key, ms: n(a.ms) })
    else if (a?.do === 'click') list.push({ do: 'click', x: n(a.x), y: n(a.y), text: typeof a.text === 'string' && a.text.trim() ? a.text : undefined })
    else if (a?.do === 'type' && typeof a.text === 'string') list.push({ do: 'type', text: a.text.slice(0, 5000) })
    else if (a?.do === 'wait') list.push({ do: 'wait', ms: n(a.ms) ?? 500 })
    else if (a?.do === 'scroll') list.push({ do: 'scroll', y: n(a.y) ?? 600 })
    else if (a?.do === 'resize' && n(a.x ?? a.width) && n(a.y ?? a.height)) list.push({ do: 'resize', width: n(a.x ?? a.width)!, height: n(a.y ?? a.height)! })
    else if (a?.do === 'picture') list.push({ do: 'picture' })
    else return `This action is not known: ${JSON.stringify(a)?.slice(0, 200)}. Use press, click, type, wait, scroll, resize or picture.`
  }
  return list
}

const LOOKS = /\.(html?|css|scss|less|jsx|tsx|vue|svelte|astro|xaml|qml|ui|glsl)$/i
const DRAWS = /^\s*(import|from)\s+(pygame|tkinter|customtkinter|PyQt\d|PySide\d|turtle|arcade|ursina|panda3d|kivy|wx|moderngl|pyglet|raylib|pyray)\b|System\.Windows\.Forms|Microsoft\.Xna|raylib|SDL2|javax\.swing|javafx/m
/** Something in this file is meant to be seen, so tests of the code alone do not show whether it is right. */
export const isVisible = (file: string, text: () => string): boolean => LOOKS.test(file) || (/\.(py|pyw|cs|java|kt|cpp|c|rs|go|lua)$/i.test(file) && DRAWS.test(text()))
