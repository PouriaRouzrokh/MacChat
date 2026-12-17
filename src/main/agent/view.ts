// Pure helpers for the agent's embedded browser: page zoom, the screenshot region, click mapping, what the
// address bar opens, and a coarse page fingerprint for noticing that an action changed nothing. Unit-tested.

import { PAGE_WIDTH } from '../../shared/page'

interface Size {
  width: number
  height: number
}

/** Page zoom for a page shown this wide: the page always lays out PAGE_WIDTH CSS pixels wide (see fitPage). */
export function pageZoom(width: number): number {
  return Math.min(5, Math.max(0.25, width / PAGE_WIDTH))
}

/**
 * The DevTools Page.captureScreenshot clip for the visible viewport. Its units are on-screen points, so the
 * scroll offset (CSS pixels) is multiplied by the zoom. `scale` renders it `outWidth` pixels wide: sharp,
 * not upscaled. The model gets it PAGE_WIDTH wide, one image pixel per CSS pixel.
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
