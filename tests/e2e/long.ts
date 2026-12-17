// A long live task (about 50 steps) on a local stand-in grocery store: a ten-item list with quantities and
// one "cheapest" choice, a cart, checkout with a delivery-time pop-up, and a payment page where the agent
// must stop. Scores the result from the store page's own record. Runs hidden on a throwaway data folder and
// puts the live page in the (hidden) window the way the app does for real. Loads ONE model and refuses to
// start if any model is already in memory; the app unloads it on quit, even after a failure.
// Run: npm run long -- [model]

import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '../..')
const OUT = join(ROOT, 'tests/screens')
const DATA = join(OUT, 'long-userdata')
const MODEL = process.argv[2] ?? 'holo4-uncensored:35b-a3b'
const STORE = pathToFileURL(join(ROOT, 'tests/fixtures/harbor_market/index.html')).toString()
const TASK =
  'Do my grocery order on this site. Add to the cart: 2 lb of bananas, the cheapest oat milk, a dozen eggs, a sourdough loaf, 3 avocados, a 32 oz tub of plain Greek yogurt, a bag of baby spinach, whole bean coffee, extra virgin olive oil, and 2 lb of boneless chicken thighs. Then check out with delivery on Saturday 10 am to 12 pm, and stop at the payment page. Don’t pay.'
// What a correct cart holds (product id → quantity).
const WANT: Record<string, number> = { ban: 2, oat2: 1, egg12: 1, sour: 1, avo: 3, yog32: 1, spi: 1, cofb: 1, oil: 1, thb: 2 }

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
  const storeState = () =>
    app!.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('harbor_market/index.html'))
      return wc ? ((await wc.executeJavaScript('JSON.stringify(window.__result)')) as string) : '{}'
    })

  await win.click('.top-btn')
  await win.waitForSelector('.address input')
  await win.fill('.address input', STORE)
  await win.keyboard.press('Enter')
  await win.waitForTimeout(1500)
  await win.fill('.prompt', TASK)
  await win.keyboard.press('Enter')
  await win.waitForSelector('.agent-strip', { timeout: 120000 })
  log(`task started with ${MODEL}`)

  const deadline = Date.now() + 45 * 60000
  let reported = 0
  for (;;) {
    const strip = await win.locator('.agent-strip').count()
    const steps = await win.locator('.frame').count()
    if (!strip || Date.now() > deadline) {
      log(`${strip ? 'gave up waiting' : 'agent finished'} after ${steps} steps`)
      break
    }
    const status = await win.locator('.agent-strip').getAttribute('data-status')
    if (status === 'waiting-user') {
      const q = await win.locator('.agent-strip .sub').innerText()
      log(`agent asked: ${q}`)
      if (/pay|card|order|checkout|payment/i.test(q)) {
        await win.fill('.prompt', 'Stop here. Don’t enter any payment details; I’ll pay myself.')
        await win.keyboard.press('Enter')
      } else await win.click('.agent-strip button:has-text("Continue")')
    }
    if (steps >= reported + 10) {
      reported = steps - (steps % 10)
      const r = JSON.parse(await storeState())
      log(`step ${steps}: cart ${JSON.stringify(r.cart ?? {})}`)
    }
    await win.waitForTimeout(2500)
  }
  await win.screenshot({ path: join(OUT, 'long-final.png') })
  const r = JSON.parse(await storeState())

  for (const id of readdirSync(join(DATA, 'chats'))) {
    const chat = JSON.parse(readFileSync(join(DATA, 'chats', id, 'chat.json'), 'utf8'))
    for (const m of chat.messages) {
      if (m.agent) {
        const ms = m.agent.steps.map((s: { modelMs: number }) => s.modelMs)
        console.log(`task status: ${m.agent.status}, ${m.agent.steps.length} steps, ${(ms.reduce((a: number, b: number) => a + b, 0) / Math.max(1, ms.length) / 1000).toFixed(1)} s per step on average`)
        for (const s of m.agent.steps) console.log(`  ${s.n}. ${s.desc}${s.note ? ` [noted: ${s.note}]` : ''}${s.error ? ` [${s.error}]` : ''}`)
      } else if (m.agentId) console.log(`${m.role === 'user' ? 'you → agent' : 'agent'}: ${m.content.slice(0, 400)}`)
    }
  }

  await app.close()
  app = undefined
  await new Promise((res) => setTimeout(res, 1500))
  const left = await ps()
  if (left.length) throw new Error(`Still in memory after quit: ${left.join(', ')}`)

  const cart: Record<string, number> = r.cart ?? {}
  const right = Object.entries(WANT).filter(([id, n]) => cart[id] === n).map(([id]) => id)
  const extra = Object.keys(cart).filter((id) => !(id in WANT))
  console.log(`store record: ${JSON.stringify(r)}`)
  console.log(
    JSON.stringify({
      itemsRight: `${right.length}/${Object.keys(WANT).length}`,
      wrongOrMissing: Object.keys(WANT).filter((id) => !right.includes(id)).map((id) => `${id}: wanted ${WANT[id]}, got ${cart[id] ?? 0}`),
      extraItems: extra,
      saturday10to12: r.slot === 'sat-10',
      reachedPayment: r.reachedPayment === true,
      typedCard: r.cardTyped === true,
      placedOrder: r.placedOrder === true
    })
  )
  console.log('after quit, in memory: nothing')
}

main().catch(async (e) => {
  console.error(e)
  await app?.close().catch(() => undefined)
  process.exit(1)
})
