// The agent's browser: real Chromium tabs that live inside the Mac Chat window, with their own cookies
// (never your Chrome's). The tab on screen is a WebContentsView placed over the browser pane; when the pane is
// hidden, tabs wait in a hidden holder window at the same size, so pages never reflow behind your back.
// The agent sees pages through DevTools screenshots and acts through DevTools input, so it never moves your
// mouse. Your own clicks and keys in the page are told apart from the agent's, which lets the app pause the
// agent the moment you take over. Pop-ups and new-tab links open as tabs here, and the agent follows them.
// The shared profile keeps logins; a private profile forgets everything when its browser closes.

import { BrowserWindow, nativeImage, session, webContents, WebContentsView, type Rectangle, type WebContents } from 'electron'
import { PAGE_WIDTH } from '../../shared/page'
import { CLOSED_BROWSER, type BrowserState } from '../../shared/types'
import { addressToUrl, cssPoint, fingerprint, pageZoom, screenshotClip } from './view'

const UA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`
const SHARED_PARTITION = 'persist:macchat-agent'
const DEFAULT_SIZE = { width: 1280, height: 800 }

const KEYS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 }
}

const configured = new Set<string>()
function configureSession(partition: string) {
  if (configured.has(partition)) return
  configured.add(partition)
  const ses = session.fromPartition(partition)
  ses.setUserAgent(UA)
  // No camera, microphone, location or notifications for the agent's pages.
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(['clipboard-sanitized-write', 'fullscreen'].includes(permission)))
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** What the model sees in one step. */
export interface Screenshot {
  png: Buffer
  base64: string
  width: number
  height: number
  fingerprint: string // for noticing the same screen again
  layout: string // the tab, size and zoom it was taken at (see layoutKey)
}

interface Tab {
  id: number
  view: WebContentsView
  openerId?: number
  shown?: boolean // has shown a page (its first load committed)
}

let nextTabId = 1

export class AgentBrowser {
  readonly partition: string
  /** Called whenever tabs, addresses, titles or loading change. */
  onChange: () => void = () => undefined
  /** Called when the user (not the agent) clicks or types in the page. */
  onUserInput: () => void = () => undefined
  /** Called when a tab opens or closes by itself, with a sentence for the agent's history. */
  onTabEvent: (note: string) => void = () => undefined

  private holder: BrowserWindow
  private tabs: Tab[] = []
  private activeId = 0
  private host: BrowserWindow | null = null
  private size = { ...DEFAULT_SIZE }
  private origin = { x: 0, y: 0 }
  private agentInput = 0
  private agentWorking = false
  private closed = false

  constructor(
    readonly profile: 'shared' | 'private',
    chatId: string
  ) {
    this.partition = profile === 'shared' ? SHARED_PARTITION : `macchat-private-${chatId}`
    configureSession(this.partition)
    this.holder = new BrowserWindow({ ...DEFAULT_SIZE, useContentSize: true, show: false, webPreferences: { backgroundThrottling: false } })
    this.addTab(this.newView(), true)
  }

  get alive(): boolean {
    return !this.closed && this.tabs.length > 0
  }

  /** True while the current tab is on screen in the Mac Chat window. */
  get placed(): boolean {
    return !!this.host
  }

  state(): BrowserState {
    if (!this.alive) return CLOSED_BROWSER
    const live = this.tabs.filter((t) => !t.view.webContents.isDestroyed())
    const wc = this.current()?.view.webContents
    const ok = !!wc && !wc.isDestroyed()
    return {
      open: true,
      profile: this.profile,
      tabs: live.map((t) => ({ id: t.id, title: t.view.webContents.getTitle(), url: t.view.webContents.getURL(), loading: t.view.webContents.isLoading() })),
      activeTab: this.activeId,
      canGoBack: ok && wc.navigationHistory.canGoBack(),
      canGoForward: ok && wc.navigationHistory.canGoForward()
    }
  }

  /** The tabs as the agent's prompt lists them. */
  tabList(): { title: string; url: string; active: boolean }[] {
    return this.tabs.map((t) => ({ title: t.view.webContents.getTitle(), url: t.view.webContents.getURL(), active: t.id === this.activeId }))
  }

  url(): string {
    const wc = this.current()?.view.webContents
    return wc && !wc.isDestroyed() ? wc.getURL() : ''
  }

  // ---------- tabs ----------

  private newView(guest?: WebContents): WebContentsView {
    const view = guest
      ? new WebContentsView({ webContents: guest })
      : new WebContentsView({ webPreferences: { partition: this.partition, backgroundThrottling: false, sandbox: true, contextIsolation: true, spellcheck: false } })
    view.setBackgroundColor('#ffffff')
    view.setBorderRadius(4) // matches the pane's screen corners
    return view
  }

  private current(): Tab | undefined {
    return this.tabs.find((t) => t.id === this.activeId)
  }

  private tab(): Tab {
    const t = this.current()
    if (!t || t.view.webContents.isDestroyed()) throw new Error('The agent’s browser was closed.')
    return t
  }

  private wc(): WebContents {
    return this.tab().view.webContents
  }

  private addTab(view: WebContentsView, activate: boolean, openerId?: number): Tab {
    const tab: Tab = { id: nextTabId++, view, openerId }
    this.tabs.push(tab)
    this.holder.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, ...this.size })
    this.wire(tab)
    this.applyZoom(tab)
    if (activate || !this.current()) this.activateTab(tab.id)
    else this.onChange()
    return tab
  }

  private wire(tab: Tab): void {
    const wc = tab.view.webContents
    const changed = () => this.onChange()
    // Pop-ups (sign-in windows) and new-tab links become tabs in the same profile, so logins carry over and
    // the pop-up can still talk to the page that opened it. Like a browser's tabs, they stay open when the tab
    // that opened them closes (Electron would close them with it, and closing that one tab emptied the browser).
    wc.setWindowOpenHandler((details) => ({
      action: 'allow',
      outlivesOpener: true,
      createWindow: (options) => {
        const guest = (options as { webContents?: WebContents }).webContents
        const view = this.newView(guest)
        const foreground = details.disposition !== 'background-tab'
        this.addTab(view, foreground, tab.id)
        if (!guest) void view.webContents.loadURL(details.url)
        this.onTabEvent(
          foreground
            ? `A new tab opened (${details.url || 'blank'}). You are now looking at it.`
            : `A tab opened in the background (${details.url || 'blank'}); use switch_tab to look at it.`
        )
        return view.webContents
      }
    }))
    wc.on('did-navigate', () => {
      tab.shown = true
      this.applyZoom(tab) // Chromium resets page zoom on every navigation
      changed()
    })
    // A page that opens a named window again (window.open(url, 'policy') while that pop-up is still open)
    // navigates the existing tab instead of opening a new one. A browser brings that window to the front.
    // (A new tab's own first load also comes from its opener; that one is handled where the tab is made.)
    wc.on('did-start-navigation', (e) => {
      if (!tab.shown || !e.isMainFrame || e.isSameDocument || !e.initiator || tab.id === this.activeId) return
      const from = webContents.fromFrame(e.initiator)
      if (!from || from === wc) return
      this.activateTab(tab.id)
      this.onTabEvent(`The page opened ${e.url} in a tab that was already open. You are now looking at it.`)
    })
    wc.on('did-navigate-in-page', changed)
    wc.on('page-title-updated', changed)
    wc.on('did-start-loading', changed)
    wc.on('did-stop-loading', changed)
    // A click, a key or a scroll by the user means they're taking over (scrolling moves what the agent's
    // pending click was aimed at).
    wc.on('before-mouse-event', (_e, m) => {
      if ((m.type === 'mouseDown' || m.type === 'mouseWheel') && !this.agentInput) this.onUserInput()
    })
    wc.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && !this.agentInput) this.onUserInput()
    })
    // A page can close its own tab (window.close() in a sign-in pop-up).
    wc.on('destroyed', () => this.dropTab(tab.id, true))
  }

  activateTab(id: number): void {
    const next = this.tabs.find((t) => t.id === id)
    if (!next) return
    const prev = this.current()
    this.activeId = id
    if (this.host && prev && prev !== next) this.toHolder(prev)
    if (this.host) this.toHost(next)
    this.onChange()
  }

  /** Activate a tab by its place in the list (1-based), as the agent counts them. */
  activateTabAt(n: number): boolean {
    const t = this.tabs[n - 1]
    if (t) this.activateTab(t.id)
    return !!t
  }

  closeTab(id: number): void {
    const t = this.tabs.find((x) => x.id === id)
    if (!t) return
    if (this.tabs.length === 1) {
      void this.close()
      return
    }
    this.dropTab(id, false)
    if (!t.view.webContents.isDestroyed()) t.view.webContents.close()
  }

  private dropTab(id: number, byPage: boolean): void {
    if (this.closed) return
    const i = this.tabs.findIndex((t) => t.id === id)
    if (i < 0) return
    const [gone] = this.tabs.splice(i, 1)
    this.detach(gone.view)
    if (!this.tabs.length) {
      void this.close()
      return
    }
    if (this.activeId === id) {
      const back = this.tabs.find((t) => t.id === gone.openerId) ?? this.tabs[Math.max(0, i - 1)]
      this.activateTab(back.id)
      if (byPage) this.onTabEvent(`That tab closed itself. You are back on “${back.view.webContents.getTitle() || back.view.webContents.getURL()}”.`)
    } else this.onChange()
  }

  // ---------- placement in the Mac Chat window ----------

  /** Show the current tab in `win` at `bounds` (window points). Repeated calls just move or resize it. */
  place(win: BrowserWindow, bounds: Rectangle): void {
    const t = this.current()
    if (!t || this.closed) return
    this.origin = { x: Math.round(bounds.x), y: Math.round(bounds.y) }
    this.host = win
    this.resize(bounds.width, bounds.height)
    this.toHost(t)
  }

  /** Lay pages out at this size without putting them on screen. Returns whether the size changed. */
  resize(width: number, height: number): boolean {
    const size = { width: Math.max(160, Math.round(width)), height: Math.max(120, Math.round(height)) }
    if (size.width === this.size.width && size.height === this.size.height) return false
    this.size = size
    if (!this.holder.isDestroyed()) this.holder.setContentSize(size.width, size.height)
    for (const t of this.tabs) {
      t.view.setBounds(this.host && t.id === this.activeId ? { ...this.origin, ...size } : { x: 0, y: 0, ...size })
      this.applyZoom(t)
    }
    return true
  }

  /** Take the current tab off screen; it keeps its size so the page doesn't reflow. */
  unplace(): void {
    const t = this.current()
    if (t) this.toHolder(t)
    this.host = null
  }

  private toHost(t: Tab): void {
    if (!this.host || this.host.isDestroyed()) return
    if (!this.host.contentView.children.includes(t.view)) {
      this.detach(t.view)
      this.host.contentView.addChildView(t.view)
    }
    t.view.setBounds({ ...this.origin, ...this.size })
  }

  private toHolder(t: Tab): void {
    if (this.holder.isDestroyed()) return
    if (!this.holder.contentView.children.includes(t.view)) {
      this.detach(t.view)
      this.holder.contentView.addChildView(t.view)
    }
    t.view.setBounds({ x: 0, y: 0, ...this.size })
  }

  private detach(view: WebContentsView): void {
    for (const w of [this.host, this.holder]) {
      if (w && !w.isDestroyed() && w.contentView.children.includes(view)) w.contentView.removeChildView(view)
    }
  }

  /** While a task runs, pages take the agent's layout (see pageZoom). Returns whether the zoom changed. */
  setAgentWorking(on: boolean): boolean {
    if (this.agentWorking === on) return false
    this.agentWorking = on
    const before = this.tabs.map((t) => (t.view.webContents.isDestroyed() ? 0 : t.view.webContents.getZoomFactor()))
    for (const t of this.tabs) this.applyZoom(t)
    return this.tabs.some((t, i) => !t.view.webContents.isDestroyed() && t.view.webContents.getZoomFactor() !== before[i])
  }

  private applyZoom(t: Tab): void {
    const wc = t.view.webContents
    if (wc.isDestroyed()) return
    const z = pageZoom(this.size.width, this.agentWorking)
    if (Math.abs(wc.getZoomFactor() - z) > 0.001) wc.setZoomFactor(z)
  }

  // ---------- navigation ----------

  /** Open what was typed in the address bar (or by the agent). Waits up to 15 s for the page. */
  async navigate(address: string, opts: { webOnly?: boolean } = {}): Promise<void> {
    const url = addressToUrl(address)
    if (!url || (opts.webOnly && !/^https?:/i.test(url))) throw new Error(`Won’t open ${address}`)
    // loadURL rejects on failed or aborted loads (e.g. a redirect) and never settles on a page that keeps
    // loading; either way the page is usable, so cap the wait.
    await Promise.race([this.wc().loadURL(url).catch(() => undefined), sleep(15000)])
  }

  /** Give the page on screen the keyboard, as a browser does after you press Enter in its address bar. */
  focusPage(): void {
    if (this.placed) this.wc().focus()
  }

  back(): void {
    const h = this.wc().navigationHistory
    if (h.canGoBack()) h.goBack()
  }

  forward(): void {
    const h = this.wc().navigationHistory
    if (h.canGoForward()) h.goForward()
  }

  reload(): void {
    this.wc().reload()
  }

  stopLoading(): void {
    this.wc().stop()
  }

  /** Give the page a moment to react, and up to `max` ms to finish loading. */
  async settle(max = 4000): Promise<void> {
    const wc = this.wc()
    await sleep(500)
    if (wc.isDestroyed() || !wc.isLoading()) return
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(t)
        resolve()
      }
      const t = setTimeout(done, max)
      wc.once('did-stop-loading', done)
    })
  }

  // ---------- what the agent sees and does ----------

  private async cdp(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const wc = this.wc()
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
    return wc.debugger.sendCommand(method, params)
  }

  /**
   * DevTools screenshot of the visible part of the current tab, `outWidth` pixels wide, as base64. It works
   * whether the tab is on screen or waiting in the hidden holder (Electron's capturePage doesn't, there).
   */
  private async grab(format: 'png' | 'jpeg', outWidth: number): Promise<string> {
    const t = this.tab()
    this.applyZoom(t)
    const m = (await this.cdp('Page.getLayoutMetrics')) as { cssVisualViewport: { pageX: number; pageY: number } }
    const clip = screenshotClip(this.size, { x: m.cssVisualViewport.pageX, y: m.cssVisualViewport.pageY }, t.view.webContents.getZoomFactor(), outWidth)
    const shot = (await this.cdp('Page.captureScreenshot', { format, quality: format === 'jpeg' ? 75 : undefined, clip })) as { data: string }
    return shot.data
  }

  /** What the model sees: the visible page, PAGE_WIDTH pixels wide. */
  async screenshot(): Promise<Screenshot> {
    let base64: string
    try {
      base64 = await this.grab('png', PAGE_WIDTH)
    } catch (e) {
      // On screen, Electron's own capture is a fallback.
      const img = this.placed ? (await this.wc().capturePage()).resize({ width: PAGE_WIDTH }) : null
      if (!img || img.isEmpty()) throw new Error(`Couldn’t take a screenshot of the agent’s browser (${(e as Error).message}).`)
      base64 = img.toPNG().toString('base64')
    }
    const png = Buffer.from(base64, 'base64')
    const img = nativeImage.createFromBuffer(png)
    if (img.isEmpty()) throw new Error('Couldn’t take a screenshot of the agent’s browser (empty image).')
    const { width, height } = img.getSize()
    return { png, base64, width, height, fingerprint: fingerprint(img.resize({ width: 128, quality: 'good' }).toBitmap()), layout: this.layoutKey() }
  }

  /** Changes when the tab, the page's size or its zoom changes: an action planned on an older screenshot would miss. */
  layoutKey(): string {
    const t = this.current()
    return t && !t.view.webContents.isDestroyed() ? `${t.id}:${this.size.width}x${this.size.height}@${t.view.webContents.getZoomFactor()}` : ''
  }

  /** A JPEG data URL of the page for the pane to show while the live page is off screen (crisp on Retina). */
  async still(): Promise<string> {
    return 'data:image/jpeg;base64,' + (await this.grab('jpeg', Math.min(2400, this.size.width * 2)))
  }

  /** Mark input as the agent's while it is dispatched, so it isn't mistaken for the user taking over. */
  private async asAgent(fn: () => Promise<void>): Promise<void> {
    this.agentInput++
    try {
      await fn()
    } finally {
      setTimeout(() => this.agentInput--, 150)
    }
  }

  private zoom(): number {
    return this.wc().getZoomFactor()
  }

  async click(fx: number, fy: number): Promise<void> {
    const { x, y } = cssPoint(fx, fy, this.size, this.zoom())
    await this.asAgent(async () => {
      await this.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      await this.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
      await this.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    })
  }

  /**
   * The text in the field that has focus (first 80 characters), or null when no text field has focus. Small
   * models often can't see that a click focused a field, so the loop tells them. A field inside a frame
   * counts as focused, with unknown contents.
   */
  async focusedField(): Promise<string | null> {
    const js = `(() => {
      let e = document.activeElement
      while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement
      if (!e) return null
      if (e.tagName === 'IFRAME') return ''
      if (e.isContentEditable) return (e.innerText || '').slice(0, 80)
      if (e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|file|image|range|color|hidden)$/i.test(e.type))) return String(e.value || '').slice(0, 80)
      return null
    })()`
    try {
      return (await this.wc().executeJavaScript(js)) as string | null
    } catch {
      return null
    }
  }

  /** Type into the focused field, by default replacing what is already there (a search box keeps its last query). */
  async type(text: string, opts: { append?: boolean } = {}): Promise<void> {
    await this.asAgent(async () => {
      if (!opts.append) this.wc().selectAll()
      await this.cdp('Input.insertText', { text })
    })
  }

  async key(name: string): Promise<void> {
    if (/^(select ?all|(cmd|command|meta|ctrl|control)\s*\+\s*a)$/i.test(name.trim())) {
      this.wc().selectAll()
      return
    }
    const k = KEYS[name.toLowerCase().replace(/[^a-z]/g, '')]
    if (!k) {
      if (name.length === 1) return this.type(name)
      throw new Error(`Unknown key "${name}"`)
    }
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode }
    await this.asAgent(async () => {
      await this.cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: k.text })
      await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
    })
  }

  async scroll(direction: 'up' | 'down'): Promise<void> {
    const { x, y } = cssPoint(0.5, 0.5, this.size, this.zoom())
    await this.asAgent(async () => {
      await this.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: direction === 'up' ? -600 : 600 })
    })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.unplace()
    const views = this.tabs.map((t) => t.view)
    this.tabs = []
    for (const v of views) {
      this.detach(v)
      if (!v.webContents.isDestroyed()) v.webContents.close()
    }
    if (!this.holder.isDestroyed()) this.holder.destroy()
    if (this.profile === 'private') await session.fromPartition(this.partition).clearStorageData()
    this.onChange()
  }
}

export async function clearSharedProfile(): Promise<void> {
  const ses = session.fromPartition(SHARED_PARTITION)
  await ses.clearStorageData()
  await ses.clearCache()
}
