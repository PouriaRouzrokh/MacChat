// Conversations: sending messages, streaming answers, regenerating, the agent's browser for each chat, and
// browser tasks. While a task runs, whatever the user sends in that chat goes to the agent.

import { randomUUID } from 'node:crypto'
import { dialog, type BrowserWindow, type MessageBoxOptions, type Rectangle } from 'electron'
import { setTimeout as sleep } from 'node:timers/promises'
import { CLOSED_BROWSER, isActiveStatus, type BrowserCommand, type BrowserState, type Chat, type ChatEvent, type Message, type SendRequest } from '../shared/types'
import { AgentBrowser } from './agent/browser'
import { AgentRunner } from './agent/loop'
import { ensureModel, keepAlive, listModels, LoadBlocked } from './models'
import * as ollama from './ollama'
import { getSettings, renderSystemPrompt } from './settings'
import * as store from './store'

type Emit = (e: ChatEvent) => void

const streams = new Map<string, AbortController>()
const browsers = new Map<string, AgentBrowser>()
const runners = new Map<string, AgentRunner>()
let emit: Emit = () => undefined
let mainWindow: BrowserWindow | null = null
let placedChat: string | null = null
/** Test mode never puts a native view on screen: the pane shows stills, which screenshots can see. */
let stillsOnly = false

export function setEmitter(fn: Emit): void {
  emit = fn
}

export function setWindow(win: BrowserWindow, opts: { stillsOnly?: boolean } = {}): void {
  mainWindow = win
  stillsOnly = !!opts.stillsOnly
}

const pushChat = (chat: Chat) => emit({ chatId: chat.id, type: 'chat-updated', chat })

async function saveAndPush(chat: Chat): Promise<void> {
  chat.updatedAt = Date.now()
  await store.saveChat(chat)
  pushChat(chat)
}

function titleFrom(text: string): string {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ')
  return line.length > 60 ? line.slice(0, 57).trimEnd() + '…' : line || 'Image'
}

async function capabilities(model: string): Promise<string[]> {
  return (await listModels()).find((m) => m.name === model)?.capabilities ?? []
}

async function history(chat: Chat): Promise<ollama.OllamaChatMessage[]> {
  const out: ollama.OllamaChatMessage[] = [{ role: 'system', content: renderSystemPrompt(getSettings()) }]
  for (const m of chat.messages) {
    if (m.role === 'user') {
      const images = m.images?.length ? await Promise.all(m.images.map((r) => store.readFileBase64(chat.id, r))) : undefined
      out.push({ role: 'user', content: m.content, images })
    } else if (m.role === 'assistant') {
      // Newer runs post their result as a separate message; older ones kept it on the task card.
      if (m.agent) out.push({ role: 'assistant', content: `[Browser task: ${m.agent.task}]${m.agent.resultId ? '' : ` ${m.agent.summary ?? m.content}`}` })
      else if (!m.error && m.content) out.push({ role: 'assistant', content: m.content })
    }
  }
  return out
}

/** Load the model safely, or tell the UI why not. Returns the context length, or null when blocked. */
async function prepare(chat: Chat, model: string): Promise<number | null> {
  try {
    const ctx = await ensureModel(model, getSettings().contextLength, (sizeBytes) =>
      emit({ chatId: chat.id, type: 'loading-model', model, sizeBytes })
    )
    emit({ chatId: chat.id, type: 'model-ready', model })
    return ctx
  } catch (e) {
    if (e instanceof LoadBlocked) emit({ chatId: chat.id, type: 'blocked', check: e.check, model })
    else emit({ chatId: chat.id, type: 'error', message: (e as Error).message })
    return null
  }
}

