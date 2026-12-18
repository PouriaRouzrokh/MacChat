// Chats on disk, one folder per chat: chat.json plus files/ for pasted images and agent screenshots.
// Private chats never touch the disk: they live in memory and vanish when deleted or when the app quits.
// Deleting a chat removes its folder for real.

import { app } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Chat, ChatSummary } from '../shared/types'

const ID_RE = /^[a-f0-9-]{36}$/
const FILE_RE = /^[A-Za-z0-9._-]{1,120}$/

const privateChats = new Map<string, Chat>()
// A private chat's images and agent screenshots, in memory only. Kept out of the chat object itself, so a long
// task doesn't resend every screenshot to the window with each step.
const privateFiles = new Map<string, Map<string, { mime: string; data: Buffer }>>()
// One live object per chat, so the agent loop, streaming and renames all edit the same chat.
const cache = new Map<string, Chat>()

export const dataRoot = () => app.getPath('userData')
const chatsRoot = () => join(dataRoot(), 'chats')
const chatDir = (id: string) => join(chatsRoot(), id)
const filesDir = (id: string) => join(chatDir(id), 'files')

const NEW_CHAT_TITLE = 'New chat'

export async function createChat(opts: { private?: boolean; model?: string } = {}): Promise<Chat> {
  const now = Date.now()
  const chat: Chat = { id: randomUUID(), title: NEW_CHAT_TITLE, createdAt: now, updatedAt: now, model: opts.model, messages: [] }
  if (opts.private) {
    chat.private = true
    privateChats.set(chat.id, chat)
  } else {
    await saveChat(chat)
  }
  return chat
}

export async function listChats(): Promise<ChatSummary[]> {
  const out: ChatSummary[] = [...privateChats.values()].map(summary)
  if (existsSync(chatsRoot())) {
    for (const id of await readdir(chatsRoot())) {
      if (!ID_RE.test(id)) continue
      try {
        const chat = cache.get(id) ?? (JSON.parse(await readFile(join(chatDir(id), 'chat.json'), 'utf8')) as Chat)
        out.push(summary(chat))
      } catch {
        /* skip a folder whose chat.json is missing or half-written */
      }
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** A saved chat that was never used: no messages and the title it was made with. */
const isBlank = (c: Chat) => !c.private && c.messages.length === 0 && c.title === NEW_CHAT_TITLE

/** The saved blank chats, newest first. */
export async function blankChats(): Promise<Chat[]> {
  const out: Chat[] = []
  for (const s of await listChats()) {
    const c = s.private || s.title !== NEW_CHAT_TITLE ? null : await getChat(s.id)
    if (c && isBlank(c)) out.push(c)
  }
  return out
}

/** Delete blank chats left from earlier sessions (their browsers closed with the app), so they don't pile up. */
export async function pruneBlankChats(): Promise<void> {
  for (const c of await blankChats()) await deleteChat(c.id)
}

function summary(c: Chat): ChatSummary {
  return {
    id: c.id,
    title: c.title,
    updatedAt: c.updatedAt,
    hasAgent: c.messages.some((m) => m.agent),
    private: c.private
  }
}

export async function getChat(id: string): Promise<Chat | null> {
  if (privateChats.has(id)) return privateChats.get(id)!
  if (cache.has(id)) return cache.get(id)!
  if (!ID_RE.test(id)) return null
  try {
    const chat = JSON.parse(await readFile(join(chatDir(id), 'chat.json'), 'utf8')) as Chat
    cache.set(id, chat)
    return chat
  } catch {
    return null
  }
}

// Saves of one chat run one at a time (the agent loop, a message to it and a rename can all save at once),
// and a chat being deleted is never written again, so a late save can't bring its folder back.
const writes = new Map<string, Promise<void>>()
const deleted = new Set<string>()

export function saveChat(chat: Chat): Promise<void> {
  if (chat.private) {
    privateChats.set(chat.id, chat)
    return Promise.resolve()
  }
  if (deleted.has(chat.id)) return Promise.resolve()
  cache.set(chat.id, chat)
  const write = async () => {
    if (deleted.has(chat.id)) return
    await mkdir(chatDir(chat.id), { recursive: true })
    const file = join(chatDir(chat.id), 'chat.json')
    const tmp = `${file}.${randomUUID()}.tmp`
    await writeFile(tmp, JSON.stringify(chat))
    await rename(tmp, file)
  }
  const next = (writes.get(chat.id) ?? Promise.resolve()).then(write, write)
  writes.set(chat.id, next)
  return next
}

/** Store an image for a chat. Returns the reference to keep in the message. */
export async function saveFile(chat: Chat, ext: string, data: Buffer, mime = 'image/png'): Promise<string> {
  const name = `${Date.now()}-${randomUUID().slice(0, 8)}.${ext.replace(/[^a-z0-9]/gi, '') || 'png'}`
  if (chat.private) {
    if (!privateFiles.has(chat.id)) privateFiles.set(chat.id, new Map())
    privateFiles.get(chat.id)!.set(name, { mime, data })
    return name
  }
  await mkdir(filesDir(chat.id), { recursive: true })
  await writeFile(join(filesDir(chat.id), name), data)
  return name
}

/** A private chat's stored image, if `name` is one. */
export function privateFile(chatId: string, name: string): { mime: string; data: Buffer } | undefined {
  return privateFiles.get(chatId)?.get(name)
}

/** Base64 of an image reference (a stored file name or a data URL). */
export async function readFileBase64(chatId: string, ref: string): Promise<string> {
  if (ref.startsWith('data:')) return ref.slice(ref.indexOf(',') + 1)
  const mem = privateFile(chatId, ref)
  if (mem) return mem.data.toString('base64')
  if (!ID_RE.test(chatId) || !FILE_RE.test(ref)) throw new Error('Bad file reference')
  return (await readFile(join(filesDir(chatId), ref))).toString('base64')
}

export function filePath(chatId: string, name: string): string | null {
  if (!ID_RE.test(chatId) || !FILE_RE.test(name)) return null
  return join(filesDir(chatId), name)
}

export async function deleteChat(id: string): Promise<void> {
  privateFiles.delete(id)
  if (privateChats.delete(id)) return
  if (!ID_RE.test(id)) return
  deleted.add(id)
  cache.delete(id)
  await writes.get(id)?.catch(() => undefined)
  await rm(chatDir(id), { recursive: true, force: true })
}

export async function deleteAllChats(): Promise<void> {
  privateChats.clear()
  privateFiles.clear()
  for (const id of cache.keys()) deleted.add(id)
  if (existsSync(chatsRoot())) for (const id of await readdir(chatsRoot())) if (ID_RE.test(id)) deleted.add(id)
  cache.clear()
  await Promise.allSettled(writes.values())
  await rm(chatsRoot(), { recursive: true, force: true })
}

/** Keep the app's data out of Time Machine so deleted chats don't survive in backups. */
export function excludeFromBackups(): void {
  execFile('/usr/bin/tmutil', ['addexclusion', dataRoot()], () => {
    /* best effort; tmutil is absent on some systems */
  })
}
