import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  Chat,
  ChatEvent,
  ChatSummary,
  HFFile,
  HFImportRequest,
  MemoryStatus,
  ModelInfo,
  ProgressEvent,
  SendRequest,
  Settings
} from '../shared/types'

const invoke = <T>(channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args) as Promise<T>
function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: unknown, payload: T) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
  settings: {
    get: () => invoke<Settings>('settings:get'),
    set: (patch: Partial<Settings>) => invoke<Settings>('settings:set', patch)
  },
  chats: {
    list: () => invoke<ChatSummary[]>('chats:list'),
    get: (id: string) => invoke<Chat | null>('chats:get', id),
    create: (opts: { private?: boolean } = {}) => invoke<Chat>('chats:create', opts),
    rename: (id: string, title: string) => invoke<Chat>('chats:rename', id, title),
    setModel: (id: string, model: string) => invoke<Chat>('chats:setModel', id, model),
    delete: (id: string) => invoke<void>('chats:delete', id),
    deleteAll: () => invoke<void>('chats:deleteAll')
  },
  chat: {
    send: (id: string, req: SendRequest) => invoke<void>('chat:send', id, req),
    stop: (id: string) => invoke<void>('chat:stop', id),
    regenerate: (id: string, thinking?: boolean) => invoke<void>('chat:regenerate', id, thinking),
    edit: (id: string, messageId: string, text: string, thinking?: boolean) => invoke<void>('chat:edit', id, messageId, text, thinking)
  },
  agent: {
    control: (id: string, cmd: 'pause' | 'resume' | 'stop' | 'show' | 'hide' | 'close', note?: string) =>
      invoke<void>('agent:control', id, cmd, note),
    state: (id: string) => invoke<{ open: boolean; visible: boolean; windows: number }>('agent:state', id),
    clearProfile: () => invoke<void>('agent:clearProfile')
  },
  models: {
    list: () => invoke<ModelInfo[]>('models:list'),
    unload: (name: string) => invoke<void>('models:unload', name),
    delete: (name: string) => invoke<void>('models:delete', name),
    setFlag: (name: string, uncensored: boolean) => invoke<void>('models:setFlag', name, uncensored),
    pull: (name: string) => invoke<void>('models:pull', name),
    hfFiles: (repo: string) => invoke<HFFile[]>('models:hfFiles', repo),
    hfGuess: (repo: string) => invoke<HFImportRequest['chatFormat']>('models:hfGuess', repo),
    importHF: (req: HFImportRequest) => invoke<void>('models:importHF', req),
    cancelJob: (id: string) => invoke<void>('jobs:cancel', id)
  },
  memory: { status: () => invoke<MemoryStatus>('memory:status') },
  ollama: {
    start: () => invoke<'already' | 'started' | 'failed'>('ollama:start'),
    restartSafely: () => invoke<{ ok: boolean; message: string }>('ollama:restartSafely')
  },
  // Only answers in test capture mode (MACCHAT_CAPTURE=1).
  debug: { agentCapture: (url: string) => invoke<string[]>('debug:agentCapture', url) },
  app: {
    info: () => invoke<{ dataPath: string; version: string }>('app:info'),
    openDataFolder: () => invoke<void>('app:openDataFolder'),
    openExternal: (url: string) => invoke<void>('app:openExternal', url),
    pathForFile: (f: File) => webUtils.getPathForFile(f),
    contextMenu: (items: { id: string; label?: string; type?: 'separator' }[]) => invoke<string | null>('menu:popup', items)
  },
  on: {
    chat: (cb: (e: ChatEvent) => void) => on('chat:event', cb),
    progress: (cb: (p: ProgressEvent) => void) => on('progress', cb),
    memory: (cb: (m: MemoryStatus) => void) => on('memory', cb),
    menu: (cb: (cmd: string) => void) => on('menu', cb)
  }
}

export type MacApi = typeof api
contextBridge.exposeInMainWorld('mac', api)
