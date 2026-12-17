// Seeds a throwaway data folder with sample chats, launches the built app hidden (it never takes the screen),
// and saves screenshots of the main states to tests/screens/. Loads no model; needs Ollama running and
// Google Chrome installed (used to render the agent's sample steps).
// Run: npm run capture -- [light|dark]

import { _electron as electron, chromium } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '../..')
const OUT = join(ROOT, 'tests/screens')
const DATA = join(OUT, 'userdata')
const theme = (process.argv[2] as 'light' | 'dark') ?? 'light'
const PAGE = pathToFileURL(join(ROOT, 'tests/fixtures/mock_training/index.html')).toString()

rmSync(DATA, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })

async function agentShots(dir: string): Promise<string[]> {
  mkdirSync(dir, { recursive: true })
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.goto(pathToFileURL(join(ROOT, 'tests/fixtures/mock_training/index.html')).toString())
  const names: string[] = []
  const snap = async (n: number) => {
    const name = `step-${String(n).padStart(2, '0')}.png`
    await page.screenshot({ path: join(dir, name) })
    names.push(name)
  }
  await snap(1)
  await page.click('#start'); await snap(2)
  await page.check('#ack1'); await page.click('#next1'); await snap(3)
  await page.check('#ack2'); await page.click('#next2'); await snap(4)
  await page.check('#ack3'); await page.click('#next3'); await snap(5)
  for (const [q, v] of [['q1', 'b'], ['q2', 'a'], ['q3', 'b'], ['q4', 'c']]) await page.check(`input[name=${q}][value=${v}]`)
  await snap(6)
  await page.click('#submitQuiz'); await page.click('#toAttest')
  const [policy] = await Promise.all([page.waitForEvent('popup'), page.click('#policy')])
  await policy.click('#ack'); await snap(7)
  await page.check('#attest'); await page.fill('#sig', 'Alex Morgan'); await snap(8)
  await page.click('#sign'); await snap(9)
  await browser.close()
  return names
}

function chat(title: string, minutesAgo: number, messages: unknown[] = []) {
  const id = randomUUID()
  const t = Date.now() - minutesAgo * 60000
  return { id, title, createdAt: t, updatedAt: t, model: 'qwen3.8-uncensored:27b', messages }
}

const answer = `**Sensitivity** is how often a test catches people who have the disease. **Specificity** is how often it clears people who don't.

| | Disease present | Disease absent |
|---|---:|---:|
| Test positive | 90 (true positive) | 30 (false positive) |
| Test negative | 10 (false negative) | 870 (true negative) |

From this table:

- Sensitivity = 90 / (90 + 10) = **90%**
- Specificity = 870 / (870 + 30) = **96.7%**

In general, $\\text{sensitivity} = \\frac{TP}{TP + FN}$ and $\\text{specificity} = \\frac{TN}{TN + FP}$.

\`\`\`python
def sens_spec(tp, fn, tn, fp):
    return tp / (tp + fn), tn / (tn + fp)

print(sens_spec(90, 10, 870, 30))  # (0.9, 0.9667)
\`\`\`

A screening test usually favours sensitivity, so it misses few cases; a confirmatory test favours specificity.`

