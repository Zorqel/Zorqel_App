import { useRef, useState } from 'react'
import type { Project } from '../../shared/types'
import { call, formatCount } from './api'
import { readFile } from './files'
import { Confirm, Dialog, ErrorText, Icon, useAction } from './ui'

export function ProjectDialog({ project: initial, onClose, reload }: { project: Project | null; onClose: () => void; reload: () => Promise<void> }) {
  const [project, setProject] = useState(initial)
  const [name, setName] = useState(initial?.name ?? '')
  const [instructions, setInstructions] = useState(initial?.instructions ?? '')
  const [removing, setRemoving] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const { busy, error, run } = useAction()
  const save = async () => { const p = await call('projects.save', { id: project?.id, name, instructions }); setProject(p); await reload(); return p }
  return (
    <Dialog title={project ? 'Edit project' : 'New project'} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await save(); onClose() }) }}>
        <label>Name<input data-focus required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Instructions for every chat in this project<textarea rows={6} value={instructions} onChange={(e) => setInstructions(e.target.value)} /></label>
        <p className="label">Files</p>
        <p className="hint">The text of these files is sent with every message in this project, which uses context and may cost money.</p>
        {project && project.files.length > 0 && <ul className="files stacked">{project.files.map((f) => <li key={f.id}><Icon name="file" />{f.name} <span className="hint">{formatCount(f.size)} characters</span><button type="button" className="ghost" aria-label={`Remove ${f.name}`} onClick={() => void run(async () => { await call('projects.removeFile', f.id); setProject({ ...project, files: project.files.filter((x) => x.id !== f.id) }); await reload() })}><Icon name="close" /></button></li>)}</ul>}
        <input ref={input} type="file" multiple hidden onChange={(e) => {
          const list = [...(e.target.files ?? [])]; e.target.value = ''
          void run(async () => {
            const target = await save()
            for (const file of list) {
              const read = await readFile(file)
              if (read.text === null) throw new Error('Project files must be text, code or PDF.')
              setProject(await call('projects.addFile', { projectId: target.id, name: read.name, text: read.text }))
            }
            await reload()
          })
        }} />
        <button type="button" disabled={busy || !name.trim()} onClick={() => input.current?.click()}>Add files</button>
        <ErrorText text={error} />
        <footer>{project && <button type="button" className="danger" onClick={() => setRemoving(true)}>Delete project</button>}<button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !name.trim()}>Save</button></footer>
      </form>
      {removing && project && <Confirm title="Delete project" text={`Delete "${project.name}", its instructions and files? Its chats are kept.`} action="Delete" onClose={() => setRemoving(false)} onYes={() => void run(async () => { await call('projects.remove', project.id); await reload(); onClose() })} />}
    </Dialog>
  )
}
