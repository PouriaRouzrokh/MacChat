import type { ChatSummary, MemoryStatus } from '@shared/types'
import { Globe, Lock, Search, Settings, SquarePen } from 'lucide-react'
import { forwardRef, useMemo, useState } from 'react'
import { api, gb, groupByDate, shortName } from '../lib'

interface Props {
  chats: ChatSummary[]
  activeId: string | null
  mem: MemoryStatus | null
  onSelect: (id: string) => void
  onNew: () => void
  onRename: (id: string, title: string) => void
  onContext: (id: string) => void
  renamingId: string | null
  setRenamingId: (id: string | null) => void
  onSettings: () => void
  onUnload: (name: string) => void
}

export const Sidebar = forwardRef<HTMLInputElement, Props>(function Sidebar(p, searchRef) {
  const [q, setQ] = useState('')
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase()
    return t ? p.chats.filter((c) => c.title.toLowerCase().includes(t)) : p.chats
  }, [p.chats, q])
  const groups = groupByDate(filtered)

  return (
    <aside className="sidebar" aria-label="Chats">
      <div className="sidebar-bar drag">
        <button type="button" className="icon-btn" title="New chat (⌘N)" aria-label="New chat" onClick={p.onNew}>
          <SquarePen />
        </button>
      </div>
      <div className="search">
        <Search />
        <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" aria-label="Search chats" />
      </div>
      <nav className="chat-list">
        {p.chats.length === 0 && <p className="sidebar-empty">Your chats will appear here. They stay on this Mac until you delete them.</p>}
        {p.chats.length > 0 && filtered.length === 0 && <p className="sidebar-empty">No chat titles match “{q}”.</p>}
        {groups.map((g) => (
          <div className="group" key={g.label}>
            <h3 className="group-label">{g.label}</h3>
            {g.items.map((c) =>
              p.renamingId === c.id ? (
                <div className="chat-row" key={c.id}>
                  <input
                    autoFocus
                    defaultValue={c.title}
                    aria-label="Chat name"
                    onBlur={(e) => {
                      p.onRename(c.id, e.target.value)
                      p.setRenamingId(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                      if (e.key === 'Escape') p.setRenamingId(null)
                    }}
                  />
                </div>
              ) : (
                <button
                  key={c.id}
                  type="button"
                  className="chat-row"
                  aria-current={c.id === p.activeId}
                  onClick={() => p.onSelect(c.id)}
                  onDoubleClick={() => p.setRenamingId(c.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    p.onContext(c.id)
                  }}
                >
                  <span className="chat-title">{c.title}</span>
                  <span className="chat-flags">
                    {c.hasAgent && <Globe aria-label="Has a browser task" />}
                    {c.private && <Lock aria-label="Private chat" />}
                  </span>
                </button>
              )
            )}
          </div>
        ))}
      </nav>
      <footer className="sidebar-foot">
        <MemoryChip mem={p.mem} onUnload={p.onUnload} />
        <button type="button" className="icon-btn" title="Settings (⌘,)" aria-label="Settings" onClick={p.onSettings}>
          <Settings />
        </button>
      </footer>
    </aside>
  )
})

function MemoryChip({ mem, onUnload }: { mem: MemoryStatus | null; onUnload: (name: string) => void }) {
  if (!mem) return <div className="memory-chip" />
  if (!mem.ollamaUp)
    return (
      <div className="memory-chip" data-state="down">
        <span className="dot" />
        <span className="label">
          <b>Ollama isn’t running</b>
          <span>Your models need it</span>
        </span>
        <button type="button" className="btn btn-ghost" onClick={() => void api().ollama.start()}>
          Start
        </button>
      </div>
    )
  const mine = mem.loaded.find((m) => m.ownedByApp)
  const other = mem.loaded.find((m) => !m.ownedByApp)
  const shown = mine ?? other
  const used = `${gb(mem.wiredBytes)} of ${gb(mem.totalBytes)} locked${mem.singleModel === false ? '. Ollama’s one-model setting is off (see Settings → Memory)' : ''}`
  if (!shown)
    return (
      <div className="memory-chip" data-state="idle" title={used}>
        <span className="dot" />
        <span className="label">
          <b>No model in memory</b>
          <span>{used}</span>
        </span>
      </div>
    )
  return (
    <div className="memory-chip" data-state={mine ? 'loaded' : 'foreign'} title={used}>
      <span className="dot" />
      <span className="label">
        <b>{shortName(shown.name)}</b>
        <span>{mine ? `In memory, ${gb(shown.sizeBytes)}` : `Loaded by another program, ${gb(shown.sizeBytes)}`}</span>
      </span>
      {mine && (
        <button type="button" className="btn btn-ghost" onClick={() => onUnload(mine.name)}>
          Unload
        </button>
      )}
    </div>
  )
}
