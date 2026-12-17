import type { AgentRun, ChatSummary, MemoryStatus, ModelInfo } from '@shared/types'

export const api = () => window.mac

/** An IPC error's message without Electron's "Error invoking remote method" prefix. */
export function cleanError(e: unknown): string {
  return (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function gb(bytes: number): string {
  const v = bytes / 1024 ** 3
  return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} GB`
}

export function chatFileUrl(chatId: string, ref: string): string {
  return ref.startsWith('data:') ? ref : `mcfile://chat/${chatId}/${encodeURIComponent(ref)}`
}

export function groupByDate(chats: ChatSummary[]): { label: string; items: ChatSummary[] }[] {
  const startOfDay = new Date()
  startOfDay.setHours(0, 0, 0, 0)
  const day = 86400000
  const today = startOfDay.getTime()
  const buckets: [string, (t: number) => boolean][] = [
    ['Today', (t) => t >= today],
    ['Yesterday', (t) => t >= today - day],
    ['Previous 7 days', (t) => t >= today - 7 * day],
    ['Previous 30 days', (t) => t >= today - 30 * day],
    ['Earlier', () => true]
  ]
  const out: { label: string; items: ChatSummary[] }[] = []
  for (const c of chats) {
    const label = buckets.find(([, test]) => test(c.updatedAt))![0]
    let g = out.find((x) => x.label === label)
    if (!g) out.push((g = { label, items: [] }))
    g.items.push(c)
  }
  return out
}

export async function readImage(file: File): Promise<{ name: string; mime: string; base64: string; url: string }> {
  const buf = await file.arrayBuffer()
  let binary = ''
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  const base64 = btoa(binary)
  const mime = file.type || 'image/png'
  return { name: file.name || 'image', mime, base64, url: `data:${mime};base64,${base64}` }
}

export function statusText(run: AgentRun): string {
  const n = run.steps.length
  switch (run.status) {
    case 'starting':
      return 'Starting'
    case 'running':
      return n ? `Working, step ${n + 1}` : 'Working'
    case 'paused':
      return 'Paused for you'
    case 'waiting-user':
      return 'Waiting for you'
    case 'done':
      return `Done in ${n} ${n === 1 ? 'step' : 'steps'}`
    case 'failed':
      return 'Didn’t finish'
    case 'stopped':
      return 'Stopped'
  }
}

export function modelLoadState(model: string | undefined, mem: MemoryStatus | null): 'live' | 'foreign' | 'idle' {
  const m = mem?.loaded.find((x) => x.name === model)
  if (!m) return 'idle'
  return m.ownedByApp ? 'live' : 'foreign'
}

export function shortName(m: ModelInfo | string | undefined): string {
  const n = typeof m === 'string' ? m : m?.name
  return n ? n.replace(/:latest$/, '') : 'No model'
}
