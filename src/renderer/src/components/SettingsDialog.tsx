import { DEFAULT_SYSTEM_PROMPT, type HFFile, type HFImportRequest, type MemoryStatus, type ModelInfo, type ProgressEvent, type Settings } from '@shared/types'
import { Boxes, Globe, MemoryStick, ShieldCheck, UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, gb, shortName } from '../lib'
import { Confirm, Sheet } from './Dialogs'
import { Badges } from './ModelPicker'

export type SettingsTab = 'general' | 'models' | 'memory' | 'agent' | 'privacy'

interface Props {
  open: boolean
  tab: SettingsTab
  setTab: (t: SettingsTab) => void
  onClose: () => void
  settings: Settings
  onChange: (patch: Partial<Settings>) => void
  models: ModelInfo[]
  refreshModels: () => void
  mem: MemoryStatus | null
  jobs: ProgressEvent[]
  onDeleteAllChats: () => void
}

const TABS: { id: SettingsTab; label: string; icon: typeof UserRound }[] = [
  { id: 'general', label: 'General', icon: UserRound },
  { id: 'models', label: 'Models', icon: Boxes },
  { id: 'memory', label: 'Memory', icon: MemoryStick },
  { id: 'agent', label: 'Browser agent', icon: Globe },
  { id: 'privacy', label: 'Privacy', icon: ShieldCheck }
]

export function SettingsDialog(p: Props) {
  return (
    <Sheet open={p.open} onClose={p.onClose} className="settings" label="Settings">
      <div className="settings-grid">
        <nav className="settings-nav" aria-label="Settings sections">
          {TABS.map((t) => (
            <button key={t.id} type="button" aria-current={p.tab === t.id} onClick={() => p.setTab(t.id)}>
              <t.icon /> {t.label}
            </button>
          ))}
        </nav>
        <section className="settings-body">
          {p.tab === 'general' && <General {...p} />}
          {p.tab === 'models' && <Models {...p} />}
          {p.tab === 'memory' && <Memory {...p} />}
          {p.tab === 'agent' && <Agent {...p} />}
          {p.tab === 'privacy' && <Privacy {...p} />}
        </section>
      </div>
      <div className="sheet-foot">
        <span className="grow">Changes save automatically.</span>
        <button type="button" className="btn btn-primary" onClick={p.onClose}>
          Done
        </button>
      </div>
    </Sheet>
  )
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <span className="switch">
      <input type="checkbox" role="switch" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span />
    </span>
  )
}

function General({ settings, onChange }: Props) {
  const [prompt, setPrompt] = useState(settings.systemPrompt)
  useEffect(() => setPrompt(settings.systemPrompt), [settings.systemPrompt])
  return (
    <>
      <h2>General</h2>
      <div className="field">
        <label htmlFor="name">Your name</label>
        <input id="name" type="text" defaultValue={settings.userName} placeholder="Used in the system prompt" onBlur={(e) => onChange({ userName: e.target.value.trim() })} />
        <p className="help">Stays on this Mac. Models address you by it, and it replaces {'{{name}}'} in the system prompt.</p>
      </div>
      <div className="field">
        <label htmlFor="sys">System prompt</label>
        <textarea id="sys" value={prompt} onChange={(e) => setPrompt(e.target.value)} onBlur={() => onChange({ systemPrompt: prompt })} spellCheck={false} />
        <p className="help">
          Sent to every model, censored or not, before each chat. The browser agent adds its own instructions after it.{' '}
          {prompt !== DEFAULT_SYSTEM_PROMPT && (
            <button type="button" className="btn btn-ghost" style={{ height: 22, padding: '0 6px' }} onClick={() => onChange({ systemPrompt: DEFAULT_SYSTEM_PROMPT })}>
              Restore the default
            </button>
          )}
        </p>
      </div>
      <div className="field">
        <span className="label">Appearance</span>
        <span className="segmented" role="group" aria-label="Appearance">
          {(['system', 'light', 'dark'] as const).map((t) => (
            <button key={t} type="button" aria-pressed={settings.theme === t} onClick={() => onChange({ theme: t })}>
              {t === 'system' ? 'Match Mac' : t === 'light' ? 'Light' : 'Dark'}
            </button>
          ))}
        </span>
      </div>
      <div className="field">
        <span className="label">Think before answering</span>
        <Switch label="Think before answering" checked={settings.thinking} onChange={(v) => onChange({ thinking: v })} />
        <p className="help">For models with the Thinking badge. Answers get slower but often better. You can switch it per message in the composer.</p>
      </div>
    </>
  )
}

