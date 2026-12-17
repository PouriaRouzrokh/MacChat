import { describe, expect, it } from 'vitest'
import type { MemoryStatus } from '../src/shared/types'
import { parseVmStat, planLoad } from '../src/main/memory'

const GB = 1024 ** 3
const base = (over: Partial<MemoryStatus> = {}): MemoryStatus => ({
  ollamaUp: true,
  totalBytes: 32 * GB,
  wiredBytes: 5 * GB,
  freeBytes: 10 * GB,
  gpuCapBytes: 25 * GB,
  loaded: [],
  ...over
})

describe('parseVmStat', () => {
  it('reads wired and free pages with the page size', () => {
    const text = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                                     5180.\nPages wired down:                            1387952.\n'
    const r = parseVmStat(text)
    expect(r.free).toBe(5180 * 16384)
    expect(r.wired).toBe(1387952 * 16384)
  })
})

describe('planLoad', () => {
  it('refuses to stack a model on top of one another program loaded (the 2026-12-16 crash)', () => {
    const s = base({ wiredBytes: 22 * GB, loaded: [{ name: 'qwen3.8:27b', sizeBytes: 17 * GB, vramBytes: 17 * GB, ownedByApp: false }] })
    const r = planLoad(s, 'qwen3.8-uncensored:27b', 17.5 * GB, 16384)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('other-loaded')
  })

  it('reuses a model that is already loaded, at its context length', () => {
    const s = base({ loaded: [{ name: 'qwen3.8:27b', sizeBytes: 17 * GB, vramBytes: 17 * GB, contextLength: 32768, ownedByApp: false }] })
    const r = planLoad(s, 'qwen3.8:27b', 17 * GB, 16384)
    expect(r).toEqual({ ok: true, reuse: true, unloadFirst: [], contextLength: 32768 })
  })

  it('unloads its own previous model before loading the next one', () => {
    const s = base({ wiredBytes: 23 * GB, loaded: [{ name: 'holo4-uncensored:35b-a3b', sizeBytes: 18 * GB, vramBytes: 18 * GB, ownedByApp: true }] })
    const r = planLoad(s, 'qwen3.8-uncensored:27b', 17.5 * GB, 16384)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.unloadFirst).toEqual(['holo4-uncensored:35b-a3b'])
  })

  it('refuses a model that would leave less than the reserve for macOS', () => {
    const s = base({ wiredBytes: 12 * GB })
    const r = planLoad(s, 'big:70b', 20 * GB, 16384)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('too-big')
  })

  it('allows a 17.5 GB model on an idle 32 GB Mac', () => {
    expect(planLoad(base(), 'qwen3.8-uncensored:27b', 17.5 * GB, 16384).ok).toBe(true)
  })

  it('says so when Ollama is down', () => {
    const r = planLoad(base({ ollamaUp: false }), 'x', GB, 8192)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('ollama-down')
  })
})
