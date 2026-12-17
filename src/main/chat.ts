// Conversations: sending messages, streaming answers, regenerating, and starting browser-agent tasks.

import { randomUUID } from 'node:crypto'
import type { Chat, ChatEvent, Message, SendRequest } from '../shared/types'
import { AgentBrowser } from './agent/browser'
import { AgentRunner } from './agent/loop'
import { ensureModel, keepAlive, listModels, LoadBlocked } from './models'
import * as ollama from './ollama'
import { getSettings, renderSystemPrompt } from './settings'
import * as store from './store'

type Emit = (e: ChatEvent) => void

const streams = new Map<string, AbortController>()
const agents = new Map<string, { browser: AgentBrowser; runner?: AgentRunner }>()
let emit: Emit = () => undefined

export function setEmitter(fn: Emit): void {
  emit = fn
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
      if (m.agent) out.push({ role: 'assistant', content: `[Browser task: ${m.agent.task}] ${m.agent.summary ?? m.content}` })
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

async function startAgent(chat: Chat, model: string, req: SendRequest): Promise<void> {
  const ctx = await prepare(chat, model)
  if (ctx === null) return
  const s = getSettings()
  const profile = chat.private ? 'private' : (req.agent?.profile ?? 'shared')
  const existing = agents.get(chat.id)
  if (existing?.runner?.active) throw new Error('A browser task is already running in this chat. Stop it first.')

  const startUrl = req.agent?.startUrl?.trim() || ''
  const reuse = existing?.browser.alive && existing.browser.profile === profile
  const browser = reuse ? existing!.browser : new AgentBrowser(profile, chat.id, chat.title, s.agent.showWindowOnStart)
  if (existing && !reuse) await existing.browser.close()

  const msg: Message = {
    id: randomUUID(),
    role: 'assistant',
    content: '',
    model,
    createdAt: Date.now(),
    agent: { task: req.text, status: 'starting', steps: [], startUrl: startUrl || (reuse ? browser.url() : s.agent.startUrl), profile }
  }
  chat.messages.push(msg)
  await saveAndPush(chat)
  if (startUrl || !reuse) await browser.navigate(startUrl || s.agent.startUrl)

  const runner = new AgentRunner(
    {
      save: (c) => store.saveChat(c),
      emitChat: (c) => pushChat(c),
      emitFrame: (chatId, messageId, dataUrl, width, height) => emit({ chatId, type: 'agent-frame', messageId, dataUrl, width, height })
    },
    chat,
    msg,
    model,
    ctx,
    browser
  )
  agents.set(chat.id, { browser, runner })
  void runner.start()
}

export async function stop(chatId: string): Promise<void> {
  streams.get(chatId)?.abort()
  agents.get(chatId)?.runner?.stop()
}

export async function regenerate(chatId: string, thinking?: boolean): Promise<void> {
  const chat = await store.getChat(chatId)
  if (!chat?.model) return
  while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'assistant') chat.messages.pop()
  if (!chat.messages.length) return
  await saveAndPush(chat)
  await generate(chat, chat.model, thinking ?? getSettings().thinking)
}

export async function editAndResend(chatId: string, messageId: string, text: string, thinking?: boolean): Promise<void> {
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

export function agentControl(chatId: string, cmd: 'pause' | 'resume' | 'stop' | 'show' | 'hide' | 'close', note?: string): void {
  const a = agents.get(chatId)
  if (!a) return
  if (cmd === 'pause') a.runner?.pause()
  if (cmd === 'resume') a.runner?.resume(note)
  if (cmd === 'stop') a.runner?.stop()
  if (cmd === 'show') a.browser.show()
  if (cmd === 'hide') a.browser.hide()
  if (cmd === 'close') {
    a.runner?.stop()
    void a.browser.close()
    agents.delete(chatId)
  }
}

export function agentBrowserState(chatId: string): { open: boolean; visible: boolean; windows: number } {
  const a = agents.get(chatId)
  return { open: !!a?.browser.alive, visible: !!a?.browser.visible, windows: a?.browser.windowCount ?? 0 }
}

export async function deleteChat(chatId: string): Promise<void> {
  agentControl(chatId, 'close')
  streams.get(chatId)?.abort()
  await store.deleteChat(chatId)
}

export async function shutdown(): Promise<void> {
  for (const ac of streams.values()) ac.abort()
  await Promise.allSettled(
    [...agents.values()].map(async (a) => {
      a.runner?.stop()
      await a.browser.close()
    })
  )
  agents.clear()
}
