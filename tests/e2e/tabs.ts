// Tabs in the browser pane: pages open pop-ups and new tabs, and the user closes tabs from the tab strip.
// Closing one tab must leave the others open and on screen, whichever tab opened which. (Before the fix,
// closing the tab that opened the others closed them all, and the browser with them.)
// Loads no model and runs hidden. Run: npm run tabs

import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '../..')
const DATA = join(ROOT, 'tests/screens/tabs-userdata')
const PAGE = pathToFileURL(join(ROOT, 'tests/fixtures/mock_training/index.html')).toString()

interface Tab { id: number; title: string; url: string }
interface State { open: boolean; tabs: Tab[]; activeTab: number }

let failures = 0
function check(what: string, ok: boolean, detail: unknown = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  ${JSON.stringify(detail)}`}`)
  if (!ok) failures++
}

const state = (win: Page): Promise<State> =>
  win.evaluate(async () => {
    const mac = (window as unknown as { mac: { chats: { list(): Promise<{ id: string }[]> }; browser: { state(id: string): Promise<State> } } }).mac
    return mac.browser.state((await mac.chats.list())[0].id)
  })

/** Run script in a tab's page, as if the user clicked something there (so pop-ups are allowed). */
const inPage = (app: ElectronApplication, url: string, js: string): Promise<unknown> =>
  app.evaluate(({ webContents }, [url, js]) => webContents.getAllWebContents().find((w) => w.getURL() === url)?.executeJavaScript(js, true), [url, js])

/** URLs of the pages placed in the Mac Chat window (the live page over the pane). */
const onScreen = (app: ElectronApplication): Promise<string[]> =>
  app.evaluate(({ BrowserWindow, WebContentsView }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('renderer'))
    return (win?.contentView.children ?? []).flatMap((v) => (v instanceof WebContentsView && !v.webContents.isDestroyed() ? [v.webContents.getURL()] : []))
  })

async function expectTabs(app: ElectronApplication, win: Page, what: string, ids: number[], active: number): Promise<State> {
  await win.waitForTimeout(800)
  const s = await state(win)
  const current = s.tabs.find((t) => t.id === s.activeTab)
  const shown = await onScreen(app)
  check(`${what}: browser stays open with tabs ${ids.join(', ')}`, s.open && s.tabs.map((t) => t.id).join() === ids.join(), s)
  check(`${what}: tab ${active} is current and on screen`, s.activeTab === active && shown.length === 1 && shown[0] === current?.url, { active: s.activeTab, shown })
  check(`${what}: the tab strip matches`, (await win.locator('.tab').count()) === (ids.length > 1 ? ids.length : 0))
  return s
}

async function main(): Promise<void> {
  rmSync(DATA, { recursive: true, force: true })
  mkdirSync(DATA, { recursive: true })
  writeFileSync(join(DATA, 'settings.json'), JSON.stringify({ userName: 'Alex', theme: 'dark' }))
  const app = await electron.launch({ args: [ROOT], env: { ...process.env, MACCHAT_USER_DATA: DATA, MACCHAT_CAPTURE: '1' } })
  try {
    const win = await app.firstWindow()
    await win.setViewportSize({ width: 1288, height: 665 })
    await win.waitForSelector('.sidebar')
    await win.click('button[aria-label="New chat"]')
    await win.click('.top-btn')
    await win.waitForSelector('.address input')
    await win.fill('.address input', PAGE)
    await win.keyboard.press('Enter')
    await win.waitForTimeout(1500)

    // A sign-in style pop-up opens as the current tab, then closes itself: back to the page that opened it.
    await inPage(app, PAGE, `window.open('policy.html', 'policy', 'width=560,height=640'); 1`)
    const [opener, signIn] = (await state(win)).tabs.map((t) => t.id)
    await expectTabs(app, win, 'Pop-up opened', [opener, signIn], signIn)
    await inPage(app, (await state(win)).tabs[1].url, `window.close(); 1`)
    await expectTabs(app, win, 'Pop-up closed itself', [opener], opener)

    // The page opens a pop-up window and a new tab: both become tabs, the newest one current.
    await inPage(app, PAGE, `window.open('policy.html', 'policy', 'width=560,height=640'); 1`)
    await inPage(app, PAGE, `window.open('policy.html?tab', '_blank'); 1`)
    const s = await state(win)
    const [, popup, tab] = s.tabs.map((t) => t.id)
    await expectTabs(app, win, 'Pop-up and new tab open', [opener, popup, tab], tab)

    // Close the tab that opened the other two, from the tab strip.
    await win.click('.tab >> nth=0 >> .tab-close')
    await expectTabs(app, win, 'Closed the opener', [popup, tab], tab)

    // Close the tab you're looking at: the one before it comes up.
    await win.click('.tab[aria-selected="true"] .tab-close')
    await expectTabs(app, win, 'Closed the current tab', [popup], popup)

    // The pop-up opens a tab of its own; go back to the pop-up and close it while it's current.
    const popupUrl = s.tabs[1].url
    await inPage(app, popupUrl, `window.open('index.html', '_blank'); 1`)
    const child = (await state(win)).tabs[1]?.id
    await expectTabs(app, win, 'The pop-up opened a tab', [popup, child], child)
    await win.click('.tab >> nth=0 >> .tab-title')
    await expectTabs(app, win, 'Switched back to the pop-up', [popup, child], popup)
    await win.click('.tab[aria-selected="true"] .tab-close')
    await expectTabs(app, win, 'Closed the current opener', [child], child)
  } finally {
    await app.close()
    rmSync(DATA, { recursive: true, force: true })
  }
  console.log(failures ? `${failures} check(s) failed` : 'all tab checks passed')
  process.exit(failures ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
