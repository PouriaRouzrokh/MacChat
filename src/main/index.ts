import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Bounds, BrowserCommand, HFImportRequest, ProgressEvent, SendRequest, Settings } from '../shared/types'
import { clearSharedProfile } from './agent/browser'
import * as chat from './chat'
import { guessChatFormat, importFromHF, listHFFiles, pullFromLibrary } from './hf'
import { listModels, memoryStatus, ownedSet, unloadModel, unloadOwned } from './models'
import * as ollamaApp from './ollamaApp'
import * as ollama from './ollama'
import { getSettings, updateSettings } from './settings'
import * as store from './store'

app.setName('Mac Chat')
// Tests run against a throwaway data folder so they never touch real chats.
if (process.env.MACCHAT_USER_DATA) app.setPath('userData', process.env.MACCHAT_USER_DATA)
const CAPTURE = process.env.MACCHAT_CAPTURE === '1'
protocol.registerSchemesAsPrivileged([{ scheme: 'mcfile', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

let win: BrowserWindow | null = null
const isWebUrl = (url: string) => /^https?:\/\//.test(url)
const jobs = new Map<string, AbortController>()

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 920,
    minHeight: 620,
    show: false,
    title: 'Mac Chat',
    ...(CAPTURE ? { width: 1440, height: 900 } : {}),
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 19 },
    vibrancy: 'sidebar',
    visualEffectState: 'followWindow',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true
    }
  })
  // The screenshot script sets MACCHAT_STILLS: its screenshots can't see native views, so the pane shows stills.
  chat.setWindow(win, { stillsOnly: process.env.MACCHAT_STILLS === '1' })
  if (!CAPTURE) win.once('ready-to-show', () => win?.show())
  win.on('closed', () => {
    win = null
    app.quit()
  })

  // The chat window never navigates away; links open in your normal browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (process.env.ELECTRON_RENDERER_URL && url.startsWith(process.env.ELECTRON_RENDERER_URL)) return
    e.preventDefault()
    if (isWebUrl(url)) void shell.openExternal(url)
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'), CAPTURE ? { hash: 'capture' } : undefined)
}

function buildMenu(): void {
  const cmd = (c: string) => () => send('menu', c)
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Mac Chat',
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { label: 'Settings…', accelerator: 'Cmd+,', click: cmd('settings') },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' }
        ]
      },
      {
        label: 'File',
        submenu: [
          { label: 'New Chat', accelerator: 'Cmd+N', click: cmd('new-chat') },
          { label: 'New Private Chat', accelerator: 'Cmd+Shift+N', click: cmd('new-private-chat') },
          { type: 'separator' },
          { label: 'Open Location…', accelerator: 'Cmd+L', click: cmd('location') },
          { type: 'separator' },
          { role: 'close' }
        ]
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { label: 'Toggle Sidebar', accelerator: 'Cmd+Shift+S', click: cmd('toggle-sidebar') },
          { label: 'Find Chat', accelerator: 'Cmd+K', click: cmd('find') },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          ...(app.isPackaged ? [] : [{ role: 'reload' as const }, { role: 'toggleDevTools' as const }])
        ]
      },
      { role: 'windowMenu' }
    ])
  )
}

function handle(channel: string, fn: (...args: never[]) => unknown): void {
  ipcMain.handle(channel, async (_e, ...args) => (fn as (...a: unknown[]) => unknown)(...args))
}

