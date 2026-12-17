import { describe, expect, it } from 'vitest'
import { clickPoint, parseAction, toFraction } from '../src/main/agent/prompt'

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
