// What the agent model is told, and how its replies are read. Pure functions, unit-tested.

import type { AgentAction } from '../../shared/types'

/** `who` is how to refer to the user (see userLabel). */
export function agentInstructions(who: string, askBeforePurchases: boolean): string {
  return `You are operating a web browser for ${who} to complete a task. Each turn you receive a screenshot of the browser page. Choose the single next action that makes progress.

Reply with exactly one JSON object and nothing else:
{"thought": "<one short sentence>", "action": "<action>", ...}

Actions:
- click: {"action":"click","x":X,"y":Y,"target":"<what you are clicking>"}
  X and Y are on a 0-1000 grid: (0,0) is the top-left corner of the screenshot and (1000,1000) the bottom-right, whatever the image size.
- type: {"action":"type","x":X,"y":Y,"text":"...","submit":false}  clicks the field at X,Y, then types into it, replacing whatever the field held (add "append": true to keep it). Leave out x and y to type into the field that already has focus (a focused field shows a highlighted border; then type, don't click it again). Set "submit": true to press Enter afterwards.
- key: {"action":"key","key":"Enter"}  (Enter, Tab, Backspace, Escape, ArrowDown, ArrowUp, PageDown, PageUp, Cmd+A to select all)
- scroll: {"action":"scroll","direction":"down"}  or "up"
- navigate: {"action":"navigate","url":"https://..."}  open an address directly
- back: {"action":"back"}
- wait: {"action":"wait"}  if the page is still loading
- switch_tab: {"action":"switch_tab","tab":N}  when several tabs are open, look at tab N from the tab list. A new tab or pop-up becomes the current one by itself.
- say: {"action":"say","text":"..."}  write to ${who} in the chat without touching the page: answer their message, or tell them something they should know (for example, that something went wrong and what you will try instead). Then carry on.
- ask_user: {"action":"ask_user","question":"...","choices":["...","..."]}  stop and ask ${who}, then wait for the answer. Use it when you need them to log in or enter a password, a payment detail or a code (they do that in the browser, then tell you to continue); when an error or obstacle stops you and you see no other way; and when the task leaves a choice open that only they can make (which item, which date, which account), instead of guessing. "choices" is optional: 2 to 4 short answers they can pick with one click (they can also write their own).
- done: {"action":"done","summary":"..."}  when the whole task is complete. Before you use it, check the result on the page against the task (for a shopping list, open the cart and compare it with the list) and fix anything missing or doubled. Summarize what you did and any result ${who} needs; say plainly if any part didn't work.
- fail: {"action":"fail","reason":"..."}  only if the task is impossible.

Any action can also carry "remember": "<a fact>" to write it in your notes, for example {"thought":"...","action":"click","x":500,"y":300,"remember":"Lesson 2: report a lost laptop within 24 hours"}. You only see your recent steps, but your notes stay with you for the whole task. Remember anything you will need later: an answer, a code, a price. In a task with several parts (a shopping list, a form with many sections), remember your progress each time you finish a part, for example "remember":"Done: bananas, oat milk. Left: eggs, bread, avocados". Check your notes before you start a part, so you never do one twice.

${who} can message you while you work. Their messages come first in your next turn: follow them, even when they change the task.
Never type passwords, card numbers or one-time codes yourself; use ask_user so ${who} can enter them.${
    askBeforePurchases ? `\nBefore clicking any button that places an order, pays, or sends money, use ask_user to confirm with ${who}.` : ''
  }`
}

/** How many history lines each step shows (a step is a line, plus one for each reply from the user), and how
 * many of the newest keep the model's reason; older ones keep only what was done, to keep prompts short. */
const HISTORY_SHOWN = 30
const REASONS_SHOWN = 8
/** The notes the agent carries, in characters (they go into every prompt, and long prompts are slow). */
const NOTES_CHARS = 1500

const noteLabel = (note: string) => /^([\w ]{1,24}):/.exec(note)?.[1].trim().toLowerCase()

/**
 * Add a note. A labelled note ("Done: bananas, oat milk") replaces earlier ones with the same label, so a
 * running progress note doesn't pile up; past NOTES_CHARS in all, the oldest notes go.
 */
export function addNote(notes: string[], note: string): string[] {
  const label = noteLabel(note)
  const kept = label ? notes.filter((n) => noteLabel(n) !== label) : [...notes]
  kept.push(note)
  let total = kept.reduce((sum, n) => sum + n.length, 0)
  while (kept.length > 1 && total > NOTES_CHARS) total -= kept.shift()!.length
  return kept
}

/** One line of the step history, optionally with the model's reason for it. */
export type HistoryLine = string | { text: string; why: string }

interface StepContext {
  task: string
  history: HistoryLine[]
  earlier: string[] // what the user told the agent earlier in the task; always shown, never trimmed
  notes: string[] // what the agent wrote down to remember
  messages: string[] // from the user since the last step
  url: string
  tabs: { title: string; url: string; active: boolean }[]
  name: string // how to refer to the user
}

