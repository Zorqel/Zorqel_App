import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, powerSaveBlocker, safeStorage, session, shell, Tray, type IpcMainInvokeEvent } from 'electron'
import { schemas, type Channel, type Payload, type Reply, type Results } from '../shared/ipc'
import { BRAIN_DEFAULTS, sandboxLimits } from '../shared/brain'
import type { AppEvent, Settings } from '../shared/types'
import { Brain, isOwnRule } from './brain/brain'
import { OpenCodeEngine } from './brain/opencode'
import { Chats } from './chats'
import { Connections } from './connections'
import { Db } from './db'
import { Gateway } from './gateway'
import { McpManager } from './mcp'
import { listPresets } from './presets'
import { answerProxyLogins, electronHelper, hiddenPage } from './preview'
import type { FetchLike } from './providers/common'
import { Share } from './share'
import { createPreview, isAppUrl, lockNavigation, registerSchemes, secureSession, APP_ORIGIN } from './security'
import { Sandbox } from './sandbox/sandbox'
import { Setup } from './setup/setup'
import { Toolbox } from './setup/toolbox'
import { readWindows } from './setup/windows'
import { connectStrata, tightRoom } from './strata/connect'
import { Strata } from './strata/strata'
import { FEED, Updater } from './update'
import { Vault } from './vault'
import { Voice } from './voice'

const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
let window: BrowserWindow | null = null

app.enableSandbox()
registerSchemes()
lockNavigation(devUrl)
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', showWindow)
  app.whenReady().then(start).catch((error: Error) => { dialog.showErrorBox('Zorqel could not start', error.message); app.exit(1) })
}

/** It may be minimized, or hidden while the model is shared. */
function showWindow(): void { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus() } }

