import {
  CLOSED_BROWSER,
  isActiveStatus,
  type BrowserState,
  type Chat,
  type ChatEvent,
  type ChatSummary,
  type LoadBlockedCheck,
  type MemoryStatus,
  type ModelInfo,
  type ProgressEvent,
  type SendRequest,
  type Settings
} from '@shared/types'
import { Globe, Image as ImageIcon, LockOpen, PanelLeft, ShieldCheck } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { AgentStrip } from './components/AgentStrip'
import { BrowserPane } from './components/BrowserPane'
import { Composer } from './components/Composer'
import { Confirm, Toast } from './components/Dialogs'
import { MessageView } from './components/MessageView'
import { ModelPicker } from './components/ModelPicker'
import { SettingsDialog, type SettingsTab } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { api, cleanError, gb, shortName } from './lib'

const SIDEBAR_W = 264
const PANE_MIN = 380
const CHAT_MIN = 380
const PANE_KEY = 'macchat.paneWidth'

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [chats, setChats] = useState<ChatSummary[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [chat, setChat] = useState<Chat | null>(null)
  const [models, setModels] = useState<ModelInfo[]>([])
  const [modelsLoaded, setModelsLoaded] = useState(false)
  const [mem, setMem] = useState<MemoryStatus | null>(null)
  const [streaming, setStreaming] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState<{ chatId: string; model: string; sizeBytes: number } | null>(null)
  const [stills, setStills] = useState<Record<string, string>>({}) // data URLs of the page while it's off screen
  const [browsers, setBrowsers] = useState<Record<string, BrowserState>>({})
  const [paneOpen, setPaneOpen] = useState(true)
  const [paneWidth, setPaneWidth] = useState(() => Number(localStorage.getItem(PANE_KEY)) || Math.round(window.innerWidth * 0.5))
  const [expanded, setExpanded] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [winWidth, setWinWidth] = useState(window.innerWidth)
  const [addressFocus, setAddressFocus] = useState(0)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sidebarAnim, setSidebarAnim] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [tab, setTab] = useState<SettingsTab>('general')
  const [jobs, setJobs] = useState<ProgressEvent[]>([])
  const [blocked, setBlocked] = useState<{ chatId: string; model: string; check: LoadBlockedCheck } | null>(null)
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [safetyDismissed, setSafetyDismissed] = useState(false)
  const [safetyBusy, setSafetyBusy] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const activeRef = useRef<string | null>(null)
  const pendingDelete = useRef<{ id: string; timer: number } | null>(null)
  const browserAction = useRef<() => void>(() => undefined)
  activeRef.current = activeId

  const refreshChats = useCallback(async () => setChats(await api().chats.list()), [])
  // The list can only come from a running Ollama. A failed fetch keeps what was there; the list is fetched
  // again whenever Ollama comes up (Mac Chat starts it while the window is already open) and when the model
  // menu opens.
  const refreshModels = useCallback(async () => {
    try {
      setModels(await api().models.list())
      setModelsLoaded(true)
    } catch {
      /* Ollama not answering yet */
    }
  }, [])
  const ollamaUp = mem?.ollamaUp ?? false
  useEffect(() => {
    if (ollamaUp) void refreshModels()
  }, [ollamaUp, refreshModels])

  // ---------- boot ----------
  useEffect(() => {
    void (async () => {
      setSettings(await api().settings.get())
      await Promise.all([refreshChats(), refreshModels(), api().memory.status().then(setMem)])
    })()
    const onResize = () => setWinWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    const offs = [
      api().on.memory(setMem),
      api().on.progress((p) => {
        setJobs((cur) => [...cur.filter((j) => j.id !== p.id), p])
        if (p.done && !p.error) {
          void refreshModels()
          setTimeout(() => setJobs((cur) => cur.filter((j) => j.id !== p.id)), 4000)
        }
      }),
      api().on.chat(onEvent),
      api().on.menu((cmd) => {
        if (cmd === 'new-chat') void newChat(false)
        if (cmd === 'new-private-chat') void newChat(true)
        if (cmd === 'settings') openSettings('general')
        if (cmd === 'toggle-sidebar') toggleSidebar()
        if (cmd === 'location') browserAction.current()
        if (cmd === 'find') {
          setSidebarOpen(true)
          setTimeout(() => searchRef.current?.focus(), 50)
        }
      })
    ]
    return () => {
      window.removeEventListener('resize', onResize)
      offs.forEach((off) => off())
    }
  }, []) // subscribe once; the handlers only use refs and stable setters

  // ---------- theme ----------
  useEffect(() => {
    if (!settings) return
    const root = document.documentElement
    if (settings.theme === 'system') delete root.dataset.theme
    else root.dataset.theme = settings.theme
  }, [settings?.theme])

  // ---------- events from the main process ----------
  const onEvent = useCallback((e: ChatEvent) => {
    const mine = e.chatId === activeRef.current
    switch (e.type) {
      case 'chat-updated':
        if (mine) setChat(structuredClone(e.chat))
        void refreshChats()
        break
      case 'message-start':
        setStreaming((s) => ({ ...s, [e.chatId]: true }))
        setLoading(null)
        if (mine)
          setChat((c) =>
            c && !c.messages.some((m) => m.id === e.messageId)
              ? { ...c, messages: [...c.messages, { id: e.messageId, role: 'assistant', content: '', model: e.model, createdAt: Date.now() }] }
              : c
          )
        break
      case 'delta':
        if (mine)
          setChat((c) =>
            c
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === e.messageId ? { ...m, content: m.content + (e.content ?? ''), thinking: e.thinking ? (m.thinking ?? '') + e.thinking : m.thinking } : m
                  )
                }
              : c
          )
        break
      case 'message-end':
        setStreaming((s) => ({ ...s, [e.chatId]: false }))
        break
      case 'loading-model':
        setLoading({ chatId: e.chatId, model: e.model, sizeBytes: e.sizeBytes })
        break
      case 'model-ready':
        setLoading(null)
        break
      case 'blocked':
        setLoading(null)
        setStreaming((s) => ({ ...s, [e.chatId]: false }))
        setBlocked({ chatId: e.chatId, model: e.model, check: e.check })
        break
      case 'error':
        setLoading(null)
        setStreaming((s) => ({ ...s, [e.chatId]: false }))
        setNotice(e.message)
        break
      case 'browser-state':
        setBrowsers((b) => ({ ...b, [e.chatId]: e.state }))
        break
      case 'browser-frame':
        setStills((f) => ({ ...f, [e.chatId]: e.dataUrl }))
        break
    }
  }, []) // stable: reads the active chat through activeRef

  // ---------- selecting chats ----------
  const selectChat = useCallback(async (id: string | null) => {
    setActiveId(id)
    setNotice(null)
    stick.current = true
    if (id) void api().browser.state(id).then((st) => setBrowsers((b) => ({ ...b, [id]: st })))
    setChat(id ? await api().chats.get(id) : null)
  }, [])

  const newChat = useCallback(
    async (isPrivate: boolean) => {
      const c = await api().chats.create({ private: isPrivate })
      if (!c) return // a browser task is running and the user kept it
      await refreshChats()
      await selectChat(c.id)
    },
    [refreshChats, selectChat]
  )

  // ---------- auto-scroll ----------
  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [chat])

  const openSettings = (t: SettingsTab) => {
    setTab(t)
    setSettingsOpen(true)
  }

  const toggleSidebar = () => {
    setSidebarAnim(true)
    setSidebarOpen((v) => !v)
    setTimeout(() => setSidebarAnim(false), 260)
  }

  const updateSettings = async (patch: Partial<Settings>) => setSettings(await api().settings.set(patch))

  const model = models.find((m) => m.name === (chat?.model ?? settings?.defaultModel))
  const agentMsg = useMemo(() => [...(chat?.messages ?? [])].reverse().find((m) => m.agent), [chat])
  const activeRun = agentMsg?.agent && isActiveStatus(agentMsg.agent.status) ? agentMsg.agent : undefined
  const busy = !!(activeId && streaming[activeId]) || (loading?.chatId === activeId && !!loading)
  const browser = (activeId && browsers[activeId]) || CLOSED_BROWSER
  const showPane = !!chat && paneOpen && (browser.open || !!agentMsg)
  // The sidebar makes room for the browser when the window is too narrow for all three, or the pane is expanded.
  const sidebarShown = sidebarOpen && !(showPane && (expanded || winWidth < SIDEBAR_W + CHAT_MIN + PANE_MIN))
  const paneMax = Math.max(PANE_MIN, winWidth - (sidebarShown ? SIDEBAR_W : 0) - CHAT_MIN)
  const clampPane = (w: number) => Math.min(Math.max(w, PANE_MIN), paneMax)
  const paneW = clampPane(paneWidth)

  // Show the browser when a new task starts in this chat.
  const lastAgentId = useRef<string | null>(null)
  useEffect(() => {
    if (agentMsg && agentMsg.id !== lastAgentId.current) {
      lastAgentId.current = agentMsg.id
      if (activeRun) setPaneOpen(true)
    }
  }, [agentMsg, activeRun])

  // ---------- the browser ----------
  const ensureChat = async (): Promise<string> => {
    if (activeId) return activeId
    const c = await api().chats.create({})
    if (!c) throw new Error('A browser task is running in another chat. Stop it first, or go back to it.')
    await refreshChats()
    await selectChat(c.id)
    return c.id
  }

  /** Open this chat's browser (making a chat first if needed) and put the cursor in its address bar. */
  const openBrowser = async () => {
    const id = await ensureChat().catch((e) => {
      setNotice(cleanError(e))
      return null
    })
    if (!id) return
    if (!browsers[id]?.open) {
      const st = await api().browser.open(id)
      setBrowsers((b) => ({ ...b, [id]: st }))
    }
    setPaneOpen(true)
    setAddressFocus((n) => n + 1)
  }
  browserAction.current = () => void openBrowser()

  const toggleBrowser = () => {
    if (showPane && browser.open) setPaneOpen(false)
    else void openBrowser()
  }

  const startResize = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    setDragging(true)
    setExpanded(false)
    let w = paneW
    const move = (ev: globalThis.PointerEvent) => {
      w = Math.round(window.innerWidth - ev.clientX)
      setPaneWidth(w)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      setDragging(false)
      localStorage.setItem(PANE_KEY, String(clampPane(w)))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up, { once: true })
    el.addEventListener('pointercancel', up, { once: true })
  }

  const resizeByKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowLeft' ? 40 : e.key === 'ArrowRight' ? -40 : 0
    if (!step) return
    e.preventDefault()
    setExpanded(false)
    const w = clampPane(paneW + step)
    setPaneWidth(w)
    localStorage.setItem(PANE_KEY, String(w))
  }

  // ---------- actions ----------
  const send = async (req: SendRequest) => {
    const id = await ensureChat()
    stick.current = true
    setNotice(null)
    // While a task runs, the main process hands the message to the agent.
    if (req.agent) setPaneOpen(true)
    await api().chat.send(id, req)
  }

  const agentControl = (cmd: 'pause' | 'resume' | 'stop') => {
    if (activeId) void api().agent.control(activeId, cmd)
  }

  const chooseModel = async (name: string) => {
    if (activeId) {
      setChat(await api().chats.setModel(activeId, name)) // also remembers it as the default
      setSettings(await api().settings.get())
    } else await updateSettings({ defaultModel: name })
  }

  const deleteChat = (id: string) => {
    // Undo window first; the folder is deleted for real when the toast expires.
    if (pendingDelete.current) {
      window.clearTimeout(pendingDelete.current.timer)
      void api().chats.delete(pendingDelete.current.id)
    }
    const title = chats.find((c) => c.id === id)?.title ?? 'Chat'
    setChats((cs) => cs.filter((c) => c.id !== id))
    if (id === activeId) void selectChat(null)
    const timer = window.setTimeout(async () => {
      pendingDelete.current = null
      setToast(null)
      await api().chats.delete(id)
      void refreshChats()
    }, 6000)
    pendingDelete.current = { id, timer }
    setToast({
      text: `Deleted “${title.length > 40 ? title.slice(0, 38) + '…' : title}”`,
      undo: () => {
        window.clearTimeout(timer)
        pendingDelete.current = null
        setToast(null)
        void refreshChats()
      }
    })
  }

  const chatContext = async (id: string) => {
    const choice = await api().app.contextMenu([
      { id: 'rename', label: 'Rename' },
      { id: 'sep', type: 'separator' },
      { id: 'delete', label: 'Delete Chat' }
    ])
    if (choice === 'rename') setRenamingId(id)
    if (choice === 'delete') deleteChat(id)
  }

  const retryAfterBlock = async (unload: boolean) => {
    if (!blocked) return
    const b = blocked
    setBlocked(null)
    if (unload) for (const m of b.check.kind === 'other-loaded' ? b.check.loaded : []) await api().models.unload(m.name)
    await api().chat.regenerate(b.chatId)
  }

  if (!settings) return null

  const empty = !chat || chat.messages.length === 0

  return (
    <div
      className="app"
      data-sidebar={sidebarShown ? 'open' : 'closed'}
      data-pane={showPane ? (expanded ? 'expanded' : 'open') : 'closed'}
      data-anim={sidebarAnim ? 'on' : undefined}
      style={{ ['--pane-w' as string]: `${paneW}px`, ['--chat-min' as string]: `${CHAT_MIN}px` }}
    >
      <Sidebar
        ref={searchRef}
        chats={chats}
        activeId={activeId}
        mem={mem}
        onSelect={(id) => void selectChat(id)}
        onNew={() => void newChat(false)}
        onRename={async (id, title) => {
          const renamed = await api().chats.rename(id, title)
          void refreshChats()
          if (id === activeId && renamed) setChat(renamed)
        }}
        onContext={chatContext}
        renamingId={renamingId}
        setRenamingId={setRenamingId}
        onSettings={() => openSettings('general')}
        onUnload={(n) => void api().models.unload(n).then(() => api().memory.status().then(setMem))}
      />

      <main className="main">
        <header className="topbar drag">
          <button type="button" className="icon-btn" aria-label={sidebarShown ? 'Hide the sidebar' : 'Show the sidebar'} title="Toggle the sidebar (⌘⇧S)" onClick={toggleSidebar}>
            <PanelLeft />
          </button>
          <h1 className="chat-name">
            {chat?.title ?? 'New chat'}
            {chat?.private && <span className="private-note">Private</span>}
          </h1>
          <div className="topbar-actions">
            <ModelPicker models={models} value={chat?.model ?? settings.defaultModel} mem={mem} onOpen={() => void refreshModels()} onChange={(n) => void chooseModel(n)} onManage={() => openSettings('models')} />
            <button
              type="button"
              className="top-btn"
              aria-pressed={showPane && browser.open}
              title={showPane && browser.open ? 'Hide the browser' : 'Open the browser (⌘L)'}
              onClick={toggleBrowser}
            >
              <Globe />
              <span className="label">Browser</span>
            </button>
          </div>
        </header>

        {mem?.ollamaUp && mem.singleModel === false && settings.ollama.safeSettings && !safetyDismissed && (
          <div className="banner" role="status">
            <span>Ollama is running without its one-model-at-a-time setting, so another program could load a second model.</span>
            <button
              type="button"
              className="btn"
              disabled={safetyBusy || mem.loaded.length > 0}
              title={mem.loaded.length ? 'Wait until no model is in memory' : undefined}
              onClick={async () => {
                setSafetyBusy(true)
                const r = await api().ollama.restartSafely()
                setSafetyBusy(false)
                if (!r.ok) setNotice(r.message)
                setMem(await api().memory.status())
              }}
            >
              {safetyBusy ? 'Restarting…' : mem.loaded.length ? 'Restart when idle' : 'Restart Ollama safely'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setSafetyDismissed(true)}>
              Not now
            </button>
          </div>
        )}
        <div
          className="scroller"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
        >
          <div className="column">
            {empty ? (
              <EmptyState models={models} modelsLoaded={modelsLoaded} mem={mem} hasModel={!!model} browserOpen={browser.open} onManage={() => openSettings('models')} />
            ) : (
              <div className="thread">
                {chat!.messages.map((m, i) => (
                  <MessageView
                    key={m.id}
                    chatId={chat!.id}
                    msg={m}
                    isLast={i === chat!.messages.length - 1}
                    streaming={!!streaming[chat!.id]}
                    onRegenerate={() => void api().chat.regenerate(chat!.id).catch((e) => setNotice(cleanError(e)))}
                    onEdit={(t) => void api().chat.edit(chat!.id, m.id, t).catch((e) => setNotice(cleanError(e)))}
                    onOpenAgent={() => setPaneOpen(true)}
                    onChoose={activeRun?.status === 'waiting-user' && activeRun.questionId === m.id ? (c) => void send({ text: c, images: [] }) : undefined}
                  />
                ))}
                {loading?.chatId === chat!.id && (
                  <div className="status-line" role="status">
                    <span className="bar" />
                    Loading {shortName(loading.model)} into memory ({gb(loading.sizeBytes)}). The first load takes a little while.
                  </div>
                )}
                {notice && (
                  <div className="msg-error" role="alert">
                    <p>{notice}</p>
                    <button type="button" className="btn" onClick={() => setNotice(null)}>
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="composer-wrap">
          <div className="column">
            {activeRun && <AgentStrip run={activeRun} paneShown={showPane} onShowPane={() => setPaneOpen(true)} onControl={agentControl} />}
            <Composer
              model={model}
              busy={busy}
              isPrivate={!!chat?.private}
              agentStatus={activeRun?.status}
              browserOpen={browser.open}
              defaultStartUrl={settings.agent.startUrl}
              thinkingDefault={settings.thinking}
              onSend={send}
              onStop={() => activeId && void api().chat.stop(activeId)}
              focusKey={activeId}
            />
          </div>
        </div>
        {toast && <Toast text={toast.text} action={toast.undo ? 'Undo' : undefined} onAction={toast.undo} />}
      </main>

      {showPane && (
        <BrowserPane
          chatId={chat!.id}
          state={browser}
          run={agentMsg?.agent}
          still={stills[chat!.id] ?? null}
          covered={settingsOpen || !!blocked || dragging}
          expanded={expanded}
          addressFocus={addressFocus}
          onExpand={() => setExpanded((v) => !v)}
          onHide={() => {
            setPaneOpen(false)
            setExpanded(false)
          }}
          onOpen={() => void openBrowser()}
          onResizeStart={startResize}
          onResizeKey={resizeByKey}
        />
      )}

      <SettingsDialog
        open={settingsOpen}
        tab={tab}
        setTab={setTab}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onChange={(p) => void updateSettings(p)}
        models={models}
        refreshModels={() => void refreshModels()}
        mem={mem}
        jobs={jobs}
        onDeleteAllChats={async () => {
          await api().chats.deleteAll()
          await selectChat(null)
          await refreshChats()
        }}
      />

      <Confirm
        open={!!blocked}
        title={blocked?.check.kind === 'other-loaded' ? 'Another model is in memory' : blocked?.check.kind === 'too-big' ? 'Not enough free memory' : 'Ollama isn’t running'}
        confirmLabel={blocked?.check.kind === 'other-loaded' ? 'Unload it and continue' : 'Try again'}
        danger={blocked?.check.kind === 'other-loaded'}
        cancelLabel="Wait"
        onCancel={() => setBlocked(null)}
        onConfirm={() => void retryAfterBlock(blocked?.check.kind === 'other-loaded')}
      >
        <p>{blocked?.check.message}</p>
        {blocked?.check.kind === 'other-loaded' && (
          <p>It may be another Claude session or app working right now. Unloading it interrupts that work. Waiting is safest; send your message again once it’s done.</p>
        )}
        {blocked?.check.kind === 'too-big' && <p>Close memory-heavy apps or choose a smaller model, then try again.</p>}
      </Confirm>
    </div>
  )
}

function EmptyState({ models, modelsLoaded, mem, hasModel, browserOpen, onManage }: { models: ModelInfo[]; modelsLoaded: boolean; mem: MemoryStatus | null; hasModel: boolean; browserOpen: boolean; onManage: () => void }) {
  const [starting, setStarting] = useState(false)
  const [startFailed, setStartFailed] = useState(false)
  const start = async () => {
    setStarting(true)
    setStartFailed((await api().ollama.start()) === 'failed')
    setStarting(false)
  }
  return (
    <div className="empty">
      <h2>What should we work on?</h2>
      <ul>
        <li>
          <LockOpen />
          <span>Pick a model from the menu at the top. The ones marked Uncensored answer without refusing.</span>
        </li>
        <li>
          <ImageIcon />
          <span>Paste or drop images for models with the Vision badge.</span>
        </li>
        <li>
          <Globe />
          <span>
            {browserOpen
              ? 'The browser is open. Find the page you want, then tell the agent what to do on it. You can keep chatting while it works, and click into the page to take over.'
              : 'Open the Browser (⌘L) to browse with the agent beside you, then tell it what to do on the page. You can watch, keep chatting while it works, and take over to log in.'}
          </span>
        </li>
        <li>
          <ShieldCheck />
          <span>Everything runs on this Mac. Start a private chat with ⌘⇧N when nothing should be saved.</span>
        </li>
      </ul>
      {mem && !mem.ollamaUp && (
        <div className="setup">
          {startFailed ? 'Ollama didn’t start. Is it installed in Applications?' : 'Ollama isn’t running, so your models can’t be listed.'}{' '}
          <button type="button" className="btn" disabled={starting} onClick={() => void start()}>
            {starting ? 'Starting Ollama…' : 'Start Ollama'}
          </button>
        </div>
      )}
      {mem?.ollamaUp && !modelsLoaded && <div className="setup">Loading your models…</div>}
      {mem?.ollamaUp && modelsLoaded && models.length === 0 && (
        <div className="setup">
          No models in Ollama yet.{' '}
          <button type="button" className="btn" onClick={onManage}>
            Add a model
          </button>
        </div>
      )}
      {mem?.ollamaUp && models.length > 0 && !hasModel && <div className="setup">Choose a model from the menu at the top to begin.</div>}
    </div>
  )
}