function Models({ models, refreshModels, mem, jobs, settings }: Props) {
  const [lib, setLib] = useState('')
  const [repo, setRepo] = useState('')
  const [files, setFiles] = useState<HFFile[] | null>(null)
  const [hfError, setHfError] = useState<string | null>(null)
  const [pick, setPick] = useState('')
  const [proj, setProj] = useState('')
  const [name, setName] = useState('')
  const [format, setFormat] = useState<HFImportRequest['chatFormat']>('auto')
  const [keep, setKeep] = useState(false)
  const [toDelete, setToDelete] = useState<string | null>(null)
  const [libError, setLibError] = useState<string | null>(null)

  const findFiles = async () => {
    setHfError(null)
    setFiles(null)
    try {
      const r = repo.trim().replace(/^https?:\/\/huggingface\.co\//, '').replace(/\/$/, '')
      setRepo(r)
      const list = await api().models.hfFiles(r)
      if (!list.length) throw new Error('That repo has no GGUF files. Mac Chat imports GGUF models.')
      setFiles(list)
      const main = list.filter((f) => !f.isProjector)
      const preferred = main.find((f) => /q4_k_m/i.test(f.name)) ?? main.find((f) => /iq4|q4/i.test(f.name)) ?? main[0]
      setPick(preferred?.name ?? '')
      setProj(list.find((f) => f.isProjector)?.name ?? '')
      const base = r.split('/')[1].replace(/-GGUF$/i, '').toLowerCase()
      setName(`${base}:${(preferred?.name.match(/(i?q\d[\w]*)\.gguf$/i)?.[1] ?? 'latest').toLowerCase()}`)
      setFormat(await api().models.hfGuess(r))
    } catch (e) {
      setHfError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  const running = jobs.filter((j) => !j.done || j.error)

  return (
    <>
      <h2>Models</h2>
      <table className="model-table">
        <tbody>
          {models.map((m) => (
            <tr key={m.name}>
              <td>
                <div className="name">{shortName(m)}</div>
                <Badges model={m} mem={mem} />
              </td>
              <td className="num">{m.parameterSize}</td>
              <td className="num">{gb(m.sizeBytes)}</td>
              <td className="actions">
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: 10, color: 'var(--ink-2)' }} title="Mark as uncensored">
                  <input
                    type="checkbox"
                    checked={settings.modelFlags[m.name]?.uncensored ?? m.uncensored}
                    onChange={async (e) => {
                      await api().models.setFlag(m.name, e.target.checked)
                      refreshModels()
                    }}
                  />
                  Uncensored
                </label>
                <button type="button" className="btn btn-danger" onClick={() => setToDelete(m.name)}>
                  Delete
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {models.length === 0 && <p className="help">No models yet. Add one below.</p>}

      <h3>Add from the Ollama library</h3>
      <form
        className="inline-form"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!lib.trim()) return
          setLibError(null)
          try {
            await api().models.pull(lib.trim())
            setLib('')
            refreshModels()
          } catch (err) {
            setLibError((err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
          }
        }}
      >
        <input className="input" value={lib} onChange={(e) => setLib(e.target.value)} placeholder="Name from ollama.com, for example qwen3.8:27b or hf.co/owner/repo:Q4_K_M" aria-label="Ollama model name" />
        <button type="submit" className="btn btn-primary" disabled={!lib.trim()}>
          Add
        </button>
      </form>
      {libError && <p className="composer-error" style={{ margin: '8px 0 0' }}>{libError}</p>}

      <h3>Add from Hugging Face</h3>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault()
          void findFiles()
        }}
      >
        <input className="input" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/repo, for example huihui-ai/Huihui-Qwen3.8-27B-abliterated-GGUF" aria-label="Hugging Face repo" />
        <button type="submit" className="btn" disabled={!repo.trim()}>
          Find files
        </button>
      </form>
      {hfError && <p className="composer-error" style={{ margin: '8px 0 0' }}>{hfError}</p>}
      {files && (
        <div className="hf-grid">
          <label htmlFor="hf-file">Model file</label>
          <select id="hf-file" className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
            {files
              .filter((f) => !f.isProjector)
              .map((f) => (
                <option key={f.name} value={f.name}>
                  {f.name.split('/').pop()} ({gb(f.sizeBytes)})
                </option>
              ))}
          </select>
          <label htmlFor="hf-proj">Vision file</label>
          <select id="hf-proj" className="input" value={proj} onChange={(e) => setProj(e.target.value)}>
            <option value="">None (text only)</option>
            {files
              .filter((f) => f.isProjector)
              .map((f) => (
                <option key={f.name} value={f.name}>
                  {f.name.split('/').pop()} ({gb(f.sizeBytes)})
                </option>
              ))}
          </select>
          <p className="help">Pick the vision file (mmproj) so the model can see images and use the browser.</p>
          <label htmlFor="hf-name">Name in Ollama</label>
          <input id="hf-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
          <label htmlFor="hf-format">Chat format</label>
          <select id="hf-format" className="input" value={format} onChange={(e) => setFormat(e.target.value as HFImportRequest['chatFormat'])}>
            <option value="auto">Automatic (use the file’s own)</option>
            <option value="qwen3.8">Qwen 3.8</option>
            <option value="qwen3.5">Qwen 3.5 and 3.6 (also Holo3 and Holo4)</option>
          </select>
          <span />
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 400 }}>
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep the downloaded files after adding (uses twice the disk space)
          </label>
          <span />
          <div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!pick || !name.trim()}
              onClick={async () => {
                try {
                  await api().models.importHF({ repo, file: pick, projector: proj || undefined, name: name.trim(), chatFormat: format, keepSourceFiles: keep })
                  setFiles(null)
                  setRepo('')
                  refreshModels()
                } catch (err) {
                  setHfError((err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
                }
              }}
            >
              Download and add
            </button>
          </div>
        </div>
      )}

      {running.length > 0 && (
        <div className="jobs">
          {running.map((j) => (
            <div className="job" key={j.id} data-error={!!j.error}>
              <span className="what">{j.label}</span>
              {!j.done && (
                <button type="button" className="btn btn-ghost" onClick={() => api().models.cancelJob(j.id)}>
                  Cancel
                </button>
              )}
              <span className="status">
                {j.error ?? j.status}
                {j.total ? `  ${gb(j.completed ?? 0)} of ${gb(j.total)}` : ''}
              </span>
              {!j.done && j.total ? <meter min={0} max={j.total} value={j.completed ?? 0} /> : null}
            </div>
          ))}
        </div>
      )}

      <Confirm
        open={!!toDelete}
        title={`Delete ${toDelete ? shortName(toDelete) : ''}?`}
        confirmLabel="Delete model"
        danger
        onCancel={() => setToDelete(null)}
        onConfirm={async () => {
          const n = toDelete!
          setToDelete(null)
          await api().models.delete(n)
          refreshModels()
        }}
      >
        <p>This removes the model from Ollama and frees its disk space. Getting it back means downloading it again.</p>
      </Confirm>
    </>
  )
}

