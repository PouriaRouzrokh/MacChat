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

export const ID_RE = /^[a-f0-9-]{36}$/
export const FILE_RE = /^[A-Za-z0-9._-]{1,120}$/

const privateChats = new Map<string, Chat>()
// One live object per chat, so the agent loop, streaming and renames all edit the same chat.
const cache = new Map<string, Chat>()

export const dataRoot = () => app.getPath('userData')
const chatsRoot = () => join(dataRoot(), 'chats')
export const chatDir = (id: string) => join(chatsRoot(), id)
const filesDir = (id: string) => join(chatDir(id), 'files')

export function isPrivate(id: string): boolean {
  return privateChats.has(id)
}

export async function createChat(opts: { private?: boolean; model?: string } = {}): Promise<Chat> {
  const now = Date.now()
  const chat: Chat = { id: randomUUID(), title: 'New chat', createdAt: now, updatedAt: now, model: opts.model, messages: [] }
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

function summary(c: Chat): ChatSummary {
  return {
    id: c.id,
    title: c.title,
    updatedAt: c.updatedAt,
    model: c.model,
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

export async function saveChat(chat: Chat): Promise<void> {
  if (chat.private) {
    privateChats.set(chat.id, chat)
    return
  }
  cache.set(chat.id, chat)
  await mkdir(chatDir(chat.id), { recursive: true })
  const file = join(chatDir(chat.id), 'chat.json')
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(chat))
  await rename(tmp, file)
}

/** Store an image for a chat. Returns the reference to keep in the message. */
export async function saveFile(chat: Chat, ext: string, data: Buffer, mime = 'image/png'): Promise<string> {
  if (chat.private) return `data:${mime};base64,${data.toString('base64')}`
  await mkdir(filesDir(chat.id), { recursive: true })
  const name = `${Date.now()}-${randomUUID().slice(0, 8)}.${ext.replace(/[^a-z0-9]/gi, '') || 'png'}`
  await writeFile(join(filesDir(chat.id), name), data)
  return name
}

/** Base64 of an image reference (a stored file name or a data URL). */
export async function readFileBase64(chatId: string, ref: string): Promise<string> {
  if (ref.startsWith('data:')) return ref.slice(ref.indexOf(',') + 1)
  if (!ID_RE.test(chatId) || !FILE_RE.test(ref)) throw new Error('Bad file reference')
  return (await readFile(join(filesDir(chatId), ref))).toString('base64')
}

export function filePath(chatId: string, name: string): string | null {
  if (!ID_RE.test(chatId) || !FILE_RE.test(name)) return null
  return join(filesDir(chatId), name)
}

export async function deleteChat(id: string): Promise<void> {
  if (privateChats.delete(id)) return
  if (!ID_RE.test(id)) return
  cache.delete(id)
  await rm(chatDir(id), { recursive: true, force: true })
}

export async function deleteAllChats(): Promise<void> {
  privateChats.clear()
  cache.clear()
  await rm(chatsRoot(), { recursive: true, force: true })
}

/** Keep the app's data out of Time Machine so deleted chats don't survive in backups. */
export function excludeFromBackups(): void {
  execFile('/usr/bin/tmutil', ['addexclusion', dataRoot()], () => {
    /* best effort; tmutil is absent on some systems */
  })
}
