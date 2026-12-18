import { describe, expect, it } from 'vitest'
import { addNote, agentInstructions, clickPoint, parseAction, readChoices, stepPrompt, toFraction } from '../src/main/agent/prompt'

describe('parseAction', () => {
  it('reads a plain JSON reply', () => {
    expect(parseAction('{"thought":"go","action":"click","x":10,"y":20}')).toMatchObject({ action: 'click', x: 10, y: 20 })
  })
  it('ignores think blocks and prose around the JSON', () => {
    const a = parseAction('<think>hmm {not json}</think>\nSure! {"action":"type","text":"a } b"} done')
    expect(a).toMatchObject({ action: 'type', text: 'a } b' })
  })
  it('skips JSON without an action key', () => {
    expect(parseAction('{"x":1} then {"action":"done","summary":"ok"}')).toMatchObject({ action: 'done' })
  })
  it('reads a reply with a quote mark left unescaped inside the thought', () => {
    // Holo4 on the long task, 2026-12-17.
    const raw = '{"thought":"I can see the Hass avocado page with quantity 3 and "In your cart: 0", so I need to click Add to cart.", "action":"click","x":174,"y":404}'
    expect(parseAction(raw)).toEqual({
      action: 'click',
      x: 174,
      y: 404,
      thought: 'I can see the Hass avocado page with quantity 3 and "In your cart: 0", so I need to click Add to cart.'
    })
  })
  it('returns null when there is no action', () => {
    expect(parseAction('I will click the button now.')).toBeNull()
  })
})

describe('clickPoint', () => {
  // Shapes the official Qwen3.8-27B actually produced in the 2026-12-16 baseline run.
  it('accepts x/y numbers and numeric strings', () => {
    expect(clickPoint({ action: 'click', x: 189, y: 755 })).toEqual([189, 755])
    expect(clickPoint({ action: 'click', x: '767', y: '755' })).toEqual([767, 755])
  })
  it('accepts x as an [x, y] pair', () => {
    expect(clickPoint({ action: 'click', x: [750, 755] })).toEqual([750, 755])
  })
  it('uses the centre of a box', () => {
    expect(clickPoint({ action: 'click', x: [683, 729, 819, 785], y: 755 })).toEqual([751, 757])
  })
  it('accepts a coordinate list', () => {
    expect(clickPoint({ action: 'click', coordinate: [100, 200] })).toEqual([100, 200])
  })
  it('returns null without coordinates', () => {
    expect(clickPoint({ action: 'click' })).toBeNull()
  })
})

describe('toFraction', () => {
  it('maps the 0-1000 grid to fractions', () => {
    expect(toFraction([500, 250], 1280, 800)).toEqual({ x: 0.5, y: 0.25 })
  })
  it('treats values above 1000 as pixels', () => {
    expect(toFraction([1090, 78], 1280, 800)).toEqual({ x: 1090 / 1280, y: 78 / 800 })
  })
})