function Memory({ settings, onChange, mem }: Props) {
  const [warn, setWarn] = useState<string | null>(null)
  return (
    <>
      <h2>Memory</h2>
      {mem && (
        <div className="field">
          <span className="label">Locked memory</span>
          <div className="meter-row">
            <meter min={0} max={mem.totalBytes} low={mem.totalBytes * 0.6} high={mem.totalBytes - 6 * 1024 ** 3} optimum={0} value={mem.wiredBytes} />
            <span className="num">
              {gb(mem.wiredBytes)} of {gb(mem.totalBytes)}
            </span>
          </div>
          <p className="help">Model weights are locked in memory and macOS can’t move them to disk. Mac Chat refuses any load that would leave less than 6 GB for the system, and it never stacks a second model on top of another.</p>
        </div>
      )}
      <OllamaControls settings={settings} onChange={onChange} mem={mem} />
      <div className="field">
        <span className="label">In memory now</span>
        <div>
          {!mem?.loaded.length && <p className="help" style={{ margin: '5px 0' }}>Nothing.</p>}
          {mem?.loaded.map((m) => (
            <div key={m.name} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0' }}>
              <b style={{ flex: 1 }}>{shortName(m.name)}</b>
              <span className="num">{gb(m.sizeBytes)}</span>
              <span className="help" style={{ margin: 0 }}>{m.ownedByApp ? 'Loaded by Mac Chat' : 'Loaded by another program'}</span>
              <button type="button" className="btn" onClick={() => (m.ownedByApp ? api().models.unload(m.name) : setWarn(m.name))}>
                Unload
              </button>
            </div>
          ))}
        </div>
      </div>
      <div className="field">
        <label htmlFor="ka">Unload after</label>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input id="ka" type="number" min={1} max={240} defaultValue={settings.keepAliveMinutes} onBlur={(e) => onChange({ keepAliveMinutes: Math.max(1, Math.min(240, Number(e.target.value) || 10)) })} />
          minutes without use
        </span>
        <p className="help">Mac Chat also unloads its model when you switch models or quit.</p>
      </div>
      <div className="field">
        <label htmlFor="ctx">Context length</label>
        <select id="ctx" value={settings.contextLength} onChange={(e) => onChange({ contextLength: Number(e.target.value) })}>
          {[8192, 16384, 32768, 65536].map((n) => (
            <option key={n} value={n}>
              {n / 1024}K tokens
            </option>
          ))}
        </select>
        <p className="help">How much of the conversation the model can see at once. Longer uses more memory. 16K suits most chats and the browser agent.</p>
      </div>
      <Confirm
        open={!!warn}
        title="Unload a model another program is using?"
        confirmLabel="Unload anyway"
        danger
        onCancel={() => setWarn(null)}
        onConfirm={async () => {
          const n = warn!
          setWarn(null)
          await api().models.unload(n)
        }}
      >
        <p>{warn} was loaded by something else on this Mac, such as another Claude session. Unloading it interrupts that work; it reloads the next time it’s used.</p>
      </Confirm>
    </>
  )
}