export async function send(chatId: string, req: SendRequest): Promise<void> {
  const chat = await store.getChat(chatId)
  if (!chat) throw new Error('That chat no longer exists.')
  // While a task runs in this chat, whatever is sent goes to the agent.
  const runner = runners.get(chatId)
  if (runner?.active) return messageAgent(chat, runner, req.text)
  await refuseDuringTask(chatId)
  const model = chat.model ?? getSettings().defaultModel
  if (!model) throw new Error('Pick a model first.')
  chat.model = model

  const caps = await capabilities(model)
  if ((req.images.length || req.agent) && !caps.includes('vision')) {
    throw new Error(`${model} can’t see images. Pick a model with the Vision badge${req.agent ? ' to use the browser' : ''}.`)
  }

  const images: string[] = []
  for (const img of req.images) {
    const ext = img.mime.split('/')[1] ?? 'png'
    images.push(await store.saveFile(chat, ext, Buffer.from(img.base64, 'base64'), img.mime))
  }
  const userMsg: Message = { id: randomUUID(), role: 'user', content: req.text, images, createdAt: Date.now() }
  if (!chat.messages.length) chat.title = titleFrom(req.text)
  chat.messages.push(userMsg)
  await saveAndPush(chat)

  if (req.agent) await startAgent(chat, model, req)
  else await generate(chat, model, req.thinking ?? getSettings().thinking, caps)
}

async function generate(chat: Chat, model: string, thinking: boolean, caps?: string[]): Promise<void> {
  const ctx = await prepare(chat, model)
  if (ctx === null) return
  caps ??= await capabilities(model)
  const msg: Message = { id: randomUUID(), role: 'assistant', content: '', model, createdAt: Date.now() }
  const messages = await history(chat)
  chat.messages.push(msg)
  emit({ chatId: chat.id, type: 'message-start', messageId: msg.id, model })

  const ac = new AbortController()
  streams.set(chat.id, ac)
  const started = Date.now()
  let thinkStart = 0
  try {
    for await (const c of ollama.chatStream(
      {
        model,
        messages,
        think: thinking && caps.includes('thinking'),
        keep_alive: keepAlive(),
        options: { num_ctx: ctx }
      },
      ac.signal
    )) {
      if (c.error) throw new Error(c.error)
      const th = c.message?.thinking
      const co = c.message?.content
      if (th) {
        thinkStart ||= Date.now()
        msg.thinking = (msg.thinking ?? '') + th
        emit({ chatId: chat.id, type: 'delta', messageId: msg.id, thinking: th })
      }
      if (co) {
        if (thinkStart && msg.thinkingSeconds === undefined) msg.thinkingSeconds = Math.round((Date.now() - thinkStart) / 1000)
        msg.content += co
        emit({ chatId: chat.id, type: 'delta', messageId: msg.id, content: co })
      }
      if (c.done) {
        const secs = (c.eval_duration ?? 0) / 1e9
        msg.stats = {
          promptTokens: c.prompt_eval_count,
          outputTokens: c.eval_count,
          seconds: Math.round((Date.now() - started) / 100) / 10,
          tokensPerSecond: secs > 0 && c.eval_count ? Math.round((c.eval_count / secs) * 10) / 10 : undefined
        }
      }
    }
  } catch (e) {
    if (!ac.signal.aborted) msg.error = (e as Error).message
  } finally {
    streams.delete(chat.id)
    if (thinkStart && msg.thinkingSeconds === undefined) msg.thinkingSeconds = Math.round((Date.now() - thinkStart) / 1000)
    await saveAndPush(chat)
    emit({ chatId: chat.id, type: 'message-end', messageId: msg.id })
  }
}

/**
 * A chat as the UI should see it: a task still marked as running from before Mac Chat last quit is shown as
 * stopped, so the composer doesn't try to message an agent that no longer exists.
 */
export async function openChat(chatId: string): Promise<Chat | null> {
  const chat = await store.getChat(chatId)
  if (!chat || runners.get(chatId)?.active) return chat
  let changed = false
  for (const m of chat.messages) {
    if (m.agent && isActiveStatus(m.agent.status)) {
      m.agent.status = 'stopped'
      m.agent.question = undefined
      m.agent.summary ??= 'Stopped when Mac Chat quit.'
      changed = true
    }
  }
  if (changed) await store.saveChat(chat)
  return chat
}

// ---------- the agent's browser ----------

const emitBrowser = (chatId: string) => emit({ chatId, type: 'browser-state', state: browserState(chatId) })

