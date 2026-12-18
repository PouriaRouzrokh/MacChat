// The agent's step loop: screenshot → model → one action → repeat, until the task is done, the model gives
// up, or the user stops it. There is no step limit. The user can message the agent at any time (it reads the
// messages before its next step), take over the browser (the step in flight is dropped), and answer its
// questions in the chat. The agent keeps notes of facts it will need later, so long tasks don't depend on
// its short step history. Going round in circles gets a nudge, and later a check-in with the user.

import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { isActiveStatus, isWorkingStatus, type AgentStep, type Chat, type Message } from '../../shared/types'
import { ensureModel, keepAlive } from '../models'
import * as ollama from '../ollama'
import { getSettings, renderSystemPrompt, userLabel } from '../settings'
import { saveFile } from '../store'
import type { AgentBrowser } from './browser'
import { addNote, agentInstructions, clickPoint, parseAction, readChoices, REFUSAL_RE, stepPrompt, toFraction, type HistoryLine } from './prompt'

export interface AgentHost {
  save(chat: Chat): Promise<void>
  emitChat(chat: Chat): void
}

/**
 * Going round in circles: the same screen seen this many times within the last LOOP_WINDOW steps, whatever
 * the actions in between (an identical retry, or switching an answer back and forth and resubmitting).
 * At NUDGE_AT the model is told; at CHECK_IN_AT the agent stops and asks the user.
 */
const LOOP_WINDOW = 30
const NUDGE_AT = 4
const CHECK_IN_AT = 10
/** Replies in the chat in a row without touching the page: nudge, then check in. */
const SAY_NUDGE_AT = 3
const SAY_CHECK_IN_AT = 6
/** Actions failing in a row (a click that hit nothing typeable, a tab that isn't there): then ask the user. */
const ERRORS_CHECK_IN_AT = 3
/** One note, at most a few sentences (see addNote for how many are kept). */
const MAX_NOTE_CHARS = 300

/** What a stuck agent offers when it asks for help (the user can also type anything, or take over). */
const STUCK_CHOICES = ['Try a different way', 'Stop and tell me what you found']

export class AgentRunner {
  private abort = new AbortController() // the whole task
  private stepAbort: AbortController | null = null // the model call in flight
  private pauseRequested = false
  private waiter: ((note: string) => void) | null = null
  private inbox: string[] = [] // messages from the user not yet read
  private told: string[] = [] // messages already read; they stay in every prompt
  private notes: string[] = [] // what the agent wrote down to remember; they stay in every prompt
  private history: HistoryLine[] = []
  private readonly name: string
  private endLoop: () => void = () => undefined
  /** Settles when the task's loop has ended (after stop(), once the step in flight is dropped). */
  readonly ended = new Promise<void>((resolve) => (this.endLoop = resolve))

  constructor(
    private host: AgentHost,
    private chat: Chat,
    private msg: Message,
    private model: string,
    private ctx: number,
    readonly browser: AgentBrowser
  ) {
    this.name = userLabel(getSettings())
  }

  /** The id of the task message in the chat. */
  get taskId(): string {
    return this.msg.id
  }

  get run() {
    return this.msg.agent!
  }

  get active(): boolean {
    return isActiveStatus(this.run.status)
  }

  private async commit(): Promise<void> {
    this.chat.updatedAt = Date.now()
    await this.host.save(this.chat)
    this.host.emitChat(this.chat)
  }

  /** A message in the chat from the agent. */
  private agentMessage(content: string): Message {
    return { id: randomUUID(), role: 'assistant', content, model: this.model, createdAt: Date.now(), agentId: this.msg.id }
  }

  /** Write in the chat as the agent. */
  private async post(content: string): Promise<void> {
    this.chat.messages.push(this.agentMessage(content))
    await this.commit()
  }

  /** The user handed the browser back (with an optional note): carry on from the new screenshot. */
  private handBack(note: string): Promise<void> {
    this.history.push(`${this.name} used the browser directly${note ? ` and said: "${note}"` : ''}. Look at the new screenshot.`)
    this.run.status = 'running'
    return this.commit()
  }

  /** A message from the user: the answer the agent is waiting for, or something to read before its next step. */
  tell(text: string): void {
    if (this.waiter || this.run.status === 'paused') {
      this.resume(text)
      return
    }
    this.inbox.push(text)
    this.stepAbort?.abort() // think again with the message instead of acting on a step planned without it
  }