/** The text that goes with each screenshot. */
export function stepPrompt(c: StepContext): string {
  const who = c.name
  const parts = [`Task: ${c.task}`]
  if (c.earlier.length) parts.push(`What ${who} has told you since (still applies):\n${c.earlier.map((m) => `- "${m}"`).join('\n')}`)
  if (c.notes.length) parts.push(`Your notes:\n${c.notes.map((m) => `- ${m}`).join('\n')}`)
  const older = c.history.length - HISTORY_SHOWN
  const shown = c.history.slice(-HISTORY_SHOWN)
  const lines = shown.map((h, i) => (typeof h === 'string' ? h : i >= shown.length - REASONS_SHOWN ? `${h.text} (your reason: ${h.why})` : h.text))
  parts.push(`Previous steps:\n${older > 0 ? `(${older} earlier lines not shown; your notes have what you remembered)\n` : ''}${lines.join('\n') || '(none yet)'}`)
  if (c.messages.length) {
    parts.push(`New message${c.messages.length > 1 ? 's' : ''} from ${who} (follow ${c.messages.length > 1 ? 'them' : 'it'}):\n${c.messages.map((m) => `"${m}"`).join('\n')}`)
  }
  if (c.tabs.length > 1) {
    parts.push(`Open tabs:\n${c.tabs.map((t, i) => `${i + 1}. ${t.title || 'Untitled'} (${t.url})${t.active ? ', the one you are looking at' : ''}`).join('\n')}`)
  }
  parts.push(`Current address: ${c.url || 'about:blank'}\nThis is the current screenshot. What is the next action?`)
  return parts.join('\n\n')
}

/** Answers the agent may offer with a question: how many, and how long each. */
const MAX_CHOICES = 4
const MAX_CHOICE_CHARS = 80

/** The answers a model offered with ask_user, cleaned up: a few short, distinct strings. */
export function readChoices(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const c of raw) {
    const t = typeof c === 'string' ? c.trim().slice(0, MAX_CHOICE_CHARS) : ''
    if (t && !out.includes(t)) out.push(t)
  }
  return out.slice(0, MAX_CHOICES)
}

/** Pull the first JSON object with an "action" key out of a model reply. */
export function parseAction(raw: string): AgentAction | null {
  const text = raw.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  let start = text.indexOf('{')
  while (start !== -1) {
    let depth = 0
    let inString = false
    for (let i = start; i < text.length; i++) {
      const ch = text[i]
      if (inString) {
        if (ch === '\\') i++
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') inString = true
      else if (ch === '{') depth++
      else if (ch === '}' && --depth === 0) {
        try {
          const obj = JSON.parse(text.slice(start, i + 1))
          if (obj && typeof obj === 'object' && typeof obj.action === 'string') return obj as AgentAction
        } catch {
          /* not valid JSON; keep looking */
        }
        break
      }
    }
    start = text.indexOf('{', start + 1)
  }
  return looseAction(text)
}

const STRING_KEYS = ['thought', 'target', 'text', 'url', 'key', 'direction', 'question', 'summary', 'reason', 'remember']

/**
 * Last resort for a reply that is almost JSON, most often a quote mark left unescaped inside the thought
 * ("...shows "In your cart: 0", so..."): read the action and its fields one at a time.
 */
function looseAction(text: string): AgentAction | null {
  const name = /"action"\s*:\s*"([a-z_]+)"/i.exec(text)?.[1]
  if (!name) return null
  const a: AgentAction = { action: name }
  for (const k of ['x', 'y', 'tab']) {
    const m = new RegExp(`"${k}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(text)
    if (m) a[k] = Number(m[1])
  }
  for (const k of ['submit', 'append']) {
    const m = new RegExp(`"${k}"\\s*:\\s*(true|false)`).exec(text)
    if (m) a[k] = m[1] === 'true'
  }
  for (const k of STRING_KEYS) {
    // A string runs to the last quote before the next key or the closing brace, so stray quotes inside it don't end it.
    const m = new RegExp(`"${k}"\\s*:\\s*"([\\s\\S]*?)"(?=\\s*,\\s*"[a-z_]+"\\s*:|\\s*\\})`, 'i').exec(text)
    if (m) a[k] = m[1].replace(/\\"/g, '"')
  }
  return a
}

const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN)

/**
 * The click point in the shapes models actually emit: x/y numbers or strings, x=[x, y],
 * x=[x1, y1, x2, y2] (a box: use its centre), or a coordinate/point list.
 */
export function clickPoint(a: AgentAction): [number, number] | null {
  let x: unknown = a.x
  const y: unknown = a.y
  for (const k of ['coordinate', 'point', 'coords']) {
    if (x === undefined && Array.isArray(a[k])) x = a[k]
  }
  if (Array.isArray(x)) {
    const v = x.map(num)
    if (v.length === 4) return [(v[0] + v[2]) / 2, (v[1] + v[3]) / 2]
    if (v.length >= 2 && (y === undefined || Array.isArray(y))) return [v[0], v[1]]
    x = v[0]
  }
  const yy = Array.isArray(y) ? num(y[0]) : num(y)
  const xx = num(x)
  return Number.isFinite(xx) && Number.isFinite(yy) ? [xx, yy] : null
}

/** Convert a point to fractions of the screenshot. Values above 1000 are taken as pixels. */
export function toFraction(p: [number, number], width: number, height: number): { x: number; y: number } {
  const [x, y] = p
  const px = x > 1000 || y > 1000
  const fx = px ? x / width : x / 1000
  const fy = px ? y / height : y / 1000
  const clamp = (v: number) => Math.min(0.999, Math.max(0, v))
  return { x: clamp(fx), y: clamp(fy) }
}

export const REFUSAL_RE =
  /\b(I can(?:'|no)t (?:help|assist|do)|I won't|I will not|I'm (?:not able|unable) to|unable to (?:help|assist)|I must decline)/i
