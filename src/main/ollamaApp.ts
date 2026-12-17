// Starting and quitting the Ollama server itself. Mac Chat starts Ollama when it opens (with the
// one-model safety setting) and, when it quits, offers to quit Ollama too. It never quits Ollama
// silently while another program is using it.

import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import * as ollama from './ollama'

const run = promisify(execFile)
const APP = '/Applications/Ollama.app'
const BINS = ['/opt/homebrew/bin/ollama', '/usr/local/bin/ollama', `${APP}/Contents/Resources/ollama`]

/** Path of the ollama command-line tool, or undefined if Ollama isn't installed. */
export function ollamaBinary(): string | undefined {
  return BINS.find((b) => existsSync(b))
}
const SAFE_ENV = { OLLAMA_MAX_LOADED_MODELS: '1', OLLAMA_NUM_PARALLEL: '1' }

async function waitUp(up: boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if ((await ollama.isUp()) === up) return true
    await new Promise((r) => setTimeout(r, 400))
  }
  return (await ollama.isUp()) === up
}

/** Put the safety settings into the login session, so Ollama picks them up whenever it starts. */
async function setSafeEnv(): Promise<void> {
  for (const [k, v] of Object.entries(SAFE_ENV)) await run('/bin/launchctl', ['setenv', k, v]).catch(() => undefined)
}

/**
 * Start Ollama if it isn't answering. With `safe`, the one-model settings are set first. A server that is
 * already running is left as it is ('already'); use restartSafely() to apply the settings to it.
 */
export async function ensureRunning(safe: boolean): Promise<'already' | 'started' | 'failed'> {
  if (await ollama.isUp()) return 'already'
  if (safe) await setSafeEnv()
  if (existsSync(APP)) {
    await run('/usr/bin/open', ['-g', '-a', APP]).catch(() => undefined)
  } else {
    const bin = ollamaBinary()
    if (!bin) return 'failed'
    const child = spawn(bin, ['serve'], { detached: true, stdio: 'ignore', env: { ...process.env, ...(safe ? SAFE_ENV : {}) } })
    child.unref()
  }
  return (await waitUp(true, 25000)) ? 'started' : 'failed'
}

/** Who else is using Ollama right now: models other programs loaded, and other open connections. */
export async function othersUsing(ownedModels: Set<string>): Promise<string[]> {
  const found: string[] = []
  try {
    for (const m of await ollama.ps()) if (!ownedModels.has(m.name)) found.push(`${m.name} (loaded)`)
  } catch {
    /* Ollama not answering */
  }
  try {
    const { stdout } = await run('/usr/sbin/lsof', ['-nP', '-iTCP:11434', '-sTCP:ESTABLISHED', '-Fpc'])
    let pid = 0
    for (const line of stdout.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1))
      if (line.startsWith('c')) {
        const cmd = line.slice(1)
        if (pid !== process.pid && !/^(ollama|llama-server|Ollama)$/i.test(cmd)) found.push(`${cmd} (connected)`)
      }
    }
  } catch {
    /* lsof exits 1 when nothing matches */
  }
  return [...new Set(found)]
}

/**
 * Quit the Ollama app and any `ollama serve` process (including one started in a terminal).
 * Resolves true once the server has stopped answering, within 8 s.
 */
export async function quit(): Promise<boolean> {
  await run('/usr/bin/pkill', ['-x', 'Ollama']).catch(() => undefined)
  await run('/usr/bin/pkill', ['-f', 'Ollama.app/Contents/Resources/ollama serve']).catch(() => undefined)
  await run('/usr/bin/pkill', ['-f', 'ollama serve']).catch(() => undefined)
  return waitUp(false, 8000)
}

/** Restart Ollama with the safety settings. Refuses while anything is loaded or connected. */
export async function restartSafely(ownedModels: Set<string>): Promise<{ ok: boolean; message: string }> {
  const busy = await othersUsing(new Set())
  if (busy.length) return { ok: false, message: `Ollama is in use (${busy.join(', ')}). Try again once it’s idle.` }
  await setSafeEnv()
  await quit()
  ownedModels.clear()
  const r = await ensureRunning(true)
  return r === 'failed' ? { ok: false, message: 'Ollama didn’t come back. Open the Ollama app.' } : { ok: true, message: 'Ollama restarted with one model at a time.' }
}
