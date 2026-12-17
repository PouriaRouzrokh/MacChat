// The memory guard. This Mac has 32 GB of unified memory and model weights are "wired" (macOS can't swap
// them). On 2026-12-16 two ~17 GB models stacked up and the kernel panicked. Every model load goes
// through planLoad() first, and it refuses to stack models or to push wired memory near the ceiling.

import { execFile } from 'node:child_process'
import { open } from 'node:fs/promises'
import { homedir, totalmem } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { LoadCheck, LoadedModel, MemoryStatus } from '../shared/types'
import * as ollama from './ollama'

const run = promisify(execFile)
const GB = 1024 ** 3

/** Wired memory must stay below total RAM minus this reserve after a load. */
export const RESERVE_BYTES = 6 * GB

export function parseVmStat(text: string): { wired: number; free: number } {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 16384)
  const pages = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(text)?.[1] ?? 0)
  return { wired: pages('Pages wired down') * page, free: pages('Pages free') * page }
}

async function gpuCapBytes(total: number): Promise<number> {
  try {
    const { stdout } = await run('/usr/sbin/sysctl', ['-n', 'iogpu.wired_limit_mb'])
    const mb = Number(stdout.trim())
    if (mb > 0) return mb * 1024 * 1024
  } catch {
    /* fall through to the macOS default */
  }
  return Math.round(total * 0.78) // measured default on this Mac: 26.8 GB of 34.4 GB
}

/** Whether the running Ollama server keeps one model at a time (read from its latest startup line). */
export async function ollamaSingleModel(): Promise<boolean | undefined> {
  try {
    const f = await open(join(homedir(), '.ollama', 'logs', 'server.log'), 'r')
    const { size } = await f.stat()
    const len = Math.min(size, 400_000)
    const buf = Buffer.alloc(len)
    await f.read(buf, 0, len, size - len)
    await f.close()
    const hits = [...buf.toString('utf8').matchAll(/OLLAMA_MAX_LOADED_MODELS:(\d+)/g)]
    return hits.length ? hits[hits.length - 1][1] === '1' : undefined
  } catch {
    return undefined
  }
}

export async function getStatus(owned: Set<string>): Promise<MemoryStatus> {
  const total = totalmem()
  const [vm, cap, up, single] = await Promise.all([
    run('/usr/bin/vm_stat').then((r) => parseVmStat(r.stdout)),
    gpuCapBytes(total),
    ollama.isUp(),
    ollamaSingleModel()
  ])
  let loaded: LoadedModel[] = []
  if (up) {
    try {
      loaded = (await ollama.ps()).map((m) => ({
        name: m.name,
        sizeBytes: m.size,
        vramBytes: m.size_vram,
        contextLength: m.context_length,
        expiresAt: m.expires_at,
        ownedByApp: owned.has(m.name)
      }))
    } catch {
      /* Ollama answered /version but not /ps; treat as nothing loaded */
    }
  }
  return { ollamaUp: up, totalBytes: total, wiredBytes: vm.wired, freeBytes: vm.free, gpuCapBytes: cap, loaded, singleModel: single }
}

/** Rough resident size of a model once loaded: weights, KV cache for the context, compute buffers. */
export function estimateNeed(fileBytes: number, contextLength: number): number {
  return fileBytes + (contextLength / 65536) * GB + 1 * GB
}

export function planLoad(status: MemoryStatus, model: string, fileBytes: number, contextLength: number): LoadCheck {
  if (!status.ollamaUp) return { ok: false, kind: 'ollama-down', message: 'Ollama isn’t running. Open the Ollama app, then try again.' }

  const same = status.loaded.find((m) => m.name === model)
  if (same) return { ok: true, reuse: true, unloadFirst: [], contextLength: same.contextLength }

  const others = status.loaded.filter((m) => m.name !== model)
  const foreign = others.filter((m) => !m.ownedByApp)
  if (foreign.length) {
    const list = foreign.map((m) => `${m.name} (${(m.sizeBytes / GB).toFixed(0)} GB)`).join(', ')
    return {
      ok: false,
      kind: 'other-loaded',
      loaded: foreign,
      message: `${list} is already in memory, loaded by another program. Loading ${model} as well could run the Mac out of memory.`
    }
  }

  const freed = others.reduce((s, m) => s + m.sizeBytes, 0)
  const need = estimateNeed(fileBytes, contextLength)
  const ceiling = status.totalBytes - RESERVE_BYTES
  const available = ceiling - (status.wiredBytes - freed)
  if (need > available) {
    return {
      ok: false,
      kind: 'too-big',
      needBytes: need,
      availableBytes: Math.max(0, available),
      message: `${model} needs about ${(need / GB).toFixed(1)} GB, but only ${(Math.max(0, available) / GB).toFixed(1)} GB can be used safely right now.`
    }
  }
  return { ok: true, reuse: false, unloadFirst: others.map((m) => m.name) }
}
