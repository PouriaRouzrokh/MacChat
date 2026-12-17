// Pure helpers for the agent's embedded browser: page zoom, the screenshot region, click mapping, what the
// address bar opens, and a coarse page fingerprint for noticing that an action changed nothing. Unit-tested.

import { PAGE_WIDTH } from '../../shared/page'

interface Size {
  width: number
  height: number
}

const MIN_ZOOM = 0.75
const MAX_ZOOM = 1.25

/**
 * Page zoom for a page shown this wide. While the agent works, the page lays out exactly PAGE_WIDTH wide,
 * the desktop layout its models were tested on (a zoom floor of 75% narrowed it in a small pane, and Holo4
 * went round in circles looking for buttons that had moved below the fold). Browsing yourself, the zoom
 * stays between 75% and 125%: text stays readable in a narrow pane, and a wide pane doesn't blow pages up.
 */
export function pageZoom(width: number, forAgent = false): number {
  const z = width / PAGE_WIDTH
  return forAgent ? Math.min(5, Math.max(0.25, z)) : Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))
}

/**
 * The DevTools Page.captureScreenshot clip for the visible viewport. Its units are on-screen points, so the
 * scroll offset (CSS pixels) is multiplied by the zoom. `scale` renders it `outWidth` pixels wide (the model
 * always gets PAGE_WIDTH), straight from the page rather than resized from a picture of it.
 */
export function screenshotClip(view: Size, scroll: { x: number; y: number }, zoom: number, outWidth: number) {
  return { x: scroll.x * zoom, y: scroll.y * zoom, width: view.width, height: view.height, scale: outWidth / view.width }
}

/** A point given as fractions of the screenshot, in the page's CSS pixels, which DevTools input expects. */
export function cssPoint(fx: number, fy: number, view: Size, zoom: number): { x: number; y: number } {
  return { x: Math.round((fx * view.width) / zoom), y: Math.round((fy * view.height) / zoom) }
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const HOST = /^(localhost|\d{1,3}(\.\d{1,3}){3}|([a-z0-9-]+\.)+[a-z]{2,})(:\d+)?([/?#].*)?$/i
const LOCAL = /^(localhost|\d{1,3}(\.\d{1,3}){3})(:|\/|$)/i

/**
 * What typing `input` into the address bar opens: a web or file address as typed, a bare host with https
 * (http for local addresses), anything else as a search. Other schemes (javascript:, mailto:) give null.
 */
export function addressToUrl(input: string, searchBase = 'https://duckduckgo.com/?q='): string | null {
  const t = input.trim()
  if (!t) return null
  if (/^(https?:\/\/|file:\/\/)/i.test(t) || t === 'about:blank') return t
  if (!/\s/.test(t) && HOST.test(t)) return `${LOCAL.test(t) ? 'http' : 'https'}://${t}`
  if (SCHEME.test(t)) return null
  return searchBase + encodeURIComponent(t)
}

/**
 * A short key for a small downscaled screenshot (raw bitmap bytes, 128 px wide). Faint noise maps to the same
 * key, but typed text or a ticked box changes it, so filling in a form never looks like going round in circles.
 */
export function fingerprint(bitmap: Uint8Array): string {
  let h = 0x811c9dc5
  for (const byte of bitmap) {
    h ^= byte >> 4
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16)
}