export function browserState(chatId: string): BrowserState {
  return browsers.get(chatId)?.state() ?? CLOSED_BROWSER
}

/**
 * The chat's browser, opened if needed (fresh: true). A fresh browser goes to `address`, or the start page;
 * an open one stays where it is unless an address is given. A private chat always gets a private profile.
 */
function browserFor(chat: Chat, profile: 'shared' | 'private' = 'shared'): { browser: AgentBrowser; fresh: boolean } {
  const open = browsers.get(chat.id)
  if (open?.alive) return { browser: open, fresh: false }
  const b = new AgentBrowser(chat.private ? 'private' : profile, chat.id)
  let loaded: NodeJS.Timeout | undefined
  b.onChange = () => {
    if (!b.alive && browsers.get(chat.id) === b) {
      browsers.delete(chat.id)
      runners.get(chat.id)?.stop()
      if (placedChat === chat.id) placedChat = null
      if (stills?.chatId === chat.id) showStills(null)
    }
    emitBrowser(chat.id)
    // Showing stills: refresh soon after a page changes, not only on the timer.
    if (stills?.chatId === chat.id) {
      clearTimeout(loaded)
      loaded = setTimeout(() => void sendStill(chat.id), 300)
    }
  }
  b.onUserInput = () => runners.get(chat.id)?.pause()
  b.onTabEvent = (note) => runners.get(chat.id)?.noteTab(note)
  browsers.set(chat.id, b)
  return { browser: b, fresh: true }
}

/** Open what the user or a new task asked for: a fresh browser goes to the start page unless given an address. */
function goTo(b: AgentBrowser, fresh: boolean, address?: string): Promise<void> {
  if (!address && !fresh) return Promise.resolve()
  return b.navigate(address || getSettings().agent.startUrl).catch(() => undefined)
}

export async function openBrowser(chatId: string, opts: { address?: string; profile?: 'shared' | 'private' } = {}): Promise<BrowserState> {
  const chat = await store.getChat(chatId)
  if (!chat) throw new Error('That chat no longer exists.')
  const { browser, fresh } = browserFor(chat, opts.profile)
  void goTo(browser, fresh, opts.address)
  emitBrowser(chatId)
  return browser.state()
}

/** What the user does in the browser pane. Doing anything while a task runs counts as taking over. */
export async function browserCommand(chatId: string, cmd: BrowserCommand): Promise<void> {
  const b = browsers.get(chatId)
  if (!b?.alive) return
  runners.get(chatId)?.pause()
  switch (cmd.type) {
    case 'navigate': {
      const loading = b.navigate(cmd.address)
      b.focusPage()
      await loading
      break
    }
    case 'back':
      b.back()
      break
    case 'forward':
      b.forward()
      break
    case 'reload':
      b.reload()
      break
    case 'stop':
      b.stopLoading()
      break
    case 'activate-tab':
      b.activateTab(cmd.id)
      break
    case 'close-tab':
      b.closeTab(cmd.id)
      break
  }
}

// While a dialog covers the pane, the pane shows stills of the page instead, refreshed every few seconds.
let stills: { chatId: string; timer: NodeJS.Timeout } | null = null
const STILL_EVERY_MS = 2000

async function sendStill(chatId: string): Promise<void> {
  try {
    const b = browsers.get(chatId)
    if (b?.alive) emit({ chatId, type: 'browser-frame', dataUrl: await b.still() })
  } catch {
    /* closing */
  }
}

/** Start (or stop, with null) the stills for one chat. Returns whether they were already running for it. */
function showStills(chatId: string | null): boolean {
  if (stills && stills.chatId === chatId) return true
  if (stills) clearInterval(stills.timer)
  stills = chatId ? { chatId, timer: setInterval(() => void sendStill(chatId), STILL_EVERY_MS) } : null
  return false
}

// The newest wanted placement; older ones still waiting are dropped (a divider drag sends dozens).
let wanted: { chatId: string | null; bounds: Rectangle | null } | null = null
let placing: Promise<void> | null = null