async function start(): Promise<void> {
  Menu.setApplicationMenu(null)
  const data = path.join(app.getPath('userData'), 'data')
  mkdirSync(data, { recursive: true })
  const encryption = await safeStorage.isAsyncEncryptionAvailable()
  const db = new Db(path.join(data, 'zorqel.db'))
  const vault = new Vault(path.join(data, 'keys.json'), {
    encrypt: async (text) => {
      if (!encryption) throw new Error('Windows encryption is not available, so the key was not saved.')
      return safeStorage.encryptStringAsync(text)
    },
    decrypt: async (bytes) => {
      const result = await safeStorage.decryptStringAsync(bytes)
      return { text: result.result, renew: result.shouldReEncrypt }
    }
  })
  // Uses Chromium's network stack, so Windows proxy and certificate settings apply. Cookies are never sent.
  const fetch: FetchLike = (input, init) => net.fetch(input instanceof URL ? input.href : input, { ...init, credentials: 'omit' })
  const emit = (event: AppEvent) => { if (window && !window.isDestroyed()) window.webContents.send('event', event) }

  const connections = new Connections(db, vault, fetch)
  const mcp = new McpManager(db, vault, app.getVersion(), () => void mcp.list().then((servers) => emit({ type: 'mcp', servers })), fetch, data, path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'tools'))
  const gateway = new Gateway(connections, fetch)
  // Not in Roaming, because it is large, and a short path, because Strata's own are very long. A test copy keeps everything together.
  const large = app.commandLine.hasSwitch('user-data-dir') || !process.env.LOCALAPPDATA ? app.getPath('userData') : path.join(process.env.LOCALAPPDATA, 'Zorqel')
  // The engine's folder has a short name, because Windows limits how long a path is.
  // Only a build for development may use a stand-in for the engine, for its tests.
  const standIn = app.isPackaged || !process.env.ZORQEL_TEST_STRATA ? null : JSON.parse(readFileSync(process.env.ZORQEL_TEST_STRATA, 'utf8'))
  const strata = new Strata(path.join(large, 's'), fetch, { folder: path.join(large, 'models'), places: path.join(data, 'model-folders.json'), busy: () => brain.isRunning(), ...(standIn && { ...standIn, ...(standIn.hardware && { hardware: async () => standIn.hardware }), ...(standIn.python && { python: () => standIn.python }) }) })
  connectStrata(strata, connections, gateway)
  strata.onChange = (state) => emit({ type: 'strata', state })
  const login = { path: process.execPath, args: ['--hidden'] }
  let blocker: number | null = null
  const share = new Share(db, vault, connections, gateway, {
    ...(standIn?.networks && { networks: () => standIn.networks }),
    awake: (on) => {
      if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension')
      else if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null }
    },
    // Windows would start a build for development wrongly, and a copy with a data folder of its own with the normal one.
    ...(app.isPackaged && !app.commandLine.hasSwitch('user-data-dir') && { autostart: { get: () => app.getLoginItemSettings(login).launchItems.some((i) => i.name === 'Zorqel' && i.enabled), set: (on: boolean) => app.setLoginItemSettings({ ...login, name: 'Zorqel', openAtLogin: on, enabled: on }) } })
  })
  const free = () => { if (brain.isRunning()) throw new Error('A task is running in Brain. Let it finish or stop it first.') }
  const chats = new Chats(db, connections, gateway, mcp, emit)
  const engine = path.join(app.isPackaged ? path.join(process.resourcesPath, 'engine') : path.join(app.getAppPath(), 'vendor', 'opencode'), 'opencode.exe')
  answerProxyLogins()
  const sandbox = new Sandbox(electronHelper, app.isPackaged ? path.join(process.resourcesPath, 'sandbox') : path.join(app.getAppPath(), 'vendor', 'sandbox'), path.join(data, 'sandbox'), () => sandboxLimits(settings().brain))
  sandbox.onChange = (status) => emit({ type: 'sandbox', status })
  const voice = new Voice(path.join(large, 'voice'), app.isPackaged ? path.join(process.resourcesPath, 'voice') : path.join(app.getAppPath(), 'vendor', 'voice'), electronHelper, fetch)
  voice.onChange = (state) => emit({ type: 'voice', state })
  const toolbox = new Toolbox(path.join(data, 'tools'), fetch)
  toolbox.onProgress = (id, done, total) => emit({ type: 'tool', id, done, total })
  sandbox.extra = () => toolbox.paths()
  const setup = new Setup(db, sandbox, toolbox, app.getVersion())
  const brain = new Brain(db, connections, gateway, new OpenCodeEngine(engine, path.join(data, 'engine')), data, emit, undefined, () => settings().brain, mcp, sandbox, hiddenPage, undefined, toolbox)
  brain.room = () => tightRoom(strata)
  // Only a build for development may look somewhere else, for its tests.
  const feed = app.isPackaged ? undefined : process.env.ZORQEL_TEST_FEED, updater = new Updater(db, app.getVersion(), path.join(data, 'updates'), fetch, feed ? { latest: `${feed}/latest`, files: `${feed}/`, page: FEED.page } : FEED)
  updater.onChange = (state) => emit({ type: 'update', state })
  connections.onChange = () => emit({ type: 'models' })

  const settings = (): Settings => {
    const saved = db.get("SELECT value FROM settings WHERE key = 'app'")
    const own = saved ? JSON.parse(saved.value) : {}
    return { theme: 'system', defaultModel: null, enterSends: true, sidebar: true, ...own, brain: { ...BRAIN_DEFAULTS, ...own.brain } }
  }
  nativeTheme.themeSource = settings().theme
  const saveFile = async (name: string, extension: string, text: string): Promise<string | null> => {
    const { filePath } = await dialog.showSaveDialog(window!, { defaultPath: name, filters: [{ name: extension.toUpperCase(), extensions: [extension] }] })
    if (filePath) writeFileSync(filePath, text, 'utf8')
    return filePath || null
  }

  const handlers: { [C in Channel]: (payload: Payload<C>) => Results[C] | Promise<Results[C]> } = {
    'connections.list': () => connections.list(),
    'connections.save': (p) => connections.save(p),
    'connections.test': (p) => connections.test(p),
    'connections.remove': (p) => connections.remove(p),
    'connections.refreshModels': (p) => connections.refreshModels(p),
    'models.list': () => connections.models(),
    'models.add': (p) => connections.addModel(p),
    'models.update': (p) => connections.updateModel(p),
    'models.check': (p) => gateway.check(p),
    'models.remove': (p) => connections.removeModel(p),
    'models.setup': (p) => connections.setSetup(p.id, p.setup),
    'models.server': (p) => connections.server(p),
    'models.monitor': (p) => connections.monitor(p),
    'models.tokens': (p) => connections.tokens(p.id, p.text),
    'chats.list': () => chats.list(),
    'chats.create': (p) => chats.create(p),
    'chats.update': (p) => chats.update(p),
    'chats.remove': (p) => chats.remove(p),
    'chats.messages': (p) => chats.messages(p),
    'chats.search': (p) => chats.search(p),
    'chats.export': async (p) => {
      const title = chats.list().find((c) => c.id === p)?.title ?? 'chat'
      const { filePath } = await dialog.showSaveDialog(window!, { defaultPath: `${title.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim().slice(0, 80) || 'chat'}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] })
      if (!filePath) return null
      writeFileSync(filePath, chats.toMarkdown(p), 'utf8')
      return filePath
    },
    'chats.send': (p) => chats.send(p),
    'chats.retry': (p) => chats.retry(p),
    'chats.edit': (p) => chats.edit(p),
    'chats.selectVersion': (p) => chats.selectVersion(p),
    'chats.fork': (p) => chats.fork(p),
    'chats.stop': (p) => chats.stop(p),
    'attachments.add': (p) => chats.addAttachment(p),
    'attachments.data': (p) => chats.attachmentData(p),
    'voice.get': () => voice.state(),
    // It takes long, so the page follows its state and does not wait.
    'voice.install': (p) => { void voice.install(p).catch(() => {}) },
    'voice.stop': () => voice.stop(),
    'voice.remove': () => voice.remove(),
    'voice.hear': (p) => voice.hear(p),
    'projects.list': () => chats.projects(),
    'projects.save': (p) => chats.saveProject(p),
    'projects.remove': (p) => chats.removeProject(p),
    'projects.addFile': (p) => chats.addProjectFile(p),
    'projects.removeFile': (p) => chats.removeProjectFile(p),
    'mcp.list': () => mcp.list(),
    'mcp.save': (p) => mcp.save(p),
    'mcp.setEnabled': (p) => mcp.setEnabled(p.id, p.enabled),
    'mcp.remove': (p) => mcp.remove(p),
    'mcp.presets': () => listPresets(),
    'mcp.usePreset': (p) => mcp.usePreset(p),
    'tools.permit': (p) => {
      if (isOwnRule(p.group)) brain.permit(p.group, p.mode, p.scope, p.projectId)
      else mcp.permit(p.group, p.mode, p.scope)
      chats.recheck()
      brain.recheck()
    },
    'tools.here': (p) => mcp.here.list(p),
    'models.context': (p) => connections.readContext(p),
    'models.show': (p) => connections.show(p),
    'models.rename': (p) => connections.rename(p),
    'approvals.reply': (p) => { chats.replyToApproval(p.id, p.decision); if (p.decision === 'always') setTimeout(() => brain.recheck()) },
    'settings.get': settings,
    'settings.set': (p) => {
      db.run("INSERT OR REPLACE INTO settings VALUES ('app', ?)", JSON.stringify(p))
      nativeTheme.themeSource = p.theme
      return settings()
    },
    'brain.projects': () => brain.projects(),
    'brain.pickFolder': async () => (await dialog.showOpenDialog(window!, { title: 'Choose a project folder', properties: ['openDirectory'] })).filePaths[0] ?? null,
    'brain.addProject': (p) => brain.addProject(p),
    'brain.updateProject': (p) => brain.updateProject(p),
    'brain.removeProject': (p) => brain.removeProject(p),
    'brain.check': (p) => brain.check(p),
    'brain.consent': (p) => brain.consent(p),
    'brain.tasks': () => brain.tasks(),
    'brain.steps': (p) => brain.steps(p),
    'brain.start': (p) => brain.start(p),
    'brain.send': (p) => brain.send(p),
    'brain.decide': (p) => brain.decide(p),
    'brain.panel': (p) => brain.panel(p),
    'brain.refreshPanel': (p) => brain.sendPanel(p),
    'brain.setType': (p) => brain.setType(p),
    'brain.notes': (p) => brain.learning.notes(p),
    'brain.saveNote': (p) => brain.learning.saveNote(p),
    'brain.removeNote': (p) => brain.learning.removeNote(p),
    'brain.approveNote': (p) => brain.learning.approve(p),
    'brain.moveNote': (p) => brain.learning.move(p.id, p.projectId),
    'brain.exportNotes': (p) => saveFile(`zorqel-${p ? 'project-notes' : 'general-lessons'}.json`, 'json', brain.learning.exportNotes(p)),
    'brain.importNotes': async (p) => {
      const file = (await dialog.showOpenDialog(window!, { title: 'Choose a file with notes', properties: ['openFile'], filters: [{ name: 'Notes', extensions: ['json'] }] })).filePaths[0]
      if (!file) return null
      if (statSync(file).size > 20_000_000) throw new Error('This file is too large.')
      return brain.learning.importNotes(readFileSync(file, 'utf8'), p)
    },
    'brain.resetPreview': (p) => brain.learning.resetPreview(p),
    'brain.exportProgress': (p) => saveFile(`zorqel-progress-${p}.csv`, 'csv', `\ufeff${brain.learning.exportProgress(p)}`),
    'brain.resetProgress': (p) => brain.learning.reset(p),
    'brain.progress': (p) => brain.learning.progress(p.type),
    'brain.errors': async (p) => {
      const w = await readWindows(), s = sandbox.status
      return saveFile(`zorqel-errors-${new Date().toISOString().slice(0, 10)}.md`, 'md', brain.errorLog(p, [`Zorqel ${app.getVersion()}`, ...(await setup.problems()), w ? `Windows ${w.release}, build ${w.build}.${w.revision}, ${w.edition}` : 'Windows: not known', `Sandbox: ${s.state}${s.part ? ` (${s.part})` : ''}`]))
    },
    'brain.export': (p) => saveFile(`zorqel-task-${new Date().toISOString().slice(0, 10)}.md`, 'md', brain.toMarkdown(p)),
    'brain.askNow': (p) => brain.askNow(p),
    'brain.takeBack': (p) => brain.takeBack(p),
    'brain.stop': (p) => brain.stop(p),
    'brain.openFolder': async (p) => { const error = await shell.openPath(brain.project(p).folder); if (error) throw new Error('The folder could not be opened.') },
    'brain.picture': (p) => brain.tryouts.picture(p),
    'update.get': () => updater.state(),
    'update.check': () => updater.check(),
    'update.auto': (p) => { updater.setAuto(p); return updater.state() },
    'update.download': () => updater.download(),
    'update.install': async () => {
      if (brain.isRunning()) throw new Error('A task is running. Let it finish or stop it first.')
      await updater.prepare()
      app.quit()
    },
    'sandbox.status': () => sandbox.check(),
    'setup.get': () => setup.state(),
    'setup.accept': () => setup.accept(),
    'setup.check': () => setup.check(),
    'setup.repair': () => { if (brain.isRunning()) throw new Error('A task is running. Stop it first.'); return setup.repair() },
    'setup.update': async () => { await shell.openExternal('ms-settings:windowsupdate') },
    'setup.addTool': async (p) => { await toolbox.get(p); return setup.state() },
    'setup.removeTool': (p) => { if (brain.isRunning()) throw new Error('A task is running. Stop it first.'); toolbox.remove(p); return setup.state() },
    'brain.reply': (p) => brain.reply(p),
    'brain.diff': (p) => brain.diff(p),
    'brain.undo': (p) => brain.undo(p),
    'brain.accept': (p) => brain.accept(p),
    'brain.removeTask': (p) => brain.removeTask(p),
    'strata.get': () => strata.state(),
    'strata.models': () => strata.choices(),
    'strata.offer': (p) => strata.offer(p.folder, p.reuse, p.id),
    'strata.pick': async ({ reuse, id }) => {
      const folder: string | undefined = standIn?.pick ?? (await dialog.showOpenDialog(window!, { title: reuse ? 'Choose the folder with the model files' : 'Choose where the model goes', properties: ['openDirectory'] })).filePaths[0]
      return folder ? strata.choose(folder, reuse, id) : null
    },
    'strata.addOwn': async (kind) => {
      // One window of Windows cannot offer both files and folders.
      const file: string | undefined = standIn?.ownFile ?? (await dialog.showOpenDialog(window!, kind === 'folder' ? { title: 'Choose the folder with the model files', properties: ['openDirectory'] } : { title: 'Choose a model file', properties: ['openFile'], filters: [{ name: 'Models', extensions: ['gguf', 'strata'] }] })).filePaths[0]
      return file ? strata.addOwn(file) : null
    },
    'strata.install': async (p) => {
      free()
      if (p?.reuse && !p.folder) throw new Error('Choose the folder with the model files first.')
      const usual = p && !p.folder ? await strata.offer(null, false, p.id) : null, place = p && { reuse: usual ? !usual.own : p.reuse, folder: p.folder ?? usual!.folder, ...(p.id && { id: p.id }) }
      // It takes long, so the page follows its state and does not wait.
      void strata.install(place ?? undefined).catch(() => {})
    },
    'strata.use': (p) => { free(); void strata.switchTo(p).catch(() => {}) },
    'strata.start': () => strata.start(),
    // Pausing the installation disturbs no task.
    'strata.stop': () => { if (strata.state().phase !== 'installing') free(); return strata.stop() },
    'strata.restart': () => { free(); return strata.restart() },
    'strata.back': () => { free(); return strata.back() },
    'strata.idle': (p) => strata.setIdle(p),
    // Loading and downloading take long, so the page follows the state and does not wait.
    'strata.settings': (p) => { free(); void strata.configure(p).catch(() => {}) },
    'strata.speed': () => { free(); return strata.measure() },
    'strata.remove': async (p) => { free(); if (share.isOn() && strata.state().installed.length < 2) await share.turnOff(); await strata.remove(p) },
    'strata.monitor': () => strata.monitor(),
    'share.get': () => share.state(),
    'share.on': (p) => share.turnOn(p.network),
    'share.off': () => share.turnOff(),
    'share.key': () => share.key(),
    'share.newKey': (p) => share.newKey(p.own),
    'share.port': (p) => share.setPort(p),
    'share.otherPort': () => share.otherPort(),
    'share.choose': (p) => share.choose(p),
    'preview.create': (p) => createPreview(p.kind, p.source),
    'app.info': () => ({ version: app.getVersion(), dataFolder: data, encryption }),
    'app.openLink': async (p) => {
      if (!/^https?:\/\//i.test(p)) throw new Error('Only web links can be opened.')
      const { response } = await dialog.showMessageBox(window!, { type: 'question', message: 'Open this link in your browser?', detail: new URL(p).href, buttons: ['Open', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true })
      if (response === 0) await shell.openExternal(new URL(p).href)
    }
  }

  for (const channel of Object.keys(handlers) as Channel[]) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, payload: unknown): Promise<Reply<unknown>> => {
      // Only the app's own top page may call. Previews and anything else are refused.
      if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !isAppUrl(event.senderFrame?.url ?? '', devUrl))
        return { ok: false, error: 'Not allowed.' }
      const parsed = schemas[channel].safeParse(payload)
      if (!parsed.success) return { ok: false, error: `Invalid input: ${parsed.error.issues[0]?.path.join('.') || 'value'} ${parsed.error.issues[0]?.message ?? ''}`.trim() }
      try { return { ok: true, value: await (handlers[channel] as (p: unknown) => unknown)(parsed.data) } } catch (error) { return { ok: false, error: (error as Error).message } }
    })
  }

  const rendererDir = path.join(import.meta.dirname, '../renderer')
  const ui = session.fromPartition('zorqel-ui')
  secureSession(ui, rendererDir, devUrl)
  // Windows takes the size that fits its screen from this file.
  const icon = app.isPackaged ? path.join(process.resourcesPath, 'icon.ico') : path.join(app.getAppPath(), 'build', 'icon.ico')
  window = new BrowserWindow({
    width: 1280, height: 840, minWidth: 720, minHeight: 520, show: false, title: 'Zorqel',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#12171b' : '#f3f5f7',
    webPreferences: {
      session: ui, preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, sandbox: true, webSecurity: true, webviewTag: false, spellcheck: false, devTools: !app.isPackaged
    }
  })
  // Started with Windows, it goes to the tray, but only while there is a reason to run without a window.
  const quietly = process.argv.includes('--hidden') && share.isOn()
  window.once('ready-to-show', () => { if (!quietly) window?.show() })

  let closing = false, tray: Tray | null = null
  const mayStop = (): boolean => {
    if (!brain.isRunning()) return true
    const choice = dialog.showMessageBoxSync(window!, { type: 'question', message: 'A task is still running. Stop it and close Zorqel?', detail: 'Changes made so far stay in the folder, and you can still undo them later.', buttons: ['Stop and close', 'Keep working'], defaultId: 1, cancelId: 1, noLink: true })
    return choice === 0
  }
  // A model that is loaded, or on its way, goes on without the window, and so does sharing.
  const goesOn = () => share.isOn() || ['installing', 'starting', 'ready'].includes(strata.state().phase)
  const drawTray = () => {
    if (closing) return
    // Without a window, the icon is the only way back. So it stays until the window is open again.
    if (!goesOn() && window?.isVisible() !== false) { tray?.destroy(); tray = null; return }
    if (!tray) {
      tray = new Tray(icon)
      tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Zorqel', click: showWindow }, { type: 'separator' }, { label: 'Quit', click: () => { if (mayStop()) app.quit() } }]))
      tray.on('click', showWindow)
    }
    const { phase } = strata.state()
    tray.setToolTip(share.isOn() ? (share.state().status === 'on' ? 'Zorqel: your model is shared' : 'Zorqel: sharing is on, but does not work now') : phase === 'ready' ? 'Zorqel: your model is loaded' : phase === 'installing' || phase === 'starting' ? 'Zorqel: getting your model ready' : 'Zorqel')
  }
  share.onChange = (state) => { emit({ type: 'share', state }); drawTray() }
  strata.onChange = (state) => { emit({ type: 'strata', state }); drawTray() }
  window.on('show', drawTray)
  if (quietly) drawTray()
  window.on('close', (event) => {
    if (closing) return
    if (goesOn()) {
      drawTray()
      event.preventDefault()
      window?.hide()
      return
    }
    if (!mayStop()) event.preventDefault()
  })
  window.on('closed', () => { window = null })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    if (closing) return
    closing = true
    event.preventDefault()
    chats.stopAll()
    tray?.destroy()
    void Promise.race([Promise.all([mcp.stopAll(), brain.dispose(), share.dispose(), strata.dispose(), voice.dispose()]), new Promise((r) => setTimeout(r, 7000))]).then(() => { updater.dispose(); db.close(); updater.finish(); app.quit() })
  })
  await window.loadURL(devUrl ?? `${APP_ORIGIN}/index.html`)
  mcp.startEnabled()
  void share.begin()
  sandbox.tidy()
  void setup.begin()
  // Tests switch this off, so they never ask GitHub.
  if (!app.commandLine.hasSwitch('no-update-check')) updater.watch()
  await brain.init()
}
