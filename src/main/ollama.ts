// Minimal Ollama HTTP client. Talks only to the local server.

export const OLLAMA = 'http://127.0.0.1:11434'

export interface OllamaTag {
  name: string
  size: number
  digest: string
  modified_at?: string
  details?: { family?: string; parameter_size?: string; quantization_level?: string }
}

export interface OllamaPs {
  name: string
  size: number
  size_vram: number
  expires_at?: string
  context_length?: number
}

export interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
  images?: string[]
  thinking?: string
}

export interface OllamaChatChunk {
  message?: { role: string; content?: string; thinking?: string }
  done?: boolean
  done_reason?: string
  prompt_eval_count?: number
  eval_count?: number
  eval_duration?: number
  total_duration?: number
  error?: string
}

async function json<T>(path: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
  const res = await fetch(OLLAMA + path, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`Ollama ${path} failed: ${res.status} ${await res.text().catch(() => '')}`.trim())
  return (await res.json()) as T
}

export async function isUp(): Promise<boolean> {
  try {
    await json('/api/version', undefined, 2500)
    return true
  } catch {
    return false
  }
}

export async function tags(): Promise<OllamaTag[]> {
  return (await json<{ models: OllamaTag[] }>('/api/tags')).models ?? []
}

export async function show(model: string): Promise<{ capabilities?: string[]; details?: OllamaTag['details'] }> {
  return json('/api/show', { method: 'POST', body: JSON.stringify({ model }) })
}

export async function ps(): Promise<OllamaPs[]> {
  return (await json<{ models: OllamaPs[] }>('/api/ps', undefined, 4000)).models ?? []
}

/** Ask Ollama to drop a model from memory right away. */
export async function unload(model: string): Promise<void> {
  await json('/api/generate', { method: 'POST', body: JSON.stringify({ model, keep_alive: 0 }) }, 30000)
}

/** Load a model without generating anything. Resolves once it is resident. */
export async function preload(model: string, keepAlive: string, numCtx: number, signal?: AbortSignal): Promise<void> {
  await json(
    '/api/generate',
    { method: 'POST', body: JSON.stringify({ model, keep_alive: keepAlive, options: { num_ctx: numCtx } }), signal },
    600000
  )
}

export async function* chatStream(body: Record<string, unknown>, signal: AbortSignal): AsyncGenerator<OllamaChatChunk> {
  const res = await fetch(OLLAMA + '/api/chat', { method: 'POST', body: JSON.stringify({ ...body, stream: true }), signal })
  if (!res.ok || !res.body) throw new Error(`Ollama chat failed: ${res.status} ${await res.text().catch(() => '')}`.trim())
  yield* ndjson<OllamaChatChunk>(res.body)
}

export async function chatOnce(body: Record<string, unknown>, signal: AbortSignal): Promise<OllamaChatChunk> {
  const res = await fetch(OLLAMA + '/api/chat', { method: 'POST', body: JSON.stringify({ ...body, stream: false }), signal })
  if (!res.ok) throw new Error(`Ollama chat failed: ${res.status} ${await res.text().catch(() => '')}`.trim())
  return (await res.json()) as OllamaChatChunk
}

export async function* pull(
  model: string,
  signal: AbortSignal
): AsyncGenerator<{ status: string; total?: number; completed?: number; error?: string }> {
  const res = await fetch(OLLAMA + '/api/pull', { method: 'POST', body: JSON.stringify({ model, stream: true }), signal })
  if (!res.ok || !res.body) throw new Error(`Ollama pull failed: ${res.status}`)
  yield* ndjson(res.body)
}

export async function remove(model: string): Promise<void> {
  const res = await fetch(OLLAMA + '/api/delete', { method: 'DELETE', body: JSON.stringify({ model }) })
  if (!res.ok) throw new Error(`Couldn't delete ${model}: ${res.status} ${await res.text().catch(() => '')}`.trim())
}

async function* ndjson<T>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (line) yield JSON.parse(line) as T
    }
  }
  if (buf.trim()) yield JSON.parse(buf) as T
}
