import { useEffect, useState } from 'react'
import type { BrainProject, CleanInfo, CleanRun } from '../../shared/types'
import { call } from './api'
import { Dialog, ErrorText, useAction } from './ui'

const STATE: Record<CleanRun['state'], string> = { copying: 'Copying the program…', booting: 'Windows Sandbox is starting. The first time takes a few minutes…', running: 'The program is being tested…', closing: 'Closing Windows Sandbox…', finished: 'Finished', failed: 'The test did not work' }
const over = (r: CleanRun) => r.state === 'finished' || r.state === 'failed'

/** Tests a finished program on a new, empty Windows. */
export function CleanDialog({ project, file: wanted, onClose }: { project: { id: string; name: string }; file?: string | undefined; onClose: () => void }) {
  const [info, setInfo] = useState<CleanInfo | null>(null)
  const [run, setRun] = useState<CleanRun | null>(null)
  const [file, setFile] = useState(wanted ?? '')
  const [stay, setStay] = useState(false)
  const [said, setSaid] = useState('')
  const [large, setLarge] = useState<string | null>(null)
  const { busy, error, run: act } = useAction()
  const load = () => call('clean.info', project.id).then((i) => { setInfo(i); setRun(i.run); setFile((f) => f || i.waiting || i.files[0] || '') })
  useEffect(() => { void load().catch(() => {}); return window.zorqel.onEvent((e) => { if (e.type === 'clean' && e.run.projectId === project.id) setRun(e.run) }) }, [project.id])
  if (!info) return <Dialog title="Clean test" onClose={onClose}><p className="hint">Looking…</p></Dialog>
  const going = !!run && !over(run)
  return (
    <Dialog title="Clean test" wide onClose={onClose}>
      <p>This starts a finished program or an installer on a new, empty Windows, as on the PC of somebody else. That shows whether something is missing. It uses Windows Sandbox, a part of Windows. Its window appears, the internet is off there, and everything in it is deleted afterwards.</p>
      {info.restart ? <p className="warn">Windows Sandbox is turned on. Restart Windows when it suits you. Zorqel then continues here{info.waiting ? ` with ${info.waiting}` : ''}.</p>
        : !info.on ? <section className="clean-off"><h3>Windows Sandbox is turned off</h3>
          {info.lacks ? <p className="warn">{info.lacks}</p> : <>
            <ul className="notes"><li><strong>What changes:</strong> Windows turns on its feature "Windows Sandbox". Nothing else.</li><li><strong>Why:</strong> Only this test needs it. Everything else in Zorqel works without it.</li><li><strong>Size:</strong> Its files are a part of Windows. Microsoft asks for 1 GB of free space.</li><li><strong>Administrator rights:</strong> Yes. Windows asks you, and only Windows gets them. Zorqel does not.</li><li><strong>Restart:</strong> Yes, when it suits you. Zorqel does not restart your PC.</li></ul>
            <p className="hint">You can turn it off again under "Turn Windows features on or off". When you remove Zorqel, it offers that too.</p>
            {said && <p className="warn">{said}</p>}
            <div className="row"><button type="button" className="primary" disabled={busy} onClick={() => void act(async () => { setSaid(''); const r = await call('clean.turnOn', { projectId: project.id, file }); if (r === 'cancelled') setSaid('Nothing was changed, because the question of Windows was answered with No.'); await load() })}>{busy ? 'Windows is working…' : 'Turn on Windows Sandbox'}</button></div></>}
        </section>
        : going ? <section aria-label="Running test"><p role="status">{STATE[run.state]}{run.stay && run.state === 'running' && ' Use it in the window of Windows Sandbox. End the test here when you are done.'}</p><p className="mono">{run.file}</p>
          <button type="button" disabled={busy || run.state === 'closing'} onClick={() => void act(() => call('clean.stop'))}>End the test</button></section>
        : <form onSubmit={(e) => { e.preventDefault(); void act(() => call('clean.start', { projectId: project.id, file, stay })) }}>
          {info.files.length || file ? <label>Program<select value={file} onChange={(e) => { setFile(e.target.value); setStay(/\.msi$/i.test(e.target.value) || /setup|install/i.test(e.target.value.split('/').pop()!)) }}>{[...new Set([...(file ? [file] : []), ...info.files])].map((f) => <option key={f} value={f}>{f}</option>)}</select></label>
            : <p className="warn">There is no finished program in this project yet: no .exe, no .msi and no index.html. Ask the model to build one first. A Python program, for example, becomes an .exe with PyInstaller.</p>}
          <button type="button" className="ghost" onClick={() => void act(async () => { const f = await call('clean.pick', project.id); if (f) setFile(f) })}>Choose another file</button>
          <label className="check"><input type="checkbox" checked={stay} onChange={(e) => setStay(e.target.checked)} />I want to use it myself. Keep it open until I end the test. An installer needs this, because somebody has to click through it.</label>
          <p className="hint">The folder of the program is copied, and it cannot be changed from there. Files with passwords or keys, .git and packages of the development stay out.</p>
          {info.elsewhere && <p className="warn">A clean test of another project is running.</p>}
          <div className="row"><button className="primary" disabled={busy || !file || info.elsewhere}>Start the clean test</button></div>
        </form>}
      <ErrorText text={error} />
      {run && over(run) && <CleanResult run={run} onLarge={setLarge} />}
      <footer><button type="button" onClick={onClose}>{going ? 'Hide' : 'Close'}</button></footer>
      {large && <Dialog title="Picture from the clean Windows" wide onClose={() => setLarge(null)}><img className="large" src={large} alt="Picture from the clean Windows" /></Dialog>}
    </Dialog>
  )
}