  /** The user takes the browser: drop the step in flight and wait until they hand it back. */
  pause(): void {
    if (!isWorkingStatus(this.run.status)) return
    this.pauseRequested = true
    this.stepAbort?.abort()
    this.run.status = 'paused'
    void this.commit()
  }

  resume(note = ''): void {
    this.pauseRequested = false
    const w = this.waiter
    this.waiter = null
    if (w) {
      w(note)
      return
    }
    // Handed back before the loop got round to waiting.
    if (this.run.status === 'paused') void this.handBack(note)
  }

  stop(): void {
    this.abort.abort()
    this.stepAbort?.abort()
    this.resume('')
  }

  /** A tab opened or closed by itself; the agent hears about it in its next step. */
  noteTab(note: string): void {
    if (this.active) this.history.push(note)
  }

  private waitForUser(status: 'paused' | 'waiting-user'): Promise<string> {
    this.run.status = status
    void this.commit()
    return new Promise((resolve) => (this.waiter = resolve))
  }

  /** Ask the user in the chat, with answers to pick from if any, and wait. Null if the task was stopped meanwhile. */
  private async ask(question: string, choices: string[] = []): Promise<string | null> {
    const m = this.agentMessage(question)
    if (choices.length) m.choices = choices
    this.chat.messages.push(m)
    this.run.question = question
    this.run.questionId = m.id
    await this.commit()
    const note = await this.waitForUser('waiting-user')
    this.run.question = undefined
    this.run.questionId = undefined
    if (this.abort.signal.aborted) return null
    this.run.status = 'running'
    await this.commit()
    return note
  }

