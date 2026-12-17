// Adding models: from the Ollama library (ollama pull) or from a Hugging Face GGUF repo
// (download the file and its vision projector, then `ollama create`).

import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, statSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { HFFile, HFImportRequest, ProgressEvent } from '../shared/types'
import * as ollama from './ollama'
import { dataRoot } from './store'

type Emit = (p: ProgressEvent) => void

const REPO_RE = /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/
const OLLAMA_BINS = ['/opt/homebrew/bin/ollama', '/usr/local/bin/ollama', '/Applications/Ollama.app/Contents/Resources/ollama']

export async function listHFFiles(repo: string): Promise<HFFile[]> {
  if (!REPO_RE.test(repo)) throw new Error('Use the form owner/repo, for example huihui-ai/Huihui-Qwen3.8-27B-abliterated-GGUF.')
  const res = await fetch(`https://huggingface.co/api/models/${repo}?blobs=true`, { signal: AbortSignal.timeout(20000) })
  if (res.status === 404) throw new Error(`No Hugging Face repo named ${repo}.`)
  if (!res.ok) throw new Error(`Hugging Face answered ${res.status}.`)
  const data = (await res.json()) as { siblings?: { rfilename: string; size?: number }[] }
  return (data.siblings ?? [])
    .filter((s) => s.rfilename.endsWith('.gguf'))
    .map((s) => ({ name: s.rfilename, sizeBytes: s.size ?? 0, isProjector: /mmproj|projector|clip/i.test(s.rfilename) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Guess the chat format from the repo name; the user can override it. */
export function guessChatFormat(repo: string): HFImportRequest['chatFormat'] {
  if (/qwen3\.8/i.test(repo)) return 'qwen3.8'
  if (/qwen3\.[5-7]|holo[34]/i.test(repo)) return 'qwen3.5'
  return 'auto'
}

export function buildModelfile(modelPath: string, projectorPath: string | undefined, format: HFImportRequest['chatFormat']): string {
  const lines = [`FROM ${modelPath}`]
  if (projectorPath) lines.push(`FROM ${projectorPath}`)
  if (format !== 'auto') {
    lines.push('TEMPLATE {{ .Prompt }}', `RENDERER ${format}`, 'PARSER qwen3.5')
    lines.push('PARAMETER top_k 20', 'PARAMETER top_p 0.95', 'PARAMETER min_p 0', 'PARAMETER repeat_penalty 1', 'PARAMETER temperature 0.7')
  }
  return lines.join('\n') + '\n'
}

async function download(url: string, dest: string, label: string, id: string, emit: Emit, signal: AbortSignal): Promise<void> {
  const have = existsSync(dest) ? statSync(dest).size : 0
  const res = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal })
  if (res.status === 416) return // already complete
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${label}.`)
  const resumed = res.status === 206
  const total = Number(res.headers.get('content-length') ?? 0) + (resumed ? have : 0)
  let done = resumed ? have : 0
  let last = 0
  const body = Readable.fromWeb(res.body as never)
  body.on('data', (chunk: Buffer) => {
    done += chunk.length
    if (Date.now() - last > 400) {
      last = Date.now()
      emit({ id, label, status: `Downloading ${label}`, completed: done, total })
    }
  })
  await pipeline(body, createWriteStream(dest, { flags: resumed ? 'a' : 'w' }))
}

function ollamaBin(): string {
  const bin = OLLAMA_BINS.find((b) => existsSync(b))
  if (!bin) throw new Error('Couldn’t find the ollama command. Install Ollama from ollama.com.')
  return bin
}

function runCreate(name: string, modelfile: string, id: string, emit: Emit): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(ollamaBin(), ['create', name, '-f', modelfile])
    let tail = ''
    const onData = (d: Buffer) => {
      tail = (tail + d.toString()).slice(-2000)
      const line = d.toString().split(/[\r\n]+/).filter(Boolean).pop()
      if (line) emit({ id, label: name, status: line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim() })
    }
    p.stdout.on('data', onData)
    p.stderr.on('data', onData)
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ollama create failed: ${tail.trim().split('\n').pop() ?? code}`))))
  })
}

export async function importFromHF(req: HFImportRequest, emit: Emit, signal: AbortSignal): Promise<void> {
  if (!REPO_RE.test(req.repo)) throw new Error('Bad repo name.')
  if (!/^[a-z0-9][a-z0-9._:-]*$/i.test(req.name)) throw new Error('Model names may use letters, digits, dots, dashes and one colon.')
  const id = `hf:${req.name}`
  const dir = join(dataRoot(), 'models', req.repo.replace('/', '__'))
  await mkdir(dir, { recursive: true })
  const base = `https://huggingface.co/${req.repo}/resolve/main/`
  const local = (f: string) => join(dir, f.split('/').pop()!)
  try {
    await download(base + req.file, local(req.file), req.file.split('/').pop()!, id, emit, signal)
    if (req.projector) await download(base + req.projector, local(req.projector), 'vision file', id, emit, signal)
    const mf = join(dir, `${req.name.replace(/[:/]/g, '_')}.Modelfile`)
    await writeFile(mf, buildModelfile(local(req.file), req.projector ? local(req.projector) : undefined, req.chatFormat))
    emit({ id, label: req.name, status: 'Adding to Ollama' })
    await runCreate(req.name, mf, id, emit)
    if (!req.keepSourceFiles) await rm(dir, { recursive: true, force: true })
    emit({ id, label: req.name, status: 'Added', done: true })
  } catch (e) {
    emit({ id, label: req.name, status: 'Failed', error: (e as Error).message, done: true })
    throw e
  }
}

export async function pullFromLibrary(name: string, emit: Emit, signal: AbortSignal): Promise<void> {
  const id = `pull:${name}`
  try {
    for await (const p of ollama.pull(name, signal)) {
      if (p.error) throw new Error(p.error)
      emit({ id, label: name, status: p.status, completed: p.completed, total: p.total })
    }
    emit({ id, label: name, status: 'Added', done: true })
  } catch (e) {
    emit({ id, label: name, status: 'Failed', error: (e as Error).message, done: true })
    throw e
  }
}
