// Model catalog and the load/unload lifecycle. The app remembers which models it loaded itself, unloads
// them when you switch or quit, and never unloads a model another program is using.

import type { LoadCheck, MemoryStatus, ModelInfo } from '../shared/types'
import { getStatus, planLoad } from './memory'
import * as ollama from './ollama'
import { getSettings } from './settings'

export const UNCENSORED_RE = /uncensored|abliterat|heretic|obliterat|decensor|unfiltered/i

const owned = new Set<string>()
const capCache = new Map<string, { digest: string; capabilities: string[] }>()

export class LoadBlocked extends Error {
  constructor(public check: LoadCheck) {
    super(check.ok ? 'blocked' : check.message)
  }
}

export async function listModels(): Promise<ModelInfo[]> {
  const tags = await ollama.tags()
  const flags = getSettings().modelFlags
  return Promise.all(
    tags.map(async (m) => {
      let cached = capCache.get(m.name)
      if (!cached || cached.digest !== m.digest) {
        let capabilities: string[] = []
        try {
          capabilities = (await ollama.show(m.name)).capabilities ?? []
        } catch {
          /* an unreadable model still shows up, just without badges */
        }
        cached = { digest: m.digest, capabilities }
        capCache.set(m.name, cached)
      }
      return {
        name: m.name,
        sizeBytes: m.size,
        family: m.details?.family,
        parameterSize: m.details?.parameter_size,
        quantization: m.details?.quantization_level,
        capabilities: cached.capabilities,
        uncensored: flags[m.name]?.uncensored ?? UNCENSORED_RE.test(m.name),
        modifiedAt: m.modified_at
      }
    })
  )
}

/** The models this app loaded itself (live set). */
export function ownedSet(): Set<string> {
  return owned
}

export function memoryStatus(): Promise<MemoryStatus> {
  return getStatus(owned)
}

export function keepAlive(): string {
  return `${Math.max(1, getSettings().keepAliveMinutes)}m`
}

// One load at a time, so two chats can't race each other into stacking models.
let lock: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = lock.then(fn, fn)
  lock = next.catch(() => undefined)
  return next
}

/**
 * Make `model` resident, safely. Returns the context length to use (matching a copy that is already loaded,
 * so Ollama doesn't reload it). Throws LoadBlocked when loading would be unsafe.
 */
export function ensureModel(model: string, contextLength: number, onLoading?: (sizeBytes: number) => void): Promise<number> {
  return serial(async () => {
    const info = (await ollama.tags()).find((m) => m.name === model)
    if (!info) throw new Error(`${model} isn’t installed in Ollama. Add it in Settings → Models.`)
    const check = planLoad(await getStatus(owned), model, info.size, contextLength)
    if (!check.ok) throw new LoadBlocked(check)
    if (check.reuse) return check.contextLength ?? contextLength
    for (const name of check.unloadFirst) {
      await ollama.unload(name)
      owned.delete(name)
    }
    onLoading?.(info.size)
    owned.add(model)
    try {
      await ollama.preload(model, keepAlive(), contextLength)
    } catch (e) {
      owned.delete(model)
      throw e
    }
    // Belt and braces: if the load pushed wired memory past the safe ceiling anyway, back out at once.
    const after = await getStatus(owned)
    if (after.wiredBytes > after.totalBytes - 3 * 1024 ** 3) {
      await unloadModel(model)
      throw new Error(`${model} used more memory than expected, so it was unloaded to keep the Mac stable.`)
    }
    return contextLength
  })
}

export async function unloadModel(name: string): Promise<void> {
  await ollama.unload(name)
  owned.delete(name)
}

/** Unload everything this app loaded. Called on quit. */
export async function unloadOwned(): Promise<void> {
  await Promise.allSettled([...owned].map((n) => ollama.unload(n)))
  owned.clear()
}
