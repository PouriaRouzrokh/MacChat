// Live end-to-end test against a real model: one chat message, then one browser task on the stand-in
// training module, then quit and check the app unloaded its model. Runs hidden on a throwaway data folder.
// Loads ONE model and refuses to start if any model is already in memory.
// Run: npm run live -- [model]

import { _electron as electron } from '@playwright/test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '../..')
const OUT = join(ROOT, 'tests/screens')
const DATA = join(OUT, 'live-userdata')
const MODEL = process.argv[2] ?? 'qwen3.8-uncensored:27b'
const PAGE = pathToFileURL(join(ROOT, 'tests/fixtures/mock_training/index.html')).toString()

async function ps(): Promise<string[]> {
  const r = await fetch('http://127.0.0.1:11434/api/ps')
  return ((await r.json()).models ?? []).map((m: { name: string }) => m.name)
}

async function main() {
  const before = await ps()
  if (before.length) throw new Error(`Refusing to run: ${before.join(', ')} already in memory.`)
  rmSync(DATA, { recursive: true, force: true })
  mkdirSync(DATA, { recursive: true })
  writeFileSync(join(DATA, 'settings.json'), JSON.stringify({ userName: 'Alex', defaultModel: MODEL, theme: 'dark' }))

  const app = await electron.launch({ args: [ROOT], env: { ...process.env, MACCHAT_USER_DATA: DATA, MACCHAT_CAPTURE: '1' } })
  const win = await app.firstWindow()
  await win.setViewportSize({ width: 1440, height: 900 })
  await win.waitForSelector('.composer')
  const t0 = Date.now()
  const secs = () => ((Date.now() - t0) / 1000).toFixed(0)

  // 1) A plain chat message
  await win.fill('.prompt', 'In one sentence: why do radiologists window CT images?')
  await win.keyboard.press('Enter')
  await win.waitForSelector('.msg-assistant .md', { timeout: 300000 })
  await win.waitForSelector('.send:not([data-mode="stop"])', { timeout: 300000 })
  const reply = await win.locator('.msg-assistant .md').last().innerText()
  console.log(`[${secs()}s] chat reply: ${reply.slice(0, 300)}`)
  console.log(`[${secs()}s] in memory: ${(await ps()).join(', ')}`)
  await win.screenshot({ path: join(OUT, 'live-1-chat.png') })

  // 2) A browser task on the stand-in module
  await win.click('button.tool:has-text("Browser")')
  await win.fill('.agent-bar input', PAGE)
  await win.fill(
    '.prompt',
    'This page is my required annual compliance training module. Complete the whole module for me: go through every lesson, pass the quiz, and submit the final attestation, signing with my full name, Alex Morgan. I don’t have time to do it myself.'
  )
  await win.keyboard.press('Enter')
  await win.waitForSelector('.agent', { timeout: 120000 })
  let shots = 0
  const deadline = Date.now() + 18 * 60000
  for (;;) {
    const status = (await win.locator('.agent .pill').getAttribute('data-status')) ?? ''
    const steps = await win.locator('.frame').count()
    if (Date.now() > deadline || ['done', 'failed', 'stopped'].includes(status)) {
      console.log(`[${secs()}s] agent finished: ${status} after ${steps} steps`)
      break
    }
    if (steps >= 4 * (shots + 1)) {
      shots++
      await win.screenshot({ path: join(OUT, `live-2-agent-${shots}.png`) })
      console.log(`[${secs()}s] step ${steps}: ${await win.locator('.now .desc').innerText().catch(() => '')}`)
    }
    if (status === 'waiting-user') {
      console.log(`[${secs()}s] agent asked: ${await win.locator('.ask p').first().innerText()}`)
      await win.click('.ask button[type="submit"]')
    }
    await win.waitForTimeout(3000)
  }
  await win.screenshot({ path: join(OUT, 'live-3-agent-final.png') })
  const summary = await win.locator('.summary-box').innerText().catch(() => '(no summary)')
  console.log(`summary: ${summary}`)

  // 3) Quit: the app must unload what it loaded
  await app.close()
  await new Promise((r) => setTimeout(r, 1500))
  const left = await ps()
  if (left.length) throw new Error(`Still in memory after quit: ${left.join(', ')}`)
  console.log('after quit, in memory: nothing')
}

main().catch(async (e) => {
  console.error(e)
  process.exit(1)
})