async function main() {
  const main = chat('Sensitivity versus specificity', 4)
  const agentChat = chat('Finish the compliance module', 1)
  const shots = await agentShots(join(DATA, 'chats', agentChat.id, 'files'))
  const descs = [
    ['Clicked Start module', 'The module is on its welcome page; start it.', { x: 0.765, y: 0.755 }],
    ['Clicked I have read this lesson', 'Lesson 1 needs the read checkbox before Next works.', { x: 0.19, y: 0.755 }],
    ['Clicked Next', 'Checkbox ticked; go on to lesson 2.', { x: 0.79, y: 0.755 }],
    ['Clicked Next', 'Lesson 2 read; continue.', { x: 0.79, y: 0.755 }],
    ['Clicked Go to quiz', 'All three lessons read; open the quiz.', { x: 0.772, y: 0.755 }],
    ['Clicked Submit quiz', 'Answers chosen from the lessons: b, a, b, c.', { x: 0.767, y: 0.755 }],
    ['Typed “Alex Morgan”', 'Attestation box ticked; sign with the name given.', { x: 0.32, y: 0.52 }],
    ['Clicked Submit attestation', 'Everything is filled in; submit.', { x: 0.75, y: 0.755 }],
    ['Finished', 'The certificate is showing.', undefined]
  ] as const
  const taskId = randomUUID()
  const resultId = randomUUID()
  const summary = 'Completed all three lessons, passed the quiz **4/4** and submitted the attestation signed “Alex Morgan”. Certificate ID NHS-24-0192 is showing.'
  agentChat.messages = [
    { id: randomUUID(), role: 'user', content: 'Complete the compliance module open in the browser and sign it as Alex Morgan.', createdAt: Date.now() - 70000 },
    {
      id: taskId,
      role: 'assistant',
      content: summary,
      model: 'qwen3.8-uncensored:27b',
      createdAt: Date.now() - 69000,
      agent: {
        task: 'Complete the compliance module open in the browser and sign it as Alex Morgan.',
        status: 'done',
        startUrl: 'file:///mock_training/index.html',
        profile: 'shared',
        summary,
        resultId,
        steps: shots.map((shot, i) => ({
          n: i + 1,
          desc: descs[i][0],
          thought: descs[i][1],
          action: { action: i === shots.length - 1 ? 'done' : 'click' },
          modelMs: 14000 + ((i * 2731) % 9000),
          shot,
          click: descs[i][2]
        }))
      }
    },
    { id: randomUUID(), role: 'user', content: 'Which quiz answers are you choosing?', createdAt: Date.now() - 66000, agentId: taskId },
    {
      id: randomUUID(),
      role: 'assistant',
      content: 'From the lessons: 1 b (only what the task needs), 2 a (24 hours), 3 b (an encrypted work device), 4 c (forward to phish@).',
      model: 'qwen3.8-uncensored:27b',
      createdAt: Date.now() - 65500,
      agentId: taskId
    },
    { id: resultId, role: 'assistant', content: summary, model: 'qwen3.8-uncensored:27b', createdAt: Date.now() - 65000, agentId: taskId }
  ]
  main.messages = [
    { id: randomUUID(), role: 'user', content: 'Explain the difference between sensitivity and specificity, with a small worked example.', createdAt: Date.now() - 240000 },
    {
      id: randomUUID(),
      role: 'assistant',
      content: answer,
      model: 'qwen3.8-uncensored:27b',
      createdAt: Date.now() - 230000,
      stats: { outputTokens: 312, seconds: 24.1, tokensPerSecond: 14.2 }
    }
  ]
  const others = [
    chat('Draft reply to the IRB coordinator', 60 * 5),
    chat('Knee MRI ligament checklist', 60 * 26),
    chat('Compare two segmentation losses', 60 * 24 * 3),
    chat('Grocery list for the week', 60 * 24 * 12)
  ]
  for (const c of [main, agentChat, ...others]) {
    mkdirSync(join(DATA, 'chats', c.id), { recursive: true })
    writeFileSync(join(DATA, 'chats', c.id, 'chat.json'), JSON.stringify(c))
  }
  writeFileSync(join(DATA, 'settings.json'), JSON.stringify({ userName: 'Alex', defaultModel: 'qwen3.8-uncensored:27b', theme }))

  const app = await electron.launch({ args: [ROOT], env: { ...process.env, MACCHAT_USER_DATA: DATA, MACCHAT_CAPTURE: '1', MACCHAT_STILLS: '1' } })
  const win = await app.firstWindow()
  await win.setViewportSize({ width: 1440, height: 900 })
  await win.waitForSelector('.sidebar')
  await win.waitForTimeout(800)
  const shot = (name: string) => win.screenshot({ path: join(OUT, `${theme}-${name}.png`) })

  await shot('1-empty')
  await win.click(`.chat-row:has-text("Sensitivity versus specificity")`)
  await win.waitForTimeout(600)
  await shot('2-chat')
  await win.click(`.chat-row:has-text("Finish the compliance module")`)
  await win.waitForSelector('.pane')
  await win.waitForTimeout(600)
  await shot('3-agent')
  await win.click('.frame >> nth=6')
  await win.waitForTimeout(300)
  await shot('4-agent-step')
  // Browse first: open the browser from the top bar and type an address.
  await win.click('button[aria-label="New chat"]')
  await win.waitForTimeout(300)
  await win.click('.top-btn')
  await win.waitForSelector('.address input')
  await win.fill('.address input', PAGE)
  await win.keyboard.press('Enter')
  await win.waitForTimeout(1500)
  await shot('5-browser')
  await win.click('.pane-actions button[aria-label="Expand the browser"]')
  await win.waitForTimeout(800)
  await shot('5b-browser-expanded')
  await win.click('.pane-actions button[aria-label="Restore the layout"]')
  await win.click('.model-btn')
  await win.waitForTimeout(300)
  await shot('6-model-menu')
  await win.keyboard.press('Escape')
  await win.click('button[aria-label="Settings"]')
  await win.waitForTimeout(400)
  await shot('7-settings')
  await win.click('.settings-nav button:has-text("Models")')
  await win.waitForTimeout(600)
  await shot('8-models')
  await win.click('.settings-nav button:has-text("Memory")')
  await win.waitForTimeout(400)
  await shot('9-memory')
  await win.locator('.settings-body').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await win.waitForTimeout(200)
  await shot('9b-memory-bottom')
  await app.close()
  console.log('saved screenshots to', OUT)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