function CleanResult({ run: r, onLarge }: { run: CleanRun; onLarge: (src: string) => void }) {
  const fine = r.state === 'finished' && r.started && !r.problems.length && !r.exit
  return (
    <section aria-label="Result of the clean test">
      <h3>{r.file}</h3>
      <p className={fine ? 'good' : 'error'}>{r.verdict}</p>
      <ul className="notes">
        {r.windows && <li>Windows {r.windows}, new and without other programs</li>}
        {r.windowTitles.length > 0 && <li>Windows it showed: {r.windowTitles.join(', ')}</li>}
        {r.installed.length > 0 && <li>Installed: {r.installed.join(', ')}</li>}
        {r.problems.map((p, i) => <li key={i}>{p}</li>)}
      </ul>
      {r.pictures.length > 0 && <ul className="shots">{r.pictures.map((p, i) => <li key={i}><button type="button" title="Show large" onClick={() => onLarge(p)}><img src={p} alt={`Picture ${i + 1} from the clean Windows`} /></button></li>)}</ul>}
      {fine && <p className="hint">This shows that it starts there. Whether it does everything right is for you to see in the pictures or by using it.</p>}
    </section>
  )
}

/** The button, only where Windows has this feature, and the test that waited for a restart. */
export function CleanButton({ project, projects }: { project: BrainProject; projects: BrainProject[] }) {
  const [offered, setOffered] = useState(false)
  const [open, setOpen] = useState<{ id: string; name: string; file?: string } | null>(null)
  const [ready, setReady] = useState<{ projectId: string; file: string } | null>(null)
  useEffect(() => { void call('clean.offered').then(setOffered, () => {}); void call('clean.ready').then(setReady, () => {}) }, [])
  const later = ready && projects.find((p) => p.id === ready.projectId)
  if (!offered) return null
  return (
    <>
      <button type="button" className="ghost" title="Try a finished program on a new, empty Windows" onClick={() => setOpen(project)}>Clean test</button>
      {later && !open && <Dialog title="Windows Sandbox is ready" onClose={() => setReady(null)}><p>Before the restart you wanted to test <strong>{ready.file || 'a program'}</strong> of {later.name} on a clean Windows.</p><footer><button type="button" onClick={() => { void call('clean.forget'); setReady(null) }}>Not any more</button><button type="button" className="primary" data-focus onClick={() => { setOpen({ id: later.id, name: later.name, ...(ready.file ? { file: ready.file } : {}) }); setReady(null) }}>Continue</button></footer></Dialog>}
      {open && <CleanDialog key={open.id} project={open} file={open.file} onClose={() => setOpen(null)} />}
    </>
  )
}
