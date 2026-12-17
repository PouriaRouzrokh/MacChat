// The agent's step loop: screenshot → model → one action → repeat, with pause, take-over and stop.

import { isActiveStatus, type AgentStep, type Chat, type Message } from '../../shared/types'
import { ensureModel, keepAlive } from '../models'
import * as ollama from '../ollama'
import { getSettings, renderSystemPrompt } from '../settings'
import { saveFile } from '../store'
import type { AgentBrowser } from './browser'
import { agentInstructions, clickPoint, parseAction, REFUSAL_RE, toFraction } from './prompt'

export interface AgentHost {
  save(chat: Chat): Promise<void>
  emitChat(chat: Chat): void
  emitFrame(chatId: string, messageId: string, dataUrl: string, width: number, height: number): void
}

export class AgentRunner {
  private abort = new AbortController()
  private pauseRequested = false
  private waiter: ((note: string) => void) | null = null
  private frameTimer: NodeJS.Timeout | null = null

  constructor(
    private host: AgentHost,
    private chat: Chat,
    private msg: Message,
    private model: string,
    private ctx: number,
    readonly browser: AgentBrowser
  ) {}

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

  private async frame(): Promise<void> {
    if (!this.browser.alive) return
    try {
      const cap = await this.browser.capture()
      this.host.emitFrame(this.chat.id, this.msg.id, cap.jpegDataUrl(960), cap.width, cap.height)
    } catch {
      /* window closing; the next tick will notice */
    }
  }

  /** Pause after the current step and show the browser so the user can act. */
  pause(): void {
    this.pauseRequested = true
    this.browser.show()
  }

  resume(note = ''): void {
    this.pauseRequested = false
    const w = this.waiter
    this.waiter = null
    w?.(note)
  }

  stop(): void {
    this.abort.abort()
    this.resume('')
  }

  private waitForUser(status: 'paused' | 'waiting-user'): Promise<string> {
    this.run.status = status
    void this.commit()
    return new Promise((resolve) => (this.waiter = resolve))
  }

  async start(): Promise<void> {
    const s = getSettings()
    const name = s.userName.trim() || 'the user'
    const system = `${renderSystemPrompt(s)}\n\n${agentInstructions(s.userName, s.agent.askBeforePurchases)}`
    const history: string[] = []
    let unreadable = 0
    this.run.status = 'running'
    await this.commit()
    this.frameTimer = setInterval(() => void this.frame(), 1500)

    try {
      for (let n = this.run.steps.length + 1; n <= s.agent.maxSteps; n++) {
        if (this.abort.signal.aborted) break
        if (this.pauseRequested) {
          const note = await this.waitForUser('paused')
          if (this.abort.signal.aborted) break
          history.push(`${name} used the browser directly${note ? ` and said: ${note}` : ''}. Look at the new screenshot.`)
          this.run.status = 'running'
          await this.commit()
        }

        // The model may have been unloaded during a long wait for the user; reloading goes through the
        // memory guard again, so another program's model can never be stacked under it.
        this.ctx = await ensureModel(this.model, this.ctx)

        const cap = await this.browser.capture()
        const shot = await saveFile(this.chat, 'png', cap.png)
        this.host.emitFrame(this.chat.id, this.msg.id, cap.jpegDataUrl(960), cap.width, cap.height)
        const userText = `Task: ${this.run.task}\n\nPrevious steps:\n${history.slice(-14).join('\n') || '(none yet)'}\n\nCurrent address: ${this.browser.url() || 'about:blank'}\nThis is the current screenshot. What is the next action?`

        const t0 = Date.now()
        const res = await ollama.chatOnce(
          {
            model: this.model,
            think: false,
            keep_alive: keepAlive(),
            options: { num_ctx: this.ctx, temperature: 0.7, top_p: 0.8, top_k: 20, num_predict: 512 },
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: userText, images: [cap.png.toString('base64')] }
            ]
          },
          this.abort.signal
        )
        const text = res.message?.content ?? ''
        const action = parseAction(text)
        const step: AgentStep = { n, thought: action?.thought, action, desc: '', modelMs: Date.now() - t0, shot }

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
          history.push(`Step ${n}: (your reply was not a single JSON action; reply with JSON only)`)
          if (++unreadable > 3) {
            this.finish('failed', 'The model kept replying in a form Mac Chat couldn’t read.')
            break
          }
          await this.commit()
          continue
        }
        unreadable = 0

        let finished = false
        try {
          switch (action.action) {
            case 'click': {
              const p = clickPoint(action)
              if (!p) throw new Error('no usable x/y')
              const f = toFraction(p, cap.width, cap.height)
              await this.browser.click(f.x, f.y)
              step.click = f
              step.desc = `Clicked ${String(action.target ?? 'a point')}`
              break
            }
            case 'type': {
              const t = String(action.text ?? '')
              await this.browser.type(t)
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
              await this.browser.navigate(String(action.url ?? ''))
              step.desc = `Opened ${String(action.url ?? '')}`
              break
            case 'back':
              await this.browser.back()
              step.desc = 'Went back'
              break
            case 'wait':
              await new Promise((r) => setTimeout(r, 1500))
              step.desc = 'Waited for the page'
              break
            case 'ask_user': {
              const q = String(action.question ?? 'Please take a look at the browser.')
              step.desc = `Asked you: ${q}`
              this.run.steps.push(step)
              this.run.question = q
              this.browser.show()
              const note = await this.waitForUser('waiting-user')
              this.run.question = undefined
              if (this.abort.signal.aborted) {
                finished = true
                break
              }
              history.push(`Step ${n}: asked ${name}: ${q}`, `${name} replied: ${note || 'Done, continue.'}`)
              this.run.status = 'running'
              await this.commit()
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
        history.push(`Step ${n}: ${step.desc}${step.error ? ` (error: ${step.error})` : ''}`)
        await this.commit()
        await this.browser.settle()
      }
      if (this.active) {
        if (this.abort.signal.aborted) this.finish('stopped', 'Stopped.')
        else this.finish('failed', `Stopped after ${s.agent.maxSteps} steps without finishing.`)
      }
    } catch (e) {
      if (this.abort.signal.aborted) this.finish('stopped', 'Stopped.')
      else this.finish('failed', (e as Error).message)
    } finally {
      if (this.frameTimer) clearInterval(this.frameTimer)
      await this.frame()
      if (this.browser.profile === 'private') await this.browser.close()
      await this.commit()
    }
  }

  private finish(status: 'done' | 'failed' | 'stopped', summary: string): void {
    this.run.status = status
    this.run.summary = summary
    this.run.question = undefined
    this.msg.content = summary
  }
}
