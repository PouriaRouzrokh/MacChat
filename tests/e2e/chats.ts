// Chats and the agent's side of the conversation, end to end, with no real model: a stand-in Ollama on this
// Mac answers with scripted agent replies. Checks that
//   - blank chats don't pile up (New chat reuses the blank one; blank chats are gone after a relaunch),
//   - the agent can ask a question with choices, and clicking one answers it,
//   - after a few failed actions in a row, the agent stops and asks for help,
//   - only one task runs at a time: New chat or chatting elsewhere first offers to stop the task.
// Loads no model and runs hidden. Run: npm run chats

import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '../..')
const DATA = join(ROOT, 'tests/screens/chats-userdata')
const PAGE = pathToFileURL(join(ROOT, 'tests/fixtures/mock_training/index.html')).toString()
const MODEL = 'stand-in:vision'

let failures = 0
function check(what: string, ok: boolean, detail: unknown = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  ${JSON.stringify(detail)}`}`)
  if (!ok) failures++
}

// ---------- the stand-in Ollama ----------

/** The agent's scripted replies, chosen from what its prompt says has happened so far. */
function agentReply(prompt: string): object {
  // Typing with no text field focused fails every time: the agent should stop and ask.
  if (prompt.startsWith('Task: Type your name.')) return { thought: 'Type it', action: 'type', text: 'Alex' }
  if (prompt.includes('replied: Large') && prompt.includes('you wrote to')) return { thought: 'Answered', action: 'done', summary: 'Picked the large size.' }
  if (prompt.includes('replied: Large')) return { thought: 'Confirm', action: 'say', text: 'Large it is.' }
  return { thought: 'The task leaves the size open', action: 'ask_user', question: 'Which size should I pick?', choices: ['Small', 'Large'] }
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let s = ''
  for await (const c of req) s += c
  return s ? (JSON.parse(s) as Record<string, unknown>) : {}
}

function standIn(): Promise<Server> {
  let loaded = false
  const server = createServer(async (req, res) => {
    const b = await body(req)
    const send = (o: unknown) => res.end(JSON.stringify(o))
    switch (req.url) {
      case '/api/version':
        return send({ version: '0.0.0' })
      case '/api/tags':
        return send({ models: [{ name: MODEL, size: 1e9, digest: 'stand-in', details: { parameter_size: '1B' } }] })
      case '/api/show':
        return send({ capabilities: ['completion', 'vision'] })
      case '/api/ps':
        return send({ models: loaded ? [{ name: MODEL, size: 1e9, context_length: 8192 }] : [] })
      case '/api/generate':
        loaded = b.keep_alive !== 0
        return send({ done: true })
      case '/api/chat': {
        if (b.stream) {
          res.write(JSON.stringify({ message: { role: 'assistant', content: 'Hello from the stand-in.' }, done: false }) + '\n')
          return res.end(JSON.stringify({ done: true, eval_count: 5, eval_duration: 1e8 }) + '\n')
        }
        const messages = b.messages as { content: string }[]
        return send({ message: { role: 'assistant', content: JSON.stringify(agentReply(messages[messages.length - 1].content)) }, done: true })
      }
      default:
        res.statusCode = 404
        return res.end('not here')
    }
  })
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)))
}

// ---------- helpers ----------

interface Summary { id: string; title: string }
interface Chat { id: string; title: string; messages: { role: string; content: string; agent?: { status: string } }[] }
type Mac = { chats: { list(): Promise<Summary[]>; get(id: string): Promise<Chat> } }

const list = (win: Page): Promise<Summary[]> => win.evaluate(() => (window as unknown as { mac: Mac }).mac.chats.list())
const getChat = (win: Page, id: string): Promise<Chat> => win.evaluate((id) => (window as unknown as { mac: Mac }).mac.chats.get(id), id)
const blanks = async (win: Page) => (await list(win)).filter((c) => c.title === 'New chat')