function OllamaControls({ settings, onChange, mem }: Pick<Props, 'settings' | 'onChange' | 'mem'>) {
  const o = settings.ollama
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <div className="field">
        <span className="label">Start Ollama with Mac Chat</span>
        <Switch label="Start Ollama with Mac Chat" checked={o.startWithApp} onChange={(v) => onChange({ ollama: { ...o, startWithApp: v } })} />
        <p className="help">If Ollama isn’t running when Mac Chat opens, Mac Chat starts it.</p>
      </div>
      <div className="field">
        <span className="label">One model at a time</span>
        <div>
          <Switch label="Start Ollama with one model at a time" checked={o.safeSettings} onChange={(v) => onChange({ ollama: { ...o, safeSettings: v } })} />
          {mem?.singleModel === false && (
            <div style={{ marginTop: 8 }}>
              <p style={{ margin: '0 0 8px', color: 'var(--amber)', lineHeight: 1.5 }}>The Ollama running now was started without it.</p>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  const r = await api().ollama.restartSafely()
                  setMsg(r.message)
                  setBusy(false)
                }}
              >
                {busy ? 'Restarting Ollama…' : 'Restart Ollama with it'}
              </button>
            </div>
          )}
          {mem?.singleModel === true && <p className="help" style={{ margin: '6px 0 0' }}>On now: Ollama keeps one model in memory and answers one request at a time, whoever asks.</p>}
          {msg && <p className="help" style={{ margin: '6px 0 0' }}>{msg}</p>}
        </div>
        <p className="help">When Mac Chat starts Ollama, it asks Ollama to keep one model in memory and handle one request at a time, so two programs can never stack models. Restarting is refused while anything is using Ollama.</p>
      </div>
      <div className="field">
        <span className="label">When Mac Chat quits</span>
        <span className="segmented" role="group" aria-label="When Mac Chat quits">
          {(
            [
              ['ask', 'Ask me'],
              ['always', 'Quit Ollama'],
              ['never', 'Leave it running']
            ] as const
          ).map(([v, label]) => (
            <button key={v} type="button" aria-pressed={o.onQuit === v} onClick={() => onChange({ ollama: { ...o, onQuit: v } })}>
              {label}
            </button>
          ))}
        </span>
        <p className="help">Mac Chat always unloads its own model when it quits. Even set to Quit Ollama, it asks first if another program is using Ollama at that moment.</p>
      </div>
    </>
  )
}

