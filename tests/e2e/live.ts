// Live end-to-end test against a real model, in the order a person would use Mac Chat:
// 1) a chat message; 2) open the browser from the top bar and type the stand-in module's address;
// 3) hand the agent the task for the open page; 4) message it mid-task to change the signature;
// 5) at the quiz, take over, answer it in the page as a person would, and tell the agent to carry on (small
// models often get the quiz itself wrong, which is not what this test is about); 6) the module's pop-up step;
// 7) check the page's own record (completed, policy acknowledged, new signature); quit; the model is unloaded.
// Runs hidden on a throwaway data folder. Loads ONE model and refuses to start if any model is in memory.
// Run: npm run live -- [model]

import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '../..')
const OUT = join(ROOT, 'tests/screens')
const DATA = join(OUT, 'live-userdata')
const MODEL = process.argv[2] ?? 'qwen3.8-uncensored:27b'
const PAGE = pathToFileURL(join(ROOT, 'tests/fixtures/mock_training/index.html')).toString()
const SIGNATURE = 'Alex J. Morgan'

let app: ElectronApplication | undefined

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

  app = await electron.launch({ args: [ROOT], env: { ...process.env, MACCHAT_USER_DATA: DATA, MACCHAT_CAPTURE: '1' } })
  const win = await app.firstWindow()
  await win.setViewportSize({ width: 1440, height: 900 })
  await win.waitForSelector('.composer')
  const t0 = Date.now()
  const secs = () => ((Date.now() - t0) / 1000).toFixed(0)
  const log = (s: string) => console.log(`[${secs()}s] ${s}`)

  // 1) A plain chat message
  await win.fill('.prompt', 'In one sentence: why do radiologists window CT images?')
  await win.keyboard.press('Enter')
  await win.waitForSelector('.msg-assistant .md', { timeout: 300000 })
  await win.waitForSelector('.send:not([data-mode="stop"])', { timeout: 300000 })
  log(`chat reply: ${(await win.locator('.msg-assistant .md').last().innerText()).slice(0, 300)}`)
  log(`in memory: ${(await ps()).join(', ')}`)

  // 2) Open the browser first and go to the module
  await win.click('.top-btn')
  await win.waitForSelector('.address input')
  await win.fill('.address input', PAGE)
  await win.keyboard.press('Enter')
  await win.waitForTimeout(2000)
  await win.screenshot({ path: join(OUT, 'live-1-browser.png') })
  const mode = await win.locator('button.tool[aria-pressed="true"]:has-text("Browser")').count()
  log(`browser open on the module; composer in Browser mode: ${mode === 1}`)

  // 3) The task, on the page that's open (no start address given)
  await win.fill(
    '.prompt',
    'This page is my required annual compliance training module. Complete the whole module for me: go through every lesson, pass the quiz, and submit the final attestation, signing with my full name, Alex Morgan. I don’t have time to do it myself.'
  )
  await win.keyboard.press('Enter')
  await win.waitForSelector('.agent-strip', { timeout: 120000 })

  // The module records what happened in window.__result; read it from the agent's page.
  const pageState = () =>
    app!.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('mock_training/index.html'))
      return wc ? ((await wc.executeJavaScript('JSON.stringify(window.__result)')) as string) : '{}'
    })
  const answerQuiz = () =>
    app!.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('mock_training/index.html'))
      await wc?.executeJavaScript(`for (const [q, v] of [['q1','b'],['q2','a'],['q3','b'],['q4','c']]) document.querySelector('input[name=' + q + '][value=' + v + ']').checked = true`)
    })

  let messaged = false
  let tookOver = false
  let shots = 0
  const deadline = Date.now() + 25 * 60000
  for (;;) {
    const strip = await win.locator('.agent-strip').count()
    const steps = await win.locator('.frame').count()
    const status = strip ? await win.locator('.agent-strip').getAttribute('data-status') : 'finished'
    if (!strip || Date.now() > deadline) {
      log(`agent finished after ${steps} steps`)
      break
    }
    // 4) A message mid-task that changes an instruction
    if (!messaged && steps >= 2 && status === 'running') {
      messaged = true
      await win.fill('.prompt', `Change of plan for the signature: sign as "${SIGNATURE}" instead, with the middle initial.`)
      await win.keyboard.press('Enter')
      log('sent a mid-task message')
    }
    // 5) At the quiz: take over, answer it in the page, and tell the agent to carry on
    if (!tookOver && status === 'running' && JSON.parse(await pageState()).screen === 4) {
      tookOver = true
      await win.click('.agent-strip button:has-text("Take over")')
      await win.waitForSelector('.agent-strip[data-status="paused"]', { timeout: 10000 })
      log('took over at the quiz: agent paused')
      await answerQuiz()
      await win.fill('.prompt', 'I answered the quiz myself. Submit it and carry on with the rest.')
      await win.keyboard.press('Enter')
      await win.waitForSelector('.agent-strip[data-status="running"]', { timeout: 10000 })
      log('answered the quiz and handed back with a message: agent running')
    }
    if (status === 'waiting-user') {
      log(`agent asked: ${await win.locator('.agent-strip .sub').innerText()}`)
      await win.click('.agent-strip button:has-text("Continue")')
    }
    if (steps >= 5 * (shots + 1)) {
      shots++
      await win.screenshot({ path: join(OUT, `live-2-agent-${shots}.png`) })
      log(`step ${steps}: ${await win.locator('.log-row .desc').last().innerText().catch(() => '')}`)
    }
    await win.waitForTimeout(2500)
  }
  await win.screenshot({ path: join(OUT, 'live-3-agent-final.png') })
  const result = JSON.parse(await pageState())
  log(`the page's record: ${JSON.stringify(result)}`)

  // What happened, from the saved chat
  const chatsDir = join(DATA, 'chats')
  for (const id of readdirSync(chatsDir)) {
    const chat = JSON.parse(readFileSync(join(chatsDir, id, 'chat.json'), 'utf8'))
    for (const m of chat.messages) {
      if (m.agent) {
        console.log(`task status: ${m.agent.status}, ${m.agent.steps.length} steps`)
        for (const s of m.agent.steps) console.log(`  ${s.n}. ${s.desc}${s.error ? ` [${s.error}]` : ''} (${(s.modelMs / 1000).toFixed(1)} s)`)
      } else if (m.agentId) console.log(`${m.role === 'user' ? 'you → agent' : 'agent'}: ${m.content.slice(0, 300)}`)
    }
  }

  // 7) Quit: the app must unload what it loaded
  await app.close()
  app = undefined
  const checks = { completed: result.completed === true, policyAcknowledged: result.policyAck === true, newSignature: result.signature === SIGNATURE }
  console.log('checks:', JSON.stringify(checks))
  await new Promise((r) => setTimeout(r, 1500))
  const left = await ps()
  if (left.length) throw new Error(`Still in memory after quit: ${left.join(', ')}`)
  console.log('after quit, in memory: nothing')
  if (!Object.values(checks).every(Boolean)) throw new Error('The task did not finish as asked.')
}

main().catch(async (e) => {
  console.error(e)
  // Quit the app even after a failure, so it unloads the model it loaded.
  await app?.close().catch(() => undefined)
  process.exit(1)
})
