import { isActiveStatus, type Message } from '@shared/types'
import { Check, ChevronRight, Copy, Globe, Pencil, RefreshCw, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { chatFileUrl, shortName, statusText } from '../lib'
import { Markdown } from './Markdown'

interface Props {
  chatId: string
  msg: Message
  isLast: boolean
  streaming: boolean
  onRegenerate: () => void
  onEdit: (text: string) => void
  onOpenAgent: () => void
  /** Set while this message is the agent's open question: answer it with one of its choices. */
  onChoose?: (choice: string) => void
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label="Copy message"
      title="Copy"
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1300)
      }}
    >
      {done ? <Check /> : <Copy />}
    </button>
  )
}

export function MessageView({ chatId, msg, isLast, streaming, onRegenerate, onEdit, onOpenAgent, onChoose }: Props) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(msg.content)

  if (msg.role === 'user') {
    return (
      <article className="msg msg-user">
        {!!msg.images?.length && (
          <div className="msg-images">
            {msg.images.map((ref) => (
              <img key={ref.slice(0, 64)} src={chatFileUrl(chatId, ref)} alt="Attached image" />
            ))}
          </div>
        )}
        {editing ? (
          <div className="bubble" style={{ width: 'min(80%, 38rem)' }}>
            <textarea
              className="prompt"
              style={{ width: '100%', padding: 0 }}
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  setEditing(false)
                  onEdit(draft)
                }
                if (e.key === 'Escape') setEditing(false)
              }}
            />
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginTop: 6 }}>
              <button type="button" className="btn" onClick={() => setEditing(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setEditing(false)
                  onEdit(draft)
                }}
              >
                Send again
              </button>
            </div>
          </div>
        ) : (
          msg.content && <div className="bubble">{msg.content}</div>
        )}
        {!editing && (
          <div className="msg-actions">
            <CopyButton text={msg.content} />
            {!streaming && !msg.agentId && (
              <button
                type="button"
                className="icon-btn"
                aria-label="Edit and send again"
                title="Edit"
                onClick={() => {
                  setDraft(msg.content)
                  setEditing(true)
                }}
              >
                <Pencil />
              </button>
            )}
          </div>
        )}
      </article>
    )
  }

  if (msg.agent) {
    const run = msg.agent
    const active = isActiveStatus(run.status)
    return (
      <article className="msg msg-agent">
        <div className="agent-card">
          <Globe />
          <div className="task">{run.task}</div>
          <div className="state">
            <span>{statusText(run)}</span>
            {msg.model && <span>{shortName(msg.model)}</span>}
          </div>
          {run.summary && !active && !run.resultId && (
            <div className="summary">
              <Markdown text={run.summary} />
            </div>
          )}
          <button type="button" className="btn open" onClick={onOpenAgent}>
            {active ? 'Show the browser' : 'Review the steps'}
          </button>
        </div>
      </article>
    )
  }

  const waiting = streaming && isLast && !msg.content && !msg.thinking
  const fromAgent = !!msg.agentId
  return (
    <article className="msg msg-assistant">
      {fromAgent && (
        <p className="agent-label">
          <Globe /> Browser agent
        </p>
      )}
      {msg.thinking && (
        <details className="thinking">
          <summary>
            <ChevronRight />
            {streaming && isLast && !msg.content ? 'Thinking…' : `Thought for ${msg.thinkingSeconds ?? 0} s`}
          </summary>
          <div className="thinking-body">
            <Markdown text={msg.thinking} />
          </div>
        </details>
      )}
      {msg.content && <Markdown text={msg.content} />}
      {onChoose && !!msg.choices?.length && (
        <div className="choices" role="group" aria-label="Answers to pick from">
          {msg.choices.map((c) => (
            <button key={c} type="button" className="btn" onClick={() => onChoose(c)}>
              {c}
            </button>
          ))}
        </div>
      )}
      {waiting && <span className="typing" aria-label="Waiting for the model" />}
      {msg.error && (
        <div className="msg-error" role="alert">
          <TriangleAlert size={16} />
          <p>{msg.error}</p>
          {isLast && (
            <button type="button" className="btn" onClick={onRegenerate}>
              Try again
            </button>
          )}
        </div>
      )}
      {!(streaming && isLast) && (msg.content || msg.error) && (
        <div className="msg-actions">
          {msg.content && <CopyButton text={msg.content} />}
          {isLast && !fromAgent && (
            <button type="button" className="icon-btn" aria-label="Regenerate answer" title="Regenerate" onClick={onRegenerate}>
              <RefreshCw />
            </button>
          )}
          <span className="msg-meta">
            {msg.model && <span>{shortName(msg.model)}</span>}
            {msg.stats?.tokensPerSecond && <span>{msg.stats.tokensPerSecond} tokens/s</span>}
            {msg.stats?.seconds && <span>{msg.stats.seconds} s</span>}
          </span>
        </div>
      )}
    </article>
  )
}
