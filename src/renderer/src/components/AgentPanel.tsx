import type { Message } from '@shared/types'
import { AppWindow, Hand, Play, Square, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { chatFileUrl, statusText } from '../lib'
import { Markdown } from './Markdown'

interface Props {
  chatId: string
  msg: Message
  frame: { dataUrl: string; width: number; height: number } | null
  browser: { open: boolean; visible: boolean; windows: number }
  onControl: (cmd: 'pause' | 'resume' | 'stop' | 'show' | 'hide' | 'close', note?: string) => void
  onHide: () => void
}

export function AgentPanel({ chatId, msg, frame, browser, onControl, onHide }: Props) {
  const run = msg.agent!
  const [selected, setSelected] = useState<number | null>(null)
  const [reply, setReply] = useState('')
  const active = ['starting', 'running', 'paused', 'waiting-user'].includes(run.status)
  const last = run.steps[run.steps.length - 1]
  const step = selected !== null ? run.steps.find((s) => s.n === selected) : last

  useEffect(() => setSelected(null), [msg.id])

  const image = useMemo(() => {
    if (selected !== null && step?.shot) return chatFileUrl(chatId, step.shot)
    if (frame) return frame.dataUrl
    return last?.shot ? chatFileUrl(chatId, last.shot) : null
  }, [selected, step, frame, last, chatId])

  const ratio = frame ? `${frame.width} / ${frame.height}` : '16 / 10'
  const cross = step?.click

  return (
    <aside className="agent" aria-label="Browser agent">
      <header className="agent-head drag">
        <h2>Browser</h2>
        <span className="pill" data-status={run.status}>
          {active && run.status !== 'paused' && run.status !== 'waiting-user' && <span className="pulse" />}
          {statusText(run)}
        </span>
        <span className="grow" />
        {browser.open && (
          <button
            type="button"
            className="icon-btn"
            aria-pressed={browser.visible}
            title={browser.visible ? 'Hide the browser window' : 'Show the browser window'}
            aria-label={browser.visible ? 'Hide the browser window' : 'Show the browser window'}
            onClick={() => onControl(browser.visible ? 'hide' : 'show')}
          >
            <AppWindow />
          </button>
        )}
        <button type="button" className="icon-btn" title="Close this panel" aria-label="Close this panel" onClick={onHide}>
          <X />
        </button>
      </header>

      <div className="viewbox" data-active={run.status === 'running' || run.status === 'starting'}>
        <div className="film" style={{ ['--ratio' as string]: ratio }}>
          {image ? <img src={image} alt={selected !== null ? `Step ${selected}` : 'The agent’s browser right now'} /> : <div className="film-empty">The page appears here once the agent starts.</div>}
          {cross && (
            <div key={`${step?.n}-${selected}`} className="crosshair" data-hold={selected !== null} style={{ ['--x' as string]: cross.x, ['--y' as string]: cross.y }}>
              <i />
            </div>
          )}
        </div>
      </div>

      {run.steps.length > 0 && (
        <div className="strip-wrap">
          <div className="strip-head">
            <span>Steps</span>
            <span>{run.steps.length}</span>
          </div>
          <ol className="strip">
            {run.steps.map((s) => (
              <li key={s.n}>
                <button
                  type="button"
                  className="frame"
                  aria-current={selected === s.n}
                  data-error={!!s.error}
                  title={`${s.n}. ${s.desc}`}
                  onClick={() => setSelected(selected === s.n ? null : s.n)}
                >
                  {s.shot ? <img src={chatFileUrl(chatId, s.shot)} alt="" loading="lazy" /> : <span style={{ display: 'block', aspectRatio: '16/10' }} />}
                  <span className="n">{s.n}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className="agent-body">
        <div className="now">
          {step ? (
            <>
              <p className="desc">
                {selected !== null ? `Step ${step.n}: ` : ''}
                {step.desc}
              </p>
              {step.thought && <p className="thought selectable">{step.thought}</p>}
              <p className="meta">
                {(step.modelMs / 1000).toFixed(1)} s to decide{step.error ? `. Problem: ${step.error}` : ''}
              </p>
            </>
          ) : (
            <p className="thought">Task: {run.task}</p>
          )}
          {selected !== null && (
            <button type="button" className="btn" style={{ marginTop: 8 }} onClick={() => setSelected(null)}>
              Back to live view
            </button>
          )}
        </div>

        {run.status === 'waiting-user' && (
          <form
            className="ask"
            onSubmit={(e) => {
              e.preventDefault()
              onControl('resume', reply.trim())
              setReply('')
            }}
          >
            <p>{run.question}</p>
            <div className="row">
              <button type="button" className="btn" onClick={() => onControl('show')}>
                <AppWindow /> Open the browser
              </button>
            </div>
            <div className="row">
              <input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Optional note for the agent" aria-label="Note for the agent" />
              <button type="submit" className="btn btn-primary">
                <Play /> Continue
              </button>
            </div>
          </form>
        )}

        {run.status === 'paused' && (
          <div className="ask">
            <p>You have the browser. Use the window however you need, then hand it back.</p>
            <div className="row">
              <input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Optional: tell the agent what you did" aria-label="Note for the agent" />
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onControl('resume', reply.trim())
                  setReply('')
                }}
              >
                <Play /> Resume
              </button>
            </div>
          </div>
        )}

        {!active && run.summary && (
          <div className="summary-box selectable">
            <Markdown text={run.summary} />
          </div>
        )}

        <div className="agent-actions">
          {(run.status === 'running' || run.status === 'starting') && (
            <button type="button" className="btn" onClick={() => onControl('pause')}>
              <Hand /> Take over
            </button>
          )}
          {active && (
            <button type="button" className="btn" onClick={() => onControl('stop')}>
              <Square /> Stop
            </button>
          )}
          {!active && browser.open && (
            <button type="button" className="btn" onClick={() => onControl('close')}>
              Close the browser
            </button>
          )}
        </div>
      </div>

    </aside>
  )
}