/**
 * Put a chat's live page over the browser pane at `bounds` (CSS pixels of the Mac Chat window), or take it
 * off screen: (chatId, null) while a dialog covers the pane, so the pane shows stills; (null, null) when the
 * pane shows something else or goes away. Only one chat's page is on screen at a time.
 */
export function placeBrowser(chatId: string | null, bounds: Rectangle | null): Promise<void> {
  wanted = { chatId, bounds }
  placing ??= (async () => {
    while (wanted) {
      const w = wanted
      wanted = null
      await place(w.chatId, w.bounds).catch(() => undefined)
    }
    placing = null
  })()
  return placing
}

async function place(chatId: string | null, bounds: Rectangle | null): Promise<void> {
  const b = chatId ? browsers.get(chatId) : undefined
  const asStills = !!b?.alive && (!bounds || stillsOnly || !mainWindow || mainWindow.isDestroyed())
  const already = showStills(asStills ? chatId : null)
  const resized = asStills && !!bounds && b!.resize(bounds.width, bounds.height)
  let stillSent = false
  if (placedChat && (placedChat !== chatId || asStills)) {
    const prevId = placedChat
    placedChat = null
    if (prevId === chatId) {
      // Still first, so the pane never flashes empty while the live page leaves.
      await sendStill(prevId)
      stillSent = true
    }
    browsers.get(prevId)?.unplace()
  }
  if (asStills && !stillSent && (!already || resized)) await sendStill(chatId!)
  if (!b?.alive || asStills || !bounds || !mainWindow) return
  // The renderer measures in CSS pixels; the window may be zoomed (View > Zoom In).
  const z = mainWindow.webContents.getZoomFactor()
  b.place(mainWindow, { x: bounds.x * z, y: bounds.y * z, width: bounds.width * z, height: bounds.height * z })
  placedChat = chatId
}

export async function closeBrowser(chatId: string): Promise<void> {
  runners.get(chatId)?.stop()
  const b = browsers.get(chatId)
  browsers.delete(chatId)
  if (placedChat === chatId) placedChat = null
  if (stills?.chatId === chatId) showStills(null)
  await b?.close()
  emitBrowser(chatId)
}

// ---------- one task at a time ----------

/** The chat whose browser task is under way, if any. */
function activeTask(): { chatId: string; runner: AgentRunner } | null {
  for (const [chatId, runner] of runners) if (runner.active) return { chatId, runner }
  return null
}

/**
 * Mac Chat runs one browser task at a time, and nothing else uses a model while it runs (another chat would
 * swap the agent's model out of memory). Starting a chat, or chatting anywhere but the task's own chat, first
 * offers to stop the task. Returns null when the way is clear, or the task's chat title when the user keeps it.
 */
async function stopOtherTask(chatId: string | null, doing: 'new-chat' | 'send'): Promise<string | null> {
  const task = activeTask()
  if (!task || task.chatId === chatId) return null
  const title = (await store.getChat(task.chatId))?.title ?? 'another chat'
  const opts: MessageBoxOptions = {
    type: 'question',
    message: `A browser task is running in “${title}”.`,
    detail: `Mac Chat works on one task at a time. Stop it to ${doing === 'new-chat' ? 'start a new chat' : 'chat here'}?`,
    buttons: [doing === 'new-chat' ? 'Stop Task and Start New Chat' : 'Stop Task and Send', 'Keep Working'],
    defaultId: 1,
    cancelId: 1
  }
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  if (response !== 0) return title
  task.runner.stop()
  await Promise.race([task.runner.ended, sleep(5000)])
  return null
}

/** A new chat for the sidebar's New chat: the blank one already waiting if there is one, so blank chats don't pile
 * up. Null when the user would rather keep a running task. */
export async function newChat(opts: { private?: boolean }): Promise<Chat | null> {
  if (await stopOtherTask(null, 'new-chat')) return null
  const model = getSettings().defaultModel
  const blank = opts.private ? undefined : (await store.blankChats()).find((c) => !browsers.get(c.id)?.alive)
  if (!blank) return store.createChat({ private: opts.private, model })
  blank.model = model
  blank.updatedAt = Date.now()
  await store.saveChat(blank)
  return blank
}

