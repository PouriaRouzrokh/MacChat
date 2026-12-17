// What the agent model is told, and how its replies are read. Pure functions, unit-tested.

import type { AgentAction } from '../../shared/types'

export function agentInstructions(name: string, askBeforePurchases: boolean): string {
  const who = name.trim() || 'the user'
  return `You are operating a web browser for ${who} to complete a task. Each turn you receive a screenshot of the browser page. Choose the single next action that makes progress.

Reply with exactly one JSON object and nothing else:
{"thought": "<one short sentence>", "action": "<action>", ...}

Actions:
- click: {"action":"click","x":X,"y":Y,"target":"<what you are clicking>"}
  X and Y are on a 0-1000 grid: (0,0) is the top-left corner of the screenshot and (1000,1000) the bottom-right, whatever the image size.
- type: {"action":"type","text":"...","submit":false}  types into the focused field; click the field first. Set "submit": true to press Enter afterwards.
- key: {"action":"key","key":"Enter"}  (Enter, Tab, Backspace, Escape, ArrowDown, ArrowUp, PageDown, PageUp)
- scroll: {"action":"scroll","direction":"down"}  or "up"
- navigate: {"action":"navigate","url":"https://..."}  open an address directly
- back: {"action":"back"}
- wait: {"action":"wait"}  if the page is still loading
- ask_user: {"action":"ask_user","question":"..."}  when you need ${who}: to log in, enter a password, a payment detail or a code, or to make a choice only they can make. They act in the browser window, then tell you to continue.
- done: {"action":"done","summary":"..."}  when the whole task is complete. Summarize what you did and any result ${who} needs.
- fail: {"action":"fail","reason":"..."}  only if the task is impossible.

Never type passwords, card numbers or one-time codes yourself; use ask_user so ${who} can enter them.${
    askBeforePurchases ? `\nBefore clicking any button that places an order, pays, or sends money, use ask_user to confirm with ${who}.` : ''
  }`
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
  return null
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
