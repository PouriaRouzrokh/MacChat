import { fitPage } from '@shared/page'
import { isActiveStatus, isWorkingStatus, type AgentRun, type BrowserCommand, type BrowserState } from '@shared/types'
import { ArrowLeft, ArrowRight, Ellipsis, Globe, Maximize2, Minimize2, PanelRightClose, RotateCw, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { api, chatFileUrl } from '../lib'

interface Props {
  chatId: string
  state: BrowserState
  run?: AgentRun
  /** The page as a picture, shown while the live page is off screen. */
  still: string | null
  /** A dialog covers the pane, or the divider is being dragged: show a still instead of the live page. */
  covered: boolean
  expanded: boolean
  addressFocus: number
  onExpand: () => void
  onHide: () => void
  onOpen: () => void
  onResizeStart: (e: PointerEvent<HTMLDivElement>) => void
  onResizeKey: (e: KeyboardEvent<HTMLDivElement>) => void
}

// The lightbox's frame around the page, in CSS pixels (also applied as inline styles below, so the
// measurements and the layout can't drift apart), and the room kept under it for the steps.
const BOX_MARGIN = 12
const BOX_PAD = 8
const BOX_BORDER = 1
const STEPS_MIN = 128
const STEPS_BAR = 36

/** What the address bar shows when you're not editing it. */
function displayUrl(url: string): string {
  if (!url || url === 'about:blank') return ''
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

export function BrowserPane({ chatId, state, run, still, covered, expanded, addressFocus, onExpand, onHide, onOpen, onResizeStart, onResizeKey }: Props) {
  const tab = state.tabs.find((t) => t.id === state.activeTab) ?? state.tabs[0]
  const [address, setAddress] = useState('')
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  const [stepsHidden, setStepsHidden] = useState(false)
  const [ratio, setRatio] = useState(1.6)
  const [stage, setStage] = useState({ x: 0, y: 0, width: 0, height: 0 })
  const stageRef = useRef<HTMLDivElement>(null)
  const screen = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const log = useRef<HTMLOListElement>(null)
  const running = !!run && isWorkingStatus(run.status)
  const active = !!run && isActiveStatus(run.status)
  const steps = run?.steps ?? []
  const step = selected !== null ? steps.find((s) => s.n === selected) : undefined
  // Browsing yourself, the page fills the pane like any browser. While a task is under way (or you review its
  // steps), the page takes the desktop shape the agent works best with and the steps run underneath.
  const watching = active || !!step || (steps.length > 0 && !stepsHidden)
  const live = state.open && !covered && !step
  const showStill = state.open && covered && !step
  const command = (cmd: BrowserCommand) => void api().browser.command(chatId, cmd)

  useEffect(() => {
    if (!editing) setAddress(displayUrl(tab?.url ?? ''))
  }, [tab?.url, editing])

  useEffect(() => {
    if (!addressFocus || !state.open) return
    input.current?.focus()
    input.current?.select()
  }, [addressFocus, state.open])

  useEffect(() => setSelected(null), [chatId, steps.length === 0])
  useEffect(() => setStepsHidden(false), [chatId])
  useEffect(() => {
    if (active) setStepsHidden(false)
  }, [active])

  // Follow the newest step in the log unless the user scrolled up to read. Where the reader is gets noted on
  // scroll, before a new (possibly tall) row lands.
  const following = useRef(true)
  useEffect(() => {
    const el = log.current
    if (el && following.current) el.scrollTop = el.scrollHeight
  }, [steps.length, watching])

  // The page is fitted into the stage, above the room kept for the steps (see fitPage). Its position counts
  // too: a tab strip appearing, or a wider window, moves the stage without resizing the page.
  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      setStage((s) => (s.x === r.left && s.y === r.top && s.width === r.width && s.height === r.height ? s : { x: r.left, y: r.top, width: r.width, height: r.height }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])
  const chrome = 2 * (BOX_PAD + BOX_BORDER)
  const area = { width: stage.width - 2 * BOX_MARGIN - chrome, height: stage.height - chrome - (watching ? STEPS_MIN : steps.length ? STEPS_BAR : 0) }
  const fit = watching ? fitPage(area) : { x: 0, y: 0, width: Math.max(0, Math.round(area.width)), height: Math.max(0, Math.round(area.height)) }

  // Keep the live page exactly over the fitted page box. Covered by a dialog, the pane shows stills of it
  // instead; reviewing a step or with the browser closed, the page is just taken off screen.
  useLayoutEffect(() => {
    if (!live) void api().browser.place(showStill ? chatId : null, null)
  }, [chatId, live, showStill])
  useLayoutEffect(() => {
    if (!live || !fit.width) return
    const r = screen.current!.getBoundingClientRect()
    void api().browser.place(chatId, { x: r.left + fit.x, y: r.top + fit.y, width: fit.width, height: fit.height })
  }, [chatId, live, fit.x, fit.y, fit.width, fit.height, stage.x, stage.y])

  // The pane is going away: take the page off screen.
  useEffect(() => () => void api().browser.place(null, null), [])

  const more = async () => {
    const url = tab?.url ?? ''
    const web = /^https?:\/\//.test(url)
    const choice = await api().app.contextMenu([
      ...(web
        ? [
            { id: 'copy', label: 'Copy Address' },
            { id: 'external', label: 'Open in Your Browser' },
            { id: 'sep', type: 'separator' as const }
          ]
        : []),
      { id: 'close', label: 'Close the Browser' }
    ])
    if (choice === 'copy') void navigator.clipboard.writeText(url)
    if (choice === 'external') void api().app.openExternal(url)
    if (choice === 'close') void api().browser.close(chatId)
  }

  const lastShot = steps.findLast((s) => s.shot)?.shot
  const filmImage = step?.shot ? chatFileUrl(chatId, step.shot) : !state.open && lastShot ? chatFileUrl(chatId, lastShot) : null

  return (
    <aside className="pane" aria-label="Browser">
      <div
        className="pane-grip"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the browser"
        tabIndex={0}
        onPointerDown={onResizeStart}
        onKeyDown={onResizeKey}
      />
      <header className="pane-bar drag">
        {state.open ? (
          <>
            <div className="nav">
              <button type="button" className="icon-btn" aria-label="Back" title="Back" disabled={!state.canGoBack} onClick={() => command({ type: 'back' })}>
                <ArrowLeft />
              </button>
              <button type="button" className="icon-btn" aria-label="Forward" title="Forward" disabled={!state.canGoForward} onClick={() => command({ type: 'forward' })}>
                <ArrowRight />
              </button>
              {tab?.loading ? (
                <button type="button" className="icon-btn" aria-label="Stop loading" title="Stop loading" onClick={() => command({ type: 'stop' })}>
                  <X />
                </button>
              ) : (
                <button type="button" className="icon-btn" aria-label="Reload" title="Reload" onClick={() => command({ type: 'reload' })}>
                  <RotateCw />
                </button>
              )}
            </div>
            <form
              className="address"
              data-loading={!!tab?.loading}
              onSubmit={(e) => {
                e.preventDefault()
                const a = address.trim()
                if (!a) return
                command({ type: 'navigate', address: a })
                setEditing(false)
                input.current?.blur()
              }}
            >
              <Globe />
              <input
                ref={input}
                value={address}
                spellCheck={false}
                placeholder="Type an address or search"
                aria-label="Address"
                onFocus={(e) => {
                  // Swap in the full address and select it before anything can be typed, so typing or pasting
                  // right after focusing replaces the address instead of adding to it.
                  flushSync(() => {
                    setEditing(true)
                    setAddress(tab?.url && tab.url !== 'about:blank' ? tab.url : '')
                  })
                  e.target.select()
                }}
                onBlur={() => setEditing(false)}
                onChange={(e) => setAddress(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setEditing(false)
                    e.currentTarget.blur()
                  }
                }}
              />
            </form>
          </>
        ) : (
          <>
            <h2 className="pane-title">Browser closed</h2>
            <button type="button" className="btn" onClick={onOpen}>
              <Globe /> Open
            </button>
          </>
        )}
        <div className="pane-actions">
          <button type="button" className="icon-btn" aria-label={expanded ? 'Restore the layout' : 'Expand the browser'} title={expanded ? 'Restore' : 'Expand'} onClick={onExpand}>
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </button>
          {state.open && (
            <button type="button" className="icon-btn" aria-label="More" title="More" onClick={() => void more()}>
              <Ellipsis />
            </button>
          )}
          <button type="button" className="icon-btn" aria-label="Hide the browser" title="Hide the browser" onClick={onHide}>
            <PanelRightClose />
          </button>
        </div>
      </header>

      {state.tabs.length > 1 && (
        <div className="tabs" role="tablist" aria-label="Tabs">
          {state.tabs.map((t) => (
            <div key={t.id} className="tab" role="tab" aria-selected={t.id === state.activeTab} title={t.url}>
              <button type="button" className="tab-title" onClick={() => command({ type: 'activate-tab', id: t.id })}>
                {t.title || displayUrl(t.url) || 'New tab'}
              </button>
              <button type="button" className="tab-close" aria-label={`Close ${t.title || 'tab'}`} onClick={() => command({ type: 'close-tab', id: t.id })}>
                <X />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="stage" ref={stageRef}>
        <div
          className="lightbox"
          data-active={running}
          style={{ margin: `0 ${BOX_MARGIN}px`, padding: BOX_PAD, borderWidth: BOX_BORDER, height: fit.height ? fit.height + chrome : undefined }}
        >
          <div className="screen" ref={screen}>
            {filmImage ? (
              <div className="film" style={{ ['--r' as string]: ratio }}>
                <img src={filmImage} alt={step ? `Step ${step.n}` : 'The last thing the agent saw'} onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)} />
                {step?.click && (
                  <div className="crosshair" style={{ ['--x' as string]: step.click.x, ['--y' as string]: step.click.y }}>
                    <i />
                  </div>
                )}
              </div>
            ) : state.open ? (
              <div className="page" style={{ left: fit.x, top: fit.y, width: fit.width, height: fit.height }}>
                {still && <img src={still} alt="" />}
              </div>
            ) : (
              <div className="screen-msg">
                <p>Open a page here, then tell the agent what to do on it.</p>
                <button type="button" className="btn btn-primary" onClick={onOpen}>
                  <Globe /> Open the browser
                </button>
              </div>
            )}
          </div>
        </div>

        {steps.length > 0 && !watching && (
          <div className="steps-head steps-bar">
            <span className="steps-label">Last task</span>
            <span className="steps-count">{steps.length === 1 ? '1 step' : `${steps.length} steps`}</span>
            <button type="button" className="btn btn-ghost" onClick={() => setStepsHidden(false)}>
              Show steps
            </button>
          </div>
        )}
        {steps.length > 0 && watching && (
          <section className="steps" aria-label="Steps">
            {step ? (
              <div className="review-bar">
                <p>
                  Step {step.n} of {steps.length}
                </p>
                <button type="button" className="btn" onClick={() => setSelected(null)}>
                  {state.open ? 'Back to live' : 'Done'}
                </button>
              </div>
            ) : (
              <div className="steps-head">
                <span className="steps-label">Steps</span>
                <span className="steps-count">{steps.length}</span>
                {!active && (
                  <button type="button" className="btn btn-ghost" onClick={() => setStepsHidden(true)}>
                    Hide steps
                  </button>
                )}
              </div>
            )}
            <ol className="strip">
              {steps.map((s) => (
                <li key={s.n}>
                  <button
                    type="button"
                    className="frame"
                    aria-current={selected === s.n}
                    data-error={!!s.error}
                    title={`${s.n}. ${s.desc}`}
                    onClick={() => setSelected(selected === s.n ? null : s.n)}
                  >
                    {s.shot ? <img src={chatFileUrl(chatId, s.shot)} alt="" loading="lazy" /> : <span className="frame-blank" />}
                    <span className="n">{s.n}</span>
                  </button>
                </li>
              ))}
            </ol>
            <ol className="log" ref={log} onScroll={(e) => (following.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 40)}>
              {steps.map((s) => (
                <li key={s.n}>
                  <button type="button" className="log-row" aria-current={selected === s.n} onClick={() => setSelected(selected === s.n ? null : s.n)}>
                    <span className="n">{s.n}</span>
                    <span className="what">
                      <span className="desc">{s.desc}</span>
                      {s.thought && <span className="thought">{s.thought}</span>}
                      {s.note && <span className="noted">Noted: {s.note}</span>}
                      {s.error && <span className="problem">Problem: {s.error}</span>}
                    </span>
                    <span className="secs">{(s.modelMs / 1000).toFixed(1)} s</span>
                  </button>
                </li>
              ))}
              {run && !isActiveStatus(run.status) && run.summary && !run.resultId && <li className="summary-row">{run.summary}</li>}
            </ol>
          </section>
        )}
      </div>
    </aside>
  )
}
