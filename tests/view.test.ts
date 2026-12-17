import { describe, expect, it } from 'vitest'
import { fitPage } from '../src/shared/page'
import { addressToUrl, cssPoint, fingerprint, pageZoom, screenshotClip } from '../src/main/agent/view'

describe('fitPage', () => {
  it('fills an area that already has a desktop screen shape', () => {
    expect(fitPage({ width: 1280, height: 800 })).toEqual({ x: 0, y: 0, width: 1280, height: 800 })
    expect(fitPage({ width: 1280, height: 760 })).toEqual({ x: 0, y: 0, width: 1280, height: 760 })
  })
  it('stops a tall area at 16:10, leaving room below', () => {
    expect(fitPage({ width: 640, height: 980 })).toEqual({ x: 0, y: 0, width: 640, height: 400 })
  })
  it('stops a wide area at 16:9 and centres the page', () => {
    expect(fitPage({ width: 4000, height: 1080 })).toEqual({ x: 1040, y: 0, width: 1920, height: 1080 })
  })
})

describe('pageZoom', () => {
  it('scales a 1280-px layout to the width it is shown at', () => {
    expect(pageZoom(1120)).toBe(0.875)
    expect(pageZoom(1280)).toBe(1)
  })
  it('keeps text readable in a narrow pane and normal-sized in a wide one', () => {
    expect(pageZoom(640)).toBe(0.75)
    expect(pageZoom(2400)).toBe(1.25)
  })
  it('gives the agent the 1280-px layout at any width', () => {
    expect(pageZoom(640, true)).toBe(0.5)
    expect(pageZoom(1920, true)).toBe(1.5)
    expect(pageZoom(100, true)).toBe(0.25)
  })
})

describe('screenshotClip', () => {
  it('covers the visible viewport in on-screen points, rendered at the requested width', () => {
    expect(screenshotClip({ width: 700, height: 500 }, { x: 0, y: 1500 }, 0.5, 1280)).toEqual({
      x: 0,
      y: 750,
      width: 700,
      height: 500,
      scale: 1280 / 700
    })
  })
})

describe('cssPoint', () => {
  it('maps a fraction of the screenshot to page CSS pixels under zoom', () => {
    expect(cssPoint(0.5, 0.68, { width: 700, height: 500 }, 0.5)).toEqual({ x: 700, y: 680 })
    expect(cssPoint(0.25, 0.5, { width: 1280, height: 800 }, 1)).toEqual({ x: 320, y: 400 })
  })
})

describe('addressToUrl', () => {
  it('keeps full web and file addresses', () => {
    expect(addressToUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
    expect(addressToUrl('file:///tmp/page.html')).toBe('file:///tmp/page.html')
  })
  it('adds https to a bare domain and http to local addresses', () => {
    expect(addressToUrl('instacart.com')).toBe('https://instacart.com')
    expect(addressToUrl('www.example.org/path')).toBe('https://www.example.org/path')
    expect(addressToUrl('localhost:5173')).toBe('http://localhost:5173')
    expect(addressToUrl('192.168.1.10:8080')).toBe('http://192.168.1.10:8080')
  })
  it('searches for anything else', () => {
    expect(addressToUrl('best ramen near me')).toBe('https://duckduckgo.com/?q=best%20ramen%20near%20me')
    expect(addressToUrl('ramen')).toBe('https://duckduckgo.com/?q=ramen')
  })
  it('refuses other schemes and empty input', () => {
    expect(addressToUrl('javascript:alert(1)')).toBeNull()
    expect(addressToUrl('mailto:a@b.c')).toBeNull()
    expect(addressToUrl('   ')).toBeNull()
  })
})

describe('fingerprint', () => {
  it('ignores tiny pixel changes but not real ones', () => {
    const a = new Uint8Array(64).fill(100)
    const b = a.slice()
    b[5] = 104 // a blinking caret, after downscaling
    const c = a.slice().fill(200, 0, 32) // half the page changed
    expect(fingerprint(a)).toBe(fingerprint(b))
    expect(fingerprint(a)).not.toBe(fingerprint(c))
  })
})
