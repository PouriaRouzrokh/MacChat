import { app } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_START_URL, DEFAULT_SYSTEM_PROMPT, type Settings } from '../shared/types'

const DEFAULTS: Settings = {
  userName: '',
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  keepAliveMinutes: 10,
  contextLength: 16384,
  thinking: false,
  theme: 'system',
  agent: { maxSteps: 40, askBeforePurchases: true, showWindowOnStart: false, startUrl: DEFAULT_START_URL },
  ollama: { startWithApp: true, safeSettings: true, onQuit: 'ask' },
  modelFlags: {}
}

let current: Settings | null = null
const file = () => join(app.getPath('userData'), 'settings.json')

export function getSettings(): Settings {
  if (current) return current
  let saved: Partial<Settings> = {}
  try {
    if (existsSync(file())) saved = JSON.parse(readFileSync(file(), 'utf8'))
  } catch {
    saved = {}
  }
  current = {
    ...DEFAULTS,
    ...saved,
    agent: { ...DEFAULTS.agent, ...(saved.agent ?? {}) },
    ollama: { ...DEFAULTS.ollama, ...(saved.ollama ?? {}) },
    modelFlags: saved.modelFlags ?? {}
  }
  return current
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const s = getSettings()
  current = {
    ...s,
    ...patch,
    agent: { ...s.agent, ...(patch.agent ?? {}) },
    ollama: { ...s.ollama, ...(patch.ollama ?? {}) },
    modelFlags: patch.modelFlags ?? s.modelFlags
  }
  const tmp = file() + '.tmp'
  await writeFile(tmp, JSON.stringify(current, null, 2))
  await rename(tmp, file())
  return current
}

/** The system prompt with the user's name filled in. */
export function renderSystemPrompt(s: Settings): string {
  const name = s.userName.trim() || 'the user'
  return s.systemPrompt.replaceAll('{{name}}', name)
}