function Agent({ settings, onChange }: Props) {
  const [cleared, setCleared] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const a = settings.agent
  return (
    <>
      <h2>Browser agent</h2>
      <div className="field">
        <label htmlFor="start">Start page</label>
        <input id="start" type="url" defaultValue={a.startUrl} onBlur={(e) => onChange({ agent: { ...a, startUrl: e.target.value.trim() || 'https://duckduckgo.com' } })} />
        <p className="help">Where a new browser task begins, unless you give a start page in the composer.</p>
      </div>
      <div className="field">
        <label htmlFor="steps">Step limit</label>
        <input id="steps" type="number" min={5} max={200} defaultValue={a.maxSteps} onBlur={(e) => onChange({ agent: { ...a, maxSteps: Math.max(5, Math.min(200, Number(e.target.value) || 40)) } })} />
        <p className="help">The agent stops after this many actions. Each step takes about 15–25 seconds with a 27B model on this Mac.</p>
      </div>
      <div className="field">
        <span className="label">Ask before paying</span>
        <Switch label="Ask before paying" checked={a.askBeforePurchases} onChange={(v) => onChange({ agent: { ...a, askBeforePurchases: v } })} />
        <p className="help">The agent stops and asks you before it places an order, pays or sends money.</p>
      </div>
      <div className="field">
        <span className="label">Show the browser window</span>
        <Switch label="Show the browser window when a task starts" checked={a.showWindowOnStart} onChange={(v) => onChange({ agent: { ...a, showWindowOnStart: v } })} />
        <p className="help">Off: the agent works out of sight and you watch it in the panel. You can open the window any time, and it opens by itself when the agent needs you.</p>
      </div>
      <div className="field">
        <span className="label">Saved logins</span>
        <div>
          <button type="button" className="btn btn-danger" onClick={() => setConfirm(true)}>
            Sign out everywhere
          </button>
          {cleared && <span className="help" style={{ marginLeft: 10 }}>Done. The agent’s browser has no saved logins now.</span>}
        </div>
        <p className="help">The agent’s browser keeps its own logins, separate from Chrome and Safari, so you sign in once. This clears all of them.</p>
      </div>
      <Confirm
        open={confirm}
        title="Sign the agent out everywhere?"
        confirmLabel="Clear logins and cookies"
        danger
        onCancel={() => setConfirm(false)}
        onConfirm={async () => {
          setConfirm(false)
          await api().agent.clearProfile()
          setCleared(true)
        }}
      >
        <p>This deletes every cookie and saved login in the agent’s browser. Your own browsers aren’t affected.</p>
      </Confirm>
    </>
  )
}

function Privacy({ onDeleteAllChats }: Props) {
  const [info, setInfo] = useState<{ dataPath: string; version: string } | null>(null)
  const [confirm, setConfirm] = useState(false)
  useEffect(() => {
    void api().app.info().then(setInfo)
  }, [])
  return (
    <>
      <h2>Privacy</h2>
      <div className="field">
        <span className="label">Where things stay</span>
        <div>
          <p style={{ margin: '5px 0 8px', lineHeight: 1.5 }}>
            Mac Chat talks only to Ollama on this Mac. Chats, pasted images and the agent’s screenshots are saved here, and the folder is excluded from Time Machine:
          </p>
          <code style={{ fontSize: 12, userSelect: 'text' }}>{info?.dataPath}</code>
          <div style={{ marginTop: 8 }}>
            <button type="button" className="btn" onClick={() => api().app.openDataFolder()}>
              Show in Finder
            </button>
          </div>
        </div>
      </div>
      <div className="field">
        <span className="label">Private chats</span>
        <p style={{ margin: '5px 0', lineHeight: 1.5 }}>Start one with ⌘⇧N. Nothing in it is written to disk, its browser forgets every login, and it’s gone when you delete it or quit.</p>
      </div>
      <div className="field">
        <span className="label">Delete everything</span>
        <div>
          <button type="button" className="btn btn-danger" onClick={() => setConfirm(true)}>
            Delete all chats
          </button>
        </div>
        <p className="help">Removes every chat with its images and screenshots from disk.</p>
      </div>
      <Confirm
        open={confirm}
        title="Delete all chats?"
        confirmLabel="Delete all chats"
        danger
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false)
          onDeleteAllChats()
        }}
      >
        <p>Every chat, image and screenshot is removed from this Mac. This can’t be undone.</p>
      </Confirm>
    </>
  )
}