describe('stepPrompt', () => {
  const base = { task: 'Buy milk', history: ['Step 1: Clicked Search'], earlier: [], notes: [], messages: [], url: 'https://shop.example', tabs: [], name: 'Alex' }
  it('carries the task, the history and the address', () => {
    const p = stepPrompt(base)
    expect(p).toContain('Task: Buy milk')
    expect(p).toContain('Step 1: Clicked Search')
    expect(p).toContain('Current address: https://shop.example')
    expect(p).not.toContain('Open tabs')
  })
  it('keeps what the user said earlier, however long ago', () => {
    const history = Array.from({ length: 60 }, (_, i) => `Step ${i + 1}: Scrolled down`)
    const p = stepPrompt({ ...base, history, earlier: ['Use my work card'] })
    expect(p).toContain('What Alex has told you since (still applies):\n- "Use my work card"')
    expect(p).toContain('(30 earlier lines not shown')
    expect(p).not.toContain('Step 30: Scrolled down')
    expect(p).toContain('Step 31: Scrolled down')
  })
  it('keeps reasons only for the newest steps', () => {
    const history = Array.from({ length: 20 }, (_, i) => ({ text: `Step ${i + 1}: Clicked`, why: `reason ${i + 1}` }))
    const p = stepPrompt({ ...base, history })
    expect(p).toContain('Step 1: Clicked\n')
    expect(p).not.toContain('reason 12)')
    expect(p).toContain('Step 13: Clicked (your reason: reason 13)')
    expect(p).toContain('Step 20: Clicked (your reason: reason 20)')
  })
  it('carries the agent’s notes', () => {
    const p = stepPrompt({ ...base, notes: ['Oat milk is cheapest at Harbor brand, $3.49'] })
    expect(p).toContain('Your notes:\n- Oat milk is cheapest at Harbor brand, $3.49')
  })
  it('puts new messages from the user before the question', () => {
    const p = stepPrompt({ ...base, messages: ['Get oat milk instead'] })
    expect(p).toMatch(/New message from Alex[\s\S]*Get oat milk instead[\s\S]*next action/)
  })
  it('lists the tabs when there is more than one', () => {
    const p = stepPrompt({
      ...base,
      tabs: [
        { title: 'Shop', url: 'https://shop.example', active: false },
        { title: 'Sign in', url: 'https://id.example', active: true }
      ]
    })
    expect(p).toContain('1. Shop (https://shop.example)')
    expect(p).toContain('2. Sign in (https://id.example), the one you are looking at')
  })
})

describe('addNote', () => {
  it('replaces a progress note with the same label', () => {
    let notes = addNote([], 'Cheapest oat milk: Harbor Market, $3.79')
    notes = addNote(notes, 'Done: bananas. Left: oat milk, eggs')
    notes = addNote(notes, 'Done: bananas, oat milk. Left: eggs')
    expect(notes).toEqual(['Cheapest oat milk: Harbor Market, $3.79', 'Done: bananas, oat milk. Left: eggs'])
  })
  it('drops the oldest notes past the size limit', () => {
    let notes: string[] = []
    for (let i = 0; i < 20; i++) notes = addNote(notes, `fact ${i} `.padEnd(200, '.'))
    expect(notes.join('').length).toBeLessThanOrEqual(1500)
    expect(notes[notes.length - 1]).toMatch(/^fact 19/)
  })
})

describe('agentInstructions', () => {
  it('describes replying in the chat and switching tabs', () => {
    const t = agentInstructions('Alex', true)
    expect(t).toContain('"action":"say"')
    expect(t).toContain('"action":"switch_tab"')
    expect(t).toContain('{"action":"type","x":X,"y":Y,"text":"...","submit":false}')
    expect(t).toContain('"remember"')
    expect(t).toContain('confirm with Alex')
  })

  it('offers choices with a question and asks when something stops the agent', () => {
    const t = agentInstructions('Alex', false)
    expect(t).toContain('{"action":"ask_user","question":"...","choices":["...","..."]}')
    expect(t).toContain('when an error or obstacle stops you')
    expect(t).not.toContain('confirm with Alex')
  })
})

describe('readChoices', () => {
  it('reads a question with choices from a reply', () => {
    const a = parseAction('{"thought":"two sizes","action":"ask_user","question":"Which size?","choices":["Small","Large"]}')
    expect(readChoices(a?.choices)).toEqual(['Small', 'Large'])
  })
  it('trims, drops empty and repeated answers, and keeps at most four', () => {
    expect(readChoices([' A ', '', 'A', 'B', 7, 'C', 'D', 'E'])).toEqual(['A', 'B', 'C', 'D'])
  })
  it('shortens long answers', () => {
    expect(readChoices(['x'.repeat(200)])[0]).toHaveLength(80)
  })
  it('gives none for anything but a list', () => {
    expect(readChoices('Small or Large')).toEqual([])
    expect(readChoices(undefined)).toEqual([])
  })
})
