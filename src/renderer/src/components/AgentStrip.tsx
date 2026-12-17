import { isWorkingStatus, type AgentRun } from '@shared/types'
import { Globe, Hand, Play, Square } from 'lucide-react'
import { statusText } from '../lib'

interface Props {
  run: AgentRun
  paneShown: boolean
  onShowPane: () => void
  onControl: (cmd: 'pause' | 'resume' | 'stop') => void
}

/** The running task's status and controls, just above the composer. */
export function AgentStrip({ run, paneShown, onShowPane, onControl }: Props) {
  const last = run.steps[run.steps.length - 1]
  const working = isWorkingStatus(run.status)
  const detail =
    run.status === 'paused'
      ? 'The browser is yours. Click and type in it, then hand it back.'
      : run.status === 'waiting-user'
        ? (run.question ?? 'The agent needs you.')
        : (last?.desc ?? run.task)

  return (
    <div className="agent-strip" data-status={run.status} role="status">
      <span className="dot" data-pulse={working} />
      <div className="txt">
        <strong>{statusText(run)}</strong>
        <span className="sub" title={detail}>
          {detail}
        </span>
      </div>
      {!paneShown && (
        <button type="button" className="btn" onClick={onShowPane}>
          <Globe /> Show
        </button>
      )}
      {working && (
        <button
          type="button"
          className="btn"
          title="Pause the agent and use the browser yourself"
          onClick={() => {
            onControl('pause')
            onShowPane()
          }}
        >
          <Hand /> Take over
        </button>
      )}
      {(run.status === 'paused' || run.status === 'waiting-user') && (
        <button type="button" className="btn btn-primary" onClick={() => onControl('resume')}>
          <Play /> {run.status === 'paused' ? 'Resume' : 'Continue'}
        </button>
      )}
      <button type="button" className="btn" onClick={() => onControl('stop')}>
        <Square /> Stop
      </button>
    </div>
  )
}
