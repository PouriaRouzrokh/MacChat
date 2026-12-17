// The shape of the page while the agent works on it: between 16:9 and 16:10, the desktop screen shapes vision
// models are trained on. Live runs on 2026-12-16 showed why: on a square or tall screenshot Holo4's clicks
// landed a few percent too high, and it kept missing buttons. Spare room goes to the steps under the page.
// (Browsing yourself, the page simply fills the pane; the zoom is pageZoom's, in main/agent/view.ts.)

import type { Bounds } from './types'

export const PAGE_WIDTH = 1280
const MIN_HEIGHT = 720 // 16:9
const MAX_HEIGHT = 800 // 16:10

/** Where the page sits in an area of the pane (CSS pixels): as large as fits, top-aligned, centred across. */
export function fitPage(area: { width: number; height: number }): Bounds {
  if (area.width <= 0 || area.height <= 0) return { x: 0, y: 0, width: 0, height: 0 }
  let zoom = area.width / PAGE_WIDTH
  let cssHeight = Math.min(area.height / zoom, MAX_HEIGHT)
  if (cssHeight < MIN_HEIGHT) {
    cssHeight = MIN_HEIGHT
    zoom = area.height / MIN_HEIGHT
  }
  const width = Math.round(PAGE_WIDTH * zoom)
  const height = Math.round(cssHeight * zoom)
  return { x: Math.round((area.width - width) / 2), y: 0, width, height }
}