function registerIpc(): void {
  const progress = (p: ProgressEvent) => send('progress', p)

  handle('settings:get', () => getSettings())
  handle('settings:set', (patch: Partial<Settings>) => updateSettings(patch))

  handle('chats:list', () => store.listChats())
  handle('chats:get', (id: string) => chat.openChat(id))
  handle('chats:create', (opts: { private?: boolean }) => chat.newChat({ private: opts?.private }))
  handle('chats:rename', async (id: string, title: string) => {
    const c = await store.getChat(id)
    if (!c) return
    c.title = title.trim().slice(0, 120) || c.title
    await store.saveChat(c)
    return c
  })
  handle('chats:setModel', async (id: string, model: string) => {
    const c = await store.getChat(id)
    if (c) {
      c.model = model
      await store.saveChat(c)
    }
    await updateSettings({ defaultModel: model })
    return c
  })
  handle('chats:delete', (id: string) => chat.deleteChat(id))
  handle('chats:deleteAll', async () => {
    for (const c of await store.listChats()) await chat.closeBrowser(c.id)
    await store.deleteAllChats()
  })

  handle('chat:send', (id: string, req: SendRequest) => chat.send(id, req))
  handle('chat:stop', (id: string) => chat.stop(id))
  handle('chat:regenerate', (id: string, thinking?: boolean) => chat.regenerate(id, thinking))
  handle('chat:edit', (id: string, messageId: string, text: string, thinking?: boolean) => chat.editAndResend(id, messageId, text, thinking))

  handle('agent:control', (id: string, cmd: 'pause' | 'resume' | 'stop') => chat.agentControl(id, cmd))
  handle('agent:clearProfile', () => clearSharedProfile())

  handle('browser:open', (id: string, opts: { address?: string; profile?: 'shared' | 'private' }) => chat.openBrowser(id, opts))
  handle('browser:command', (id: string, cmd: BrowserCommand) => chat.browserCommand(id, cmd))
  handle('browser:place', (id: string | null, bounds: Bounds | null) => chat.placeBrowser(id, bounds))
  handle('browser:close', (id: string) => chat.closeBrowser(id))
  handle('browser:state', (id: string) => chat.browserState(id))

  handle('models:list', () => listModels())
  handle('models:unload', (name: string) => unloadModel(name))
  handle('models:delete', (name: string) => ollama.remove(name))
  handle('models:setFlag', async (name: string, uncensored: boolean) => {
    const flags = { ...getSettings().modelFlags, [name]: { uncensored } }
    await updateSettings({ modelFlags: flags })
  })
  handle('models:pull', async (name: string) => {
    const ac = new AbortController()
    jobs.set(`pull:${name}`, ac)
    try {
      await pullFromLibrary(name, progress, ac.signal)
    } finally {
      jobs.delete(`pull:${name}`)
    }
  })
  handle('models:hfFiles', (repo: string) => listHFFiles(repo))
  handle('models:hfGuess', (repo: string) => guessChatFormat(repo))
  handle('models:importHF', async (req: HFImportRequest) => {
    const ac = new AbortController()
    jobs.set(`hf:${req.name}`, ac)
    try {
      await importFromHF(req, progress, ac.signal)
    } finally {
      jobs.delete(`hf:${req.name}`)
    }
  })
  handle('jobs:cancel', (id: string) => jobs.get(id)?.abort())

  // Native context menus (right-click on a chat). Resolves with the chosen item's id, or null.
  ipcMain.handle('menu:popup', (e, items: { id: string; label?: string; type?: 'separator' }[]) => {
    return new Promise<string | null>((resolve) => {
      const menu = Menu.buildFromTemplate(
        items.map((i) => (i.type === 'separator' ? { type: 'separator' as const } : { label: i.label, click: () => resolve(i.id) }))
      )
      menu.popup({ window: BrowserWindow.fromWebContents(e.sender) ?? undefined, callback: () => setTimeout(() => resolve(null), 50) })
    })
  })

  handle('ollama:restartSafely', () => ollamaApp.restartSafely(ownedSet()))
  handle('ollama:start', async () => {
    const r = await ollamaApp.ensureRunning(getSettings().ollama.safeSettings)
    await memoryStatus().then((m) => send('memory', m), () => undefined)
    return r
  })

  handle('memory:status', () => memoryStatus())
  handle('app:info', () => ({ dataPath: store.dataRoot() }))
  handle('app:openDataFolder', () => shell.openPath(store.dataRoot()))
  handle('app:openExternal', (url: string) => (isWebUrl(url) ? shell.openExternal(url) : undefined))
}

app.whenReady().then(async () => {
  // mcfile://chat/<chatId>/<file> serves a chat's stored images to the UI (from disk, or from memory for a
  // private chat), nothing else.
  protocol.handle('mcfile', (req) => {
    const u = new URL(req.url)
    const [, chatId, raw] = u.pathname.split('/')
    const name = decodeURIComponent(raw ?? '')
    const mem = u.hostname === 'chat' ? store.privateFile(chatId, name) : undefined
    if (mem) return new Response(new Uint8Array(mem.data), { headers: { 'content-type': mem.mime } })
    const p = u.hostname === 'chat' ? store.filePath(chatId, name) : null
    if (!p) return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(p).toString())
  })
  store.excludeFromBackups()
  // Blank chats from earlier sessions go before the window lists the chats.
  await store.pruneBlankChats().catch(() => undefined)
  chat.setEmitter((e) => send('chat:event', e))
  registerIpc()
  buildMenu()
  createWindow()
  // Start Ollama with the app (never in test mode, which must not start or quit the user's Ollama).
  if (!CAPTURE && getSettings().ollama.startWithApp) {
    void ollamaApp.ensureRunning(getSettings().ollama.safeSettings).then(() => memoryStatus().then((m) => send('memory', m), () => undefined))
  }
  setInterval(() => {
    if (win && win.isVisible()) memoryStatus().then((m) => send('memory', m), () => undefined)
  }, 5000)
})

// Quit cleanly: stop agents, close their windows, unload every model this app loaded, then decide about
// Ollama itself (ask, always, never). Ollama is never quit silently while another program is using it.
async function decideOllamaOnQuit(): Promise<void> {
  if (CAPTURE || !(await ollama.isUp())) return
  const mode = getSettings().ollama.onQuit
  if (mode === 'never') return
  const others = await ollamaApp.othersUsing(ownedSet())
  if (mode === 'always' && !others.length) {
    await ollamaApp.quit()
    return
  }
  const { response, checkboxChecked } = await dialog.showMessageBox({
    type: 'question',
    message: 'Quit Ollama too?',
    detail: others.length
      ? `Something else is using Ollama right now: ${others.join(', ')}. Quitting Ollama will interrupt it.`
      : 'Ollama can keep running in the menu bar for other apps. Quitting it frees the memory it uses.',
    buttons: ['Quit Ollama', 'Leave It Running'],
    defaultId: others.length ? 1 : 0,
    cancelId: 1,
    checkboxLabel: others.length ? undefined : 'Remember my choice',
    checkboxChecked: false
  })
  if (checkboxChecked) await updateSettings({ ollama: { ...getSettings().ollama, onQuit: response === 0 ? 'always' : 'never' } })
  if (response === 0) await ollamaApp.quit()
}

let cleaned = false
let quitting = false
app.on('before-quit', (e) => {
  if (cleaned) return
  e.preventDefault()
  if (quitting) return
  quitting = true
  const timeout = new Promise((r) => setTimeout(r, 8000))
  void Promise.race([Promise.allSettled([chat.shutdown(), unloadOwned()]), timeout])
    .then(() => decideOllamaOnQuit())
    .catch(() => undefined)
    .finally(() => {
      cleaned = true
      app.quit()
    })
})

app.on('window-all-closed', () => app.quit())
