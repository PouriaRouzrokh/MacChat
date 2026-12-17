// The agent's own browser: real Chromium windows inside Mac Chat, with their own cookies (never your Chrome's).
// The agent sees them through screenshots and acts through DevTools input events, so it never moves your
// mouse or types into other apps. You can show a window at any time and use it yourself, for example to log in.
// The shared profile keeps logins between tasks; a private profile forgets everything when the task closes.

import { BrowserWindow, nativeImage, session, type NativeImage, type WebContents } from 'electron'

const UA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`
export const SHARED_PARTITION = 'persist:macchat-agent'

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

export class AgentBrowser {
  readonly partition: string
  private wins: BrowserWindow[] = []
  private shown: boolean

  constructor(
    readonly profile: 'shared' | 'private',
    chatId: string,
    private title: string,
    show: boolean,
    private onWindowsChanged?: () => void
  ) {
    this.partition = profile === 'shared' ? SHARED_PARTITION : `macchat-private-${chatId}`
    this.shown = show
    configureSession(this.partition)
    this.track(
      new BrowserWindow({
        width: 1280,
        height: 800,
        useContentSize: true,
        show,
        title: `Agent: ${title}`,
        backgroundColor: '#ffffff',
        webPreferences: { partition: this.partition, backgroundThrottling: false, sandbox: true, contextIsolation: true, spellcheck: false }
      })
    )
  }

  private track(win: BrowserWindow) {
    this.wins.push(win)
    win.on('focus', () => {
      this.wins = [...this.wins.filter((w) => w !== win), win]
    })
    win.on('closed', () => {
      this.wins = this.wins.filter((w) => w !== win)
      this.onWindowsChanged?.()
    })
    win.webContents.on('page-title-updated', () => win.setTitle(`Agent: ${this.title}`))
    // Pop-ups (sign-in windows, new tabs) open as more agent windows in the same profile, so logins carry over.
    win.webContents.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: {
        show: this.shown,
        backgroundColor: '#ffffff',
        webPreferences: { partition: this.partition, backgroundThrottling: false, sandbox: true, contextIsolation: true }
      }
    }))
    win.webContents.on('did-create-window', (child) => {
      this.track(child)
      this.onWindowsChanged?.()
    })
  }

  get alive(): boolean {
    return this.wins.some((w) => !w.isDestroyed())
  }

  get windowCount(): number {
    return this.wins.filter((w) => !w.isDestroyed()).length
  }

  private active(): BrowserWindow {
    const live = this.wins.filter((w) => !w.isDestroyed())
    if (!live.length) throw new Error('The agent’s browser window was closed.')
    return live[live.length - 1]
  }

  private wc(): WebContents {
    return this.active().webContents
  }

  show(): void {
    this.shown = true
    const live = this.wins.filter((w) => !w.isDestroyed())
    live.forEach((w) => w.showInactive())
    live[live.length - 1]?.show()
    live[live.length - 1]?.focus()
  }

  hide(): void {
    this.shown = false
    this.wins.filter((w) => !w.isDestroyed()).forEach((w) => w.hide())
  }

  get visible(): boolean {
    return this.shown
  }

  url(): string {
    try {
      return this.wc().getURL()
    } catch {
      return ''
    }
  }

  /**
   * Screenshot the active window. capturePage can fail on a hidden window before its first frame
   * ("UnknownVizError"), so retry with a repaint, then fall back to DevTools' own screenshot.
   */
  private async grab(win: BrowserWindow): Promise<NativeImage> {
    let lastError: unknown
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const img = await win.webContents.capturePage()
        if (!img.isEmpty()) return img
      } catch (e) {
        lastError = e
      }
      win.webContents.invalidate()
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)))
    }
    try {
      const shot = (await this.cdp('Page.captureScreenshot', { format: 'png' })) as { data: string }
      const img = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'))
      if (!img.isEmpty()) return img
    } catch (e) {
      lastError = e
    }
    throw new Error(`Couldn’t take a screenshot of the agent’s browser (${(lastError as Error)?.message ?? 'empty image'}).`)
  }

  async capture(): Promise<{ png: Buffer; width: number; height: number; jpegDataUrl: (w: number) => string }> {
    const win = this.active()
    const [cw, ch] = win.getContentSize()
    let img = await this.grab(win)
    if (img.getSize().width !== cw) img = img.resize({ width: cw, height: ch, quality: 'good' })
    const shot = img
    return {
      png: shot.toPNG(),
      width: cw,
      height: ch,
      jpegDataUrl: (w: number) => 'data:image/jpeg;base64,' + shot.resize({ width: w, quality: 'good' }).toJPEG(72).toString('base64')
    }
  }

  private async cdp(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const wc = this.wc()
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
    return wc.debugger.sendCommand(method, params)
  }

  async click(fx: number, fy: number): Promise<void> {
    const [cw, ch] = this.active().getContentSize()
    const x = Math.round(fx * cw)
    const y = Math.round(fy * ch)
    await this.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await this.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await this.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }

  async type(text: string): Promise<void> {
    await this.cdp('Input.insertText', { text })
  }

  async key(name: string): Promise<void> {
    const k = KEYS[name.toLowerCase().replace(/[^a-z]/g, '')]
    if (!k) {
      if (name.length === 1) return this.type(name)
      throw new Error(`Unknown key "${name}"`)
    }
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode }
    await this.cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: k.text })
    await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  }

  async scroll(direction: 'up' | 'down'): Promise<void> {
    const [cw, ch] = this.active().getContentSize()
    await this.cdp('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: Math.round(cw / 2),
      y: Math.round(ch / 2),
      deltaX: 0,
      deltaY: direction === 'up' ? -600 : 600
    })
  }

  async navigate(url: string): Promise<void> {
    const target = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`
    if (!/^(https?:|about:blank|file:)/i.test(target)) throw new Error(`Won’t open ${target}`)
    await this.wc()
      .loadURL(target)
      .catch(() => undefined) // a page that never finishes loading is still usable
  }

  async back(): Promise<void> {
    const h = this.wc().navigationHistory
    if (h.canGoBack()) h.goBack()
  }

  /** Give the page a moment to react, and up to `max` ms to finish loading. */
  async settle(max = 4000): Promise<void> {
    const wc = this.wc()
    await new Promise((r) => setTimeout(r, 500))
    if (!wc.isLoading()) return
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(t)
        resolve()
      }
      const t = setTimeout(done, max)
      wc.once('did-stop-loading', done)
    })
  }

  async close(): Promise<void> {
    for (const w of this.wins) if (!w.isDestroyed()) w.destroy()
    this.wins = []
    if (this.profile === 'private') await session.fromPartition(this.partition).clearStorageData()
  }
}

export async function clearSharedProfile(): Promise<void> {
  const ses = session.fromPartition(SHARED_PARTITION)
  await ses.clearStorageData()
  await ses.clearCache()
}