// ---------- browser tasks ----------

async function startAgent(chat: Chat, model: string, req: SendRequest): Promise<void> {
  const ctx = await prepare(chat, model)
  if (ctx === null) return
  const { browser, fresh } = browserFor(chat, req.agent?.profile)
  const startUrl = req.agent?.startUrl?.trim()
  const msg: Message = {
    id: randomUUID(),
    role: 'assistant',
    content: '',
    model,
    createdAt: Date.now(),
    agent: { task: req.text, status: 'starting', steps: [], startUrl: startUrl || (fresh ? getSettings().agent.startUrl : browser.url()), profile: browser.profile }
  }
  // Registered before the task is saved or its first page loads: messages sent meanwhile reach it, and a
  // chat opened meanwhile isn't mistaken for one left over from before a quit (see openChat).
  const runner = new AgentRunner({ save: (c) => store.saveChat(c), emitChat: (c) => pushChat(c) }, chat, msg, model, ctx, browser)
  runners.set(chat.id, runner)
  chat.messages.push(msg)
  await saveAndPush(chat)
  emitBrowser(chat.id)
  // A task starts on the page that is open, unless the composer named a start page.
  await goTo(browser, fresh, startUrl)
  void runner.start()
}

/** A message for the running agent: shown in the thread, read before its next step (or the answer it awaits). */
async function messageAgent(chat: Chat, runner: AgentRunner, text: string): Promise<void> {
  const t = text.trim()
  if (t) {
    chat.messages.push({ id: randomUUID(), role: 'user', content: t, createdAt: Date.now(), agentId: runner.taskId })
    await saveAndPush(chat)
  }
  runner.tell(t)
}

export function agentControl(chatId: string, cmd: 'pause' | 'resume' | 'stop'): void {
  const r = runners.get(chatId)
  if (!r) return
  if (cmd === 'pause') r.pause()
  if (cmd === 'resume') r.resume()
  if (cmd === 'stop') r.stop()
}

export async function stop(chatId: string): Promise<void> {
  streams.get(chatId)?.abort()
  runners.get(chatId)?.stop()
}

/** Editing or regenerating would cut into a running task's thread, or (in another chat) swap its model out. */
async function refuseDuringTask(chatId: string): Promise<void> {
  if (runners.get(chatId)?.active) throw new Error('Stop the browser task first.')
  const other = await stopOtherTask(chatId, 'send')
  if (other) throw new Error(`A browser task is running in “${other}”. Stop it first, or go back to it.`)
}

export async function regenerate(chatId: string, thinking?: boolean): Promise<void> {
  await refuseDuringTask(chatId)
  const chat = await store.getChat(chatId)
  if (!chat?.model) return
  while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'assistant') chat.messages.pop()
  if (!chat.messages.length) return
  await saveAndPush(chat)
  await generate(chat, chat.model, thinking ?? getSettings().thinking)
}

export async function editAndResend(chatId: string, messageId: string, text: string, thinking?: boolean): Promise<void> {
  await refuseDuringTask(chatId)
  const chat = await store.getChat(chatId)
  if (!chat?.model) return
  const i = chat.messages.findIndex((m) => m.id === messageId && m.role === 'user')
  if (i < 0) return
  chat.messages[i] = { ...chat.messages[i], content: text }
  chat.messages = chat.messages.slice(0, i + 1)
  if (i === 0) chat.title = titleFrom(text)
  await saveAndPush(chat)
  await generate(chat, chat.model, thinking ?? getSettings().thinking)
}

export async function deleteChat(chatId: string): Promise<void> {
  streams.get(chatId)?.abort()
  await closeBrowser(chatId)
  runners.delete(chatId)
  await store.deleteChat(chatId)
}

export async function shutdown(): Promise<void> {
  for (const ac of streams.values()) ac.abort()
  for (const r of runners.values()) r.stop()
  await Promise.allSettled([...browsers.values()].map((b) => b.close()))
  browsers.clear()
  runners.clear()
}
