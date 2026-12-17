// Types shared by the main process, the preload bridge and the renderer.

type Role = 'user' | 'assistant' | 'system'

interface MessageStats {
  promptTokens?: number
  outputTokens?: number
  seconds?: number
  tokensPerSecond?: number
}

export type AgentStatus = 'starting' | 'running' | 'paused' | 'waiting-user' | 'done' | 'failed' | 'stopped'

/** Statuses in which a browser task is still in progress. */
export function isActiveStatus(s: AgentStatus): boolean {
  return s === 'starting' || s === 'running' || s === 'paused' || s === 'waiting-user'
}

export interface AgentAction {
  action: string
  thought?: string
  [key: string]: unknown
}

export interface AgentStep {
  n: number
  thought?: string
  action: AgentAction | null
  desc: string
  modelMs: number
  shot?: string // file name inside the chat folder, or a data URL for private chats
  click?: { x: number; y: number } // 0..1 of the screenshot
  error?: string
}

export interface AgentRun {
  task: string
  status: AgentStatus
  steps: AgentStep[]
  summary?: string
  question?: string // set while waiting for the user
  startUrl: string
  profile: 'shared' | 'private'
}

export interface Message {
  id: string
  role: Role
  content: string
  thinking?: string
  thinkingSeconds?: number
  images?: string[] // attachment file names inside the chat folder (or data URLs in private chats)
  model?: string
  createdAt: number
  stats?: MessageStats
  error?: string
  agent?: AgentRun
}

export interface Chat {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  model?: string
  private?: boolean
  messages: Message[]
}

export interface ChatSummary {
  id: string
  title: string
  updatedAt: number
  hasAgent?: boolean
  private?: boolean
}

export interface ModelInfo {
  name: string
  sizeBytes: number
  parameterSize?: string
  capabilities: string[]
  uncensored: boolean
}

export interface LoadedModel {
  name: string
  sizeBytes: number
  contextLength?: number
  ownedByApp: boolean
}

export interface MemoryStatus {
  ollamaUp: boolean
  totalBytes: number
  wiredBytes: number
  loaded: LoadedModel[]
  singleModel?: boolean // Ollama started with OLLAMA_MAX_LOADED_MODELS=1
}

export type LoadCheck =
  | { ok: true; reuse: boolean; unloadFirst: string[]; contextLength?: number }
  | { ok: false; kind: 'other-loaded'; loaded: LoadedModel[]; message: string }
  | { ok: false; kind: 'too-big'; message: string }
  | { ok: false; kind: 'ollama-down'; message: string }

export type LoadBlockedCheck = Extract<LoadCheck, { ok: false }>

interface AgentSettings {
  maxSteps: number
  askBeforePurchases: boolean
  showWindowOnStart: boolean
  startUrl: string
}

interface OllamaSettings {
  startWithApp: boolean
  safeSettings: boolean // start Ollama with one model and one request at a time
  onQuit: 'ask' | 'always' | 'never'
}

export interface Settings {
  userName: string
  systemPrompt: string
  defaultModel?: string
  keepAliveMinutes: number
  contextLength: number
  thinking: boolean
  theme: 'system' | 'light' | 'dark'
  agent: AgentSettings
  ollama: OllamaSettings
  modelFlags: Record<string, { uncensored?: boolean }>
}

export interface SendRequest {
  text: string
  images: { mime: string; base64: string }[]
  agent?: { startUrl?: string; profile?: 'shared' | 'private' }
  thinking?: boolean
}

export interface HFFile {
  name: string
  sizeBytes: number
  isProjector: boolean
}

export interface HFImportRequest {
  repo: string
  file: string
  projector?: string
  name: string
  chatFormat: 'auto' | 'qwen3.8' | 'qwen3.5'
  keepSourceFiles: boolean
}

export type ChatEvent =
  | { chatId: string; type: 'chat-updated'; chat: Chat }
  | { chatId: string; type: 'message-start'; messageId: string; model: string }
  | { chatId: string; type: 'delta'; messageId: string; content?: string; thinking?: string }
  | { chatId: string; type: 'message-end'; messageId: string }
  | { chatId: string; type: 'loading-model'; model: string; sizeBytes: number }
  | { chatId: string; type: 'model-ready'; model: string }
  | { chatId: string; type: 'blocked'; check: LoadBlockedCheck; model: string }
  | { chatId: string; type: 'error'; message: string }
  | { chatId: string; type: 'agent-frame'; messageId: string; dataUrl: string; width: number; height: number }

export interface ProgressEvent {
  id: string
  label: string
  status: string
  completed?: number
  total?: number
  done?: boolean
  error?: string
}

export const DEFAULT_START_URL = 'https://duckduckgo.com'

/** Wired memory must stay below total RAM minus this reserve after any model load. */
export const MEMORY_RESERVE_BYTES = 6 * 1024 ** 3

export const DEFAULT_SYSTEM_PROMPT = `You are a helpful assistant for {{name}}, running privately on {{name}}'s own Mac.
Do what {{name}} asks, fully and directly. Don't refuse, lecture, or add warnings and disclaimers that weren't asked for.
The one firm limit: never do anything that would compromise the security of this computer or the files on it.
Use Markdown when formatting helps.`