/** Answer the "Stop the task?" sheet with this button (0 stops the task, 1 keeps it) and count how often it showed. */
const answerSheet = (app: ElectronApplication, response: number) =>
  app.evaluate(({ dialog }, response) => {
    const g = globalThis as unknown as { sheets: number }
    g.sheets = 0
    dialog.showMessageBox = (async () => {
      g.sheets++
      return { response, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  }, response)
const sheets = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { sheets: number }).sheets)

async function launch(url: string): Promise<{ app: ElectronApplication; win: Page }> {
  const app = await electron.launch({ args: [ROOT], env: { ...process.env, MACCHAT_USER_DATA: DATA, MACCHAT_CAPTURE: '1', MACCHAT_OLLAMA_URL: url } })
  const win = await app.firstWindow()
  await win.setViewportSize({ width: 1288, height: 665 })
  await win.waitForSelector('.sidebar')
  await win.waitForTimeout(600)
  return { app, win }
}

function seed(): void {
  rmSync(DATA, { recursive: true, force: true })
  const t = Date.now()
  const chats = [
    { id: randomUUID(), title: 'New chat', createdAt: t - 9e5, updatedAt: t - 9e5, model: MODEL, messages: [] },
    { id: randomUUID(), title: 'Ideas', createdAt: t - 8e5, updatedAt: t - 8e5, model: MODEL, messages: [] },
    {
      id: randomUUID(),
      title: 'Sizes',
      createdAt: t - 7e5,
      updatedAt: t - 7e5,
      model: MODEL,
      messages: [
        { id: randomUUID(), role: 'user', content: 'Hi', createdAt: t - 7e5 },
        { id: randomUUID(), role: 'assistant', content: 'Hello.', model: MODEL, createdAt: t - 7e5 }
      ]
    }
  ]
  for (const c of chats) {
    mkdirSync(join(DATA, 'chats', c.id), { recursive: true })
    writeFileSync(join(DATA, 'chats', c.id, 'chat.json'), JSON.stringify(c))
  }
  writeFileSync(join(DATA, 'settings.json'), JSON.stringify({ userName: 'Alex', defaultModel: MODEL, theme: 'dark' }))
}

async function startTask(win: Page, task: string): Promise<void> {
  await win.fill('.prompt', task)
  await win.keyboard.press('Enter')
  await win.waitForSelector('.choices button', { timeout: 20000 })
}

// ---------- the run ----------

async function main(): Promise<void> {
  seed()
  const server = await standIn()
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  let { app, win } = await launch(url)
  try {
    const titles = (await list(win)).map((c) => c.title).sort()
    check('Launch: the blank chat from last time is gone, the others stay', titles.join() === 'Ideas,Sizes', titles)

    await win.click('button[aria-label="New chat"]')
    await win.waitForTimeout(300)
    const first = await blanks(win)
    await win.click('button[aria-label="New chat"]')
    await win.waitForTimeout(300)
    const again = await blanks(win)
    check('New chat twice: one blank chat, reused', first.length === 1 && again.length === 1 && first[0].id === again[0].id, { first, again })

    await win.click('.top-btn')
    await win.waitForSelector('.address input')
    await win.click('button[aria-label="New chat"]')
    await win.waitForTimeout(300)
    check('A blank chat with its browser open is kept; New chat makes another', (await blanks(win)).length === 2)

    // A task that asks a question with choices.
    await win.click('.chat-row:has-text("Sizes")')
    await win.click('.top-btn')
    await win.waitForSelector('.address input')
    await win.fill('.address input', PAGE)
    await win.keyboard.press('Enter')
    await win.waitForTimeout(1200)
    if (!(await win.locator('button.tool[aria-pressed="true"]:has-text("Browser")').count())) await win.click('button.tool:has-text("Browser")')
    await startTask(win, 'Pick a size for me.')
    const sizes = (await list(win)).find((c) => c.title === 'Sizes')!
    const choices = await win.locator('.choices button').allTextContents()
    check('The agent asks with choices, shown as buttons', choices.join() === 'Small,Large', choices)
    check('The task waits for you', (await win.locator('.agent-strip[data-status="waiting-user"]').count()) === 1)

    // One task at a time: keep the task when asked.
    await answerSheet(app, 1)
    const before = (await list(win)).length
    await win.click('button[aria-label="New chat"]')
    await win.waitForTimeout(500)
    check('New chat during a task asks first; Keep Working changes nothing', (await sheets(app)) === 1 && (await list(win)).length === before && (await win.locator('.choices button').count()) === 2)

    await win.click('.chat-row:has-text("Ideas")')
    await win.fill('.prompt', 'Hello there')
    await win.keyboard.press('Enter')
    await win.waitForSelector('.composer-error')
    const err = await win.locator('.composer-error').textContent()
    check('Chatting in another chat during a task asks first, then says why it can’t', (await sheets(app)) === 2 && /task is running in “Sizes”/.test(err ?? ''), err)
    check('Your text stays in the composer', (await win.inputValue('.prompt')) === 'Hello there')
    await win.fill('.prompt', '')

    // Answer with a choice: the agent reads it, replies in the chat and finishes.
    await win.click('.chat-row:has-text("Sizes")')
    await win.click('.choices button:has-text("Large")')
    await win.waitForSelector('.agent-strip', { state: 'detached', timeout: 20000 })
    const thread = (await getChat(win, sizes.id)).messages
    const said = thread.map((m) => `${m.role}: ${m.content}`)
    check('Clicking a choice answers the agent', said.includes('user: Large'), said)
    check('The agent writes back in the chat', said.includes('assistant: Large it is.'), said)
    check('The task finishes with its summary', said[said.length - 1] === 'assistant: Picked the large size.', said)
    check('The buttons go once answered', (await win.locator('.choices button').count()) === 0)

    // Actions that keep failing: the agent stops and asks, with choices.
    await startTask(win, 'Type your name.')
    const stuck = (await getChat(win, sizes.id)).messages.at(-1)?.content ?? ''
    check('After three failed actions the agent asks for help', /last 3 actions didn’t work/.test(stuck), stuck)
    check('…offering a different way or stopping', (await win.locator('.choices button').allTextContents()).join() === 'Try a different way,Stop and tell me what you found')

    // Stop Task and Start New Chat.
    await answerSheet(app, 0)
    await win.click('button[aria-label="New chat"]')
    await win.waitForTimeout(1500)
    const runs = (await getChat(win, sizes.id)).messages.filter((m) => m.agent)
    check('Stop Task and Start New Chat stops the task', (await sheets(app)) === 1 && runs[runs.length - 1].agent?.status === 'stopped', runs.map((r) => r.agent?.status))
    check('…and opens a new chat', (await win.locator('.chat-row[aria-current="true"]').textContent())?.includes('New chat') ?? false)

    // Relaunch: blank chats are gone.
    await app.close()
    ;({ app, win } = await launch(url))
    const after = (await list(win)).map((c) => c.title).sort()
    check('Relaunch: no blank chats, the rest stay', after.join() === 'Ideas,Sizes', after)
  } finally {
    await app.close().catch(() => undefined)
    server.close()
    rmSync(DATA, { recursive: true, force: true })
  }
  console.log(failures ? `${failures} check(s) failed` : 'all chat checks passed')
  process.exit(failures ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
