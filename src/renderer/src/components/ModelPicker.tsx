import type { MemoryStatus, ModelInfo } from '@shared/types'
import { Brain, ChevronDown, Eye, LockOpen, Wrench } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { gb, modelLoadState, shortName } from '../lib'

export function Badges({ model, mem }: { model: ModelInfo; mem?: MemoryStatus | null }) {
  const state = mem ? modelLoadState(model.name, mem) : 'idle'
  return (
    <span className="badges">
      {state === 'live' && <span className="badge" data-kind="live">In memory</span>}
      {state === 'foreign' && <span className="badge" data-kind="foreign">In use elsewhere</span>}
      {model.uncensored && (
        <span className="badge" data-kind="uncensored">
          <LockOpen /> Uncensored
        </span>
      )}
      {model.capabilities.includes('vision') && (
        <span className="badge">
          <Eye /> Vision
        </span>
      )}
      {model.capabilities.includes('thinking') && (
        <span className="badge">
          <Brain /> Thinking
        </span>
      )}
      {model.capabilities.includes('tools') && (
        <span className="badge">
          <Wrench /> Tools
        </span>
      )}
    </span>
  )
}

interface Props {
  models: ModelInfo[]
  value?: string
  mem: MemoryStatus | null
  onOpen?: () => void
  onChange: (name: string) => void
  onManage: () => void
}

const MENU_W = 400
const EDGE = 8

export function ModelPicker({ models, value, mem, onOpen, onChange, onManage }: Props) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ top: 0, left: 0 })
  const current = models.find((m) => m.name === value)
  const live = modelLoadState(value, mem) === 'live'

  useLayoutEffect(() => {
    if (!open || !btn.current) return
    // Right-aligned under the button, but never past either edge of the window (the chat column can be narrow).
    const r = btn.current.getBoundingClientRect()
    const width = Math.min(MENU_W, window.innerWidth - 2 * EDGE)
    setPos({ top: r.bottom + 6, left: Math.max(EDGE, Math.min(r.right - width, window.innerWidth - width - EDGE)) })
    menu.current?.querySelector<HTMLButtonElement>('[aria-selected="true"], .model-option')?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        btn.current?.focus()
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>('.model-option') ?? [])]
        const i = items.indexOf(document.activeElement as HTMLButtonElement)
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
      }
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', key)
    }
  }, [open])

  const sorted = [...models].sort((a, b) => a.name.localeCompare(b.name))
  return (
    <>
      <button ref={btn} type="button" className="model-btn" aria-haspopup="listbox" aria-expanded={open} onClick={() => {
          if (!open) onOpen?.()
          setOpen((o) => !o)
        }}>
        {live && <span className="live" title="In memory" />}
        <span className="name">{current ? shortName(current) : value ? shortName(value) : 'Choose a model'}</span>
        <ChevronDown />
      </button>
      {open &&
        createPortal(
        <div ref={menu} className="popover model-menu" role="listbox" aria-label="Models" style={{ top: pos.top, left: pos.left }}>
          {sorted.length === 0 && <p className="agent-empty">{mem && !mem.ollamaUp ? 'Ollama isn’t running. Start it from the welcome screen, or open the Ollama app.' : 'No models in Ollama yet. Add one in Settings.'}</p>}
          {sorted.map((m) => (
            <button
              key={m.name}
              type="button"
              role="option"
              aria-selected={m.name === value}
              className="model-option"
              onClick={() => {
                onChange(m.name)
                setOpen(false)
              }}
            >
              <span className="name">{shortName(m)}</span>
              <span className="size">{gb(m.sizeBytes)}</span>
              <Badges model={m} mem={mem} />
            </button>
          ))}
          <div className="menu-foot">
            <span>Models run in Ollama on this Mac</span>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setOpen(false)
                onManage()
              }}
            >
              Manage models
            </button>
          </div>
        </div>,
          document.body
        )}
    </>
  )
}