  async start(): Promise<void> {
    const s = getSettings()
    const name = this.name
    const system = `${renderSystemPrompt(s)}\n\n${agentInstructions(name, s.agent.askBeforePurchases)}`
    let unreadable = 0
    const recent: string[] = [] // fingerprints of the screens of the last LOOP_WINDOW steps
    let saidLast = false
    let saysInARow = 0
    let errorsInARow = 0
    this.run.status = 'running'
    // The page re-lays out at the agent's width; let that finish before the first screenshot.
    if (this.browser.setAgentWorking(true)) await sleep(400)
    await this.commit()

    try {
      while (!this.abort.signal.aborted) {
        if (this.pauseRequested) {
          const note = await this.waitForUser('paused')
          if (this.abort.signal.aborted) break
          await this.handBack(note)
        }

        // The model may have been unloaded during a long wait for the user; reloading goes through the
        // memory guard again, so another program's model can never be stacked under it.
        this.ctx = await ensureModel(this.model, this.ctx)

        const n = this.run.steps.length + 1
        const cap = await this.browser.screenshot()
        const messages = [...this.inbox]
        const userText = stepPrompt({
          task: this.run.task,
          history: this.history,
          earlier: this.told,
          notes: this.notes,
          messages,
          url: this.browser.url(),
          tabs: this.browser.tabList(),
          name
        })

        const t0 = Date.now()
        const stepAbort = new AbortController()
        this.stepAbort = stepAbort
        let text: string
        try {
          const res = await ollama.chatOnce(
            {
              model: this.model,
              think: false,
              keep_alive: keepAlive(),
              options: { num_ctx: this.ctx, temperature: 0.7, top_p: 0.8, top_k: 20, num_predict: 512 },
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: userText, images: [cap.base64] }
              ]
            },
            AbortSignal.any([this.abort.signal, stepAbort.signal])
          )
          text = res.message?.content ?? ''
        } catch (e) {
          // Taken over, or a new message arrived: look again rather than act on a stale plan.
          if (stepAbort.signal.aborted && !this.abort.signal.aborted) continue
          throw e
        } finally {
          this.stepAbort = null
        }
        if (this.pauseRequested || this.abort.signal.aborted) continue
        // The page changed size, zoom or tab while the model thought (the user resized the pane, or a pop-up
        // opened): a click planned on the old screenshot would miss, so look again.
        if (this.browser.layoutKey() !== cap.layout) continue

        this.inbox.splice(0, messages.length)
        this.told.push(...messages)
        const action = parseAction(text)
        const shot = await saveFile(this.chat, 'png', cap.png)
        const step: AgentStep = { n, thought: action?.thought, action, desc: '', modelMs: Date.now() - t0, shot }
        const remember = typeof action?.remember === 'string' ? action.remember.trim().slice(0, MAX_NOTE_CHARS) : ''
        if (remember) {
          step.note = remember
          this.notes = addNote(this.notes, remember)
        }

        if (!action) {
          if (REFUSAL_RE.test(text)) {
            step.desc = 'The model declined'
            this.run.steps.push(step)
            this.finish('failed', text.trim().slice(0, 400))
            break
          }
          step.desc = 'Unreadable reply'
          step.error = text.slice(0, 300)
          this.run.steps.push(step)
          this.history.push(`Step ${n}: (your reply was not a single JSON action; reply with JSON only)`)
          if (++unreadable > 3) {
            this.finish('failed', 'The model kept replying in a form Mac Chat couldn’t read.')
            break
          }
          await this.commit()
          continue
        }
        unreadable = 0

        // Count how often this exact screen came up lately (a reply in the chat leaves the screen as it was,
        // so the step after one doesn't count).
        const visits = saidLast ? 0 : recent.filter((f) => f === cap.fingerprint).length + 1
        if (!saidLast) recent.push(cap.fingerprint)
        if (recent.length > LOOP_WINDOW) recent.shift()
        saidLast = action.action === 'say'
        saysInARow = saidLast ? saysInARow + 1 : 0
        if ((visits >= CHECK_IN_AT || saysInARow >= SAY_CHECK_IN_AT) && !['ask_user', 'done', 'fail'].includes(action.action)) {
          step.desc = 'Stopped to ask you'
          this.run.steps.push(step)
          const note = await this.ask(
            saysInARow >= SAY_CHECK_IN_AT
              ? 'I keep writing to you without getting on with the task. Tell me what you’d like me to do next, or take over and show me.'
              : 'I seem to be going round in circles: I keep coming back to the same screen and nothing I try is working. Tell me what to do differently, or take over and show me.',
            STUCK_CHOICES
          )
          if (note === null) break
          this.history.push(`Step ${n}: you were stuck and asked ${name} for help.`, `${name} replied: ${note || 'Try again.'}`)
          recent.length = 0
          saysInARow = 0
          continue
        }

        let finished = false
        let hint = '' // a fact about the result the model may not see in the next screenshot
        try {
          switch (action.action) {
            case 'click': {
              const p = clickPoint(action)
              if (!p) throw new Error('no usable x/y')
              const f = toFraction(p, cap.width, cap.height)
              await this.browser.click(f.x, f.y)
              step.click = f
              const target = String(action.target ?? '').replace(/^\s*click(ed|ing)?\s+(on\s+)?/i, '').trim()
              step.desc = target ? `Clicked ${target}` : `Clicked at ${Math.round(f.x * 100)}% across, ${Math.round(f.y * 100)}% down`
              const field = await this.browser.focusedField()
              if (field !== null) hint = ` A text field now has focus${field ? ` and holds “${field}”` : ''}: type into it next (typing replaces what it holds).`
              break
            }
            case 'type': {
              const t = String(action.text ?? '')
              const p = clickPoint(action)
              if (p) {
                step.click = toFraction(p, cap.width, cap.height)
                await this.browser.click(step.click.x, step.click.y)
              }
              if ((await this.browser.focusedField()) === null) {
                throw new Error(p ? 'that spot is not a text field' : 'no text field has focus; give the field’s x and y, or click it first')
              }
              await this.browser.type(t, { append: action.append === true })
              if (action.submit === true) await this.browser.key('Enter')
              step.desc = `Typed “${t.length > 60 ? t.slice(0, 57) + '…' : t}”${action.submit === true ? ' and pressed Enter' : ''}`
              break
            }
            case 'key':
              await this.browser.key(String(action.key ?? 'Enter'))
              step.desc = `Pressed ${String(action.key ?? 'Enter')}`
              break
            case 'scroll': {
              const dir = action.direction === 'up' ? 'up' : 'down'
              await this.browser.scroll(dir)
              step.desc = `Scrolled ${dir}`
              break
            }
            case 'navigate':
              await this.browser.navigate(String(action.url ?? ''), { webOnly: true })
              step.desc = `Opened ${String(action.url ?? '')}`
              break
            case 'back':
              this.browser.back()
              step.desc = 'Went back'
              break
            case 'wait':
              await new Promise((r) => setTimeout(r, 1500))
              step.desc = 'Waited for the page'
              break
            case 'switch_tab': {
              const tab = Number(action.tab)
              if (!this.browser.activateTabAt(tab)) throw new Error(`there is no tab ${String(action.tab)}`)
              step.desc = `Switched to tab ${tab}`
              break
            }
            case 'say': {
              const t = String(action.text ?? '').trim()
              step.desc = 'Wrote to you in the chat'
              this.run.steps.push(step)
              if (t) await this.post(t)
              this.history.push(`Step ${n}: you wrote to ${name}: "${t}"`)
              if (saysInARow >= SAY_NUDGE_AT) this.history.push(`(That is ${saysInARow} messages in a row without doing anything on the page. Act on the page now, or use ask_user if you are stuck.)`)
              continue
            }
            case 'ask_user': {
              const q = String(action.question ?? 'Please take a look at the browser.')
              const choices = readChoices(action.choices)
              step.desc = `Asked you: ${q}`
              this.run.steps.push(step)
              const note = await this.ask(q, choices)
              if (note === null) {
                finished = true
                break
              }
              this.history.push(`Step ${n}: asked ${name}: ${q}${choices.length ? ` (options: ${choices.join(' / ')})` : ''}`, `${name} replied: ${note || 'Done, continue.'}`)
              errorsInARow = 0
              continue
            }
            case 'done':
              step.desc = 'Finished'
              this.run.steps.push(step)
              this.finish('done', String(action.summary ?? 'Done.'))
              finished = true
              break
            case 'fail':
              step.desc = 'Gave up'
              this.run.steps.push(step)
              this.finish('failed', String(action.reason ?? 'The model gave up.'))
              finished = true
              break
            default:
              step.desc = `Unknown action “${action.action}”`
          }
        } catch (e) {
          step.error = (e as Error).message
          step.desc = step.desc || `${action.action} failed`
        }
        if (finished) break
        this.run.steps.push(step)
        errorsInARow = step.error ? errorsInARow + 1 : 0
        // The model's own reason goes into the history too, so it remembers what each step was for
        // ("clicked the name field" rather than just a position).
        const line = `Step ${n}: ${step.desc}${step.error ? ` (error: ${step.error})` : ''}${hint}`
        this.history.push(step.thought ? { text: line, why: step.thought.length > 120 ? step.thought.slice(0, 117) + '…' : step.thought } : line)
        if (visits >= NUDGE_AT) {
          this.history.push(
            `(You have now seen exactly this screen ${visits} times in your last ${LOOP_WINDOW} steps, so what you are doing is not working. Try something different, or ask_user.)`
          )
        }
        await this.commit()
        // Something keeps going wrong that the model can't see its way past: tell the user what, and ask.
        if (errorsInARow >= ERRORS_CHECK_IN_AT) {
          const note = await this.ask(`My last ${errorsInARow} actions didn’t work (the last error: ${step.error}). Tell me what to do differently, or take over and show me.`, STUCK_CHOICES)
          if (note === null) break
          this.history.push(`(Your last ${errorsInARow} actions failed, so you asked ${name} for help.)`, `${name} replied: ${note || 'Try again.'}`)
          errorsInARow = 0
          continue
        }
        await this.browser.settle()
      }
      if (this.active) this.finish('stopped', 'Stopped.')
    } catch (e) {
      if (this.abort.signal.aborted) this.finish('stopped', 'Stopped.')
      else this.finish('failed', (e as Error).message)
    } finally {
      await this.commit()
      this.endLoop()
    }
  }

  private finish(status: 'done' | 'failed' | 'stopped', summary: string): void {
    this.browser.setAgentWorking(false)
    this.run.status = status
    this.run.summary = summary
    this.run.question = undefined
    this.msg.content = summary
    if (status !== 'stopped') {
      // The result goes at the end of the thread, where the conversation is by now.
      const result = this.agentMessage(summary)
      this.chat.messages.push(result)
      this.run.resultId = result.id
    }
  }
}
