import type { ModelInfo, SendRequest } from '@shared/types'
import { ArrowUp, Brain, Globe, Paperclip, Square, X } from 'lucide-react'
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { readImage, shortName } from '../lib'

type Img = { name: string; mime: string; base64: string; url: string }

interface Props {
  model?: ModelInfo
  busy: boolean
  isPrivate: boolean
  agentRunning: boolean
  defaultStartUrl: string
  thinkingDefault: boolean
  onSend: (req: SendRequest) => Promise<void>
  onStop: () => void
  focusKey: string | null
}

const MAX_IMAGES = 8

export function Composer({ model, busy, isPrivate, agentRunning, defaultStartUrl, thinkingDefault, onSend, onStop, focusKey }: Props) {
  const [text, setText] = useState('')
  const [images, setImages] = useState<Img[]>([])
  const [agentOn, setAgentOn] = useState(false)
  const [startUrl, setStartUrl] = useState('')
  const [profile, setProfile] = useState<'shared' | 'private'>('shared')
  const [thinking, setThinking] = useState(thinkingDefault)
  const [drop, setDrop] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)

  const vision = !!model?.capabilities.includes('vision')
  const canThink = !!model?.capabilities.includes('thinking')

  useEffect(() => {
    ta.current?.focus()
  }, [focusKey])
  useEffect(() => setThinking(thinkingDefault), [thinkingDefault])

  const addFiles = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith('image/'))
    if (!imgs.length) return
    if (!vision) {
      setError(`${shortName(model)} can’t see images. Pick a model with the Vision badge.`)
      return
    }
    const room = MAX_IMAGES - images.length
    const read = await Promise.all(imgs.slice(0, room).map(readImage))
    setImages((cur) => [...cur, ...read])
    setError(null)
  }

  const onPaste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter((f): f is File => !!f)
    if (files.some((f) => f.type.startsWith('image/'))) {
      e.preventDefault()
      void addFiles(files)
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDrop(false)
    void addFiles([...e.dataTransfer.files])
  }

  const submit = async () => {
    if (busy) return
    const t = text.trim()
    if (!t && !images.length) return
    if (!model) {
      setError('Choose a model at the top right first.')
      return
    }
    if (agentOn && !vision) {
      setError(`The browser agent needs to see the page. Pick a model with the Vision badge instead of ${shortName(model)}.`)
      return
    }
    if (agentOn && !t) {
      setError('Describe the task for the browser agent.')
      return
    }
    const req: SendRequest = {
      text: t,
      images: images.map(({ name, mime, base64 }) => ({ name, mime, base64 })),
      thinking: canThink && thinking,
      agent: agentOn ? { startUrl: startUrl.trim() || undefined, profile: isPrivate ? 'private' : profile } : undefined
    }
    setText('')
    setImages([])
    setError(null)
    try {
      await onSend(req)
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      setText(t)
    }
  }

  const placeholder = agentOn ? 'Describe what the agent should do in the browser…' : model ? `Message ${shortName(model)}` : 'Choose a model to start'

  return (
    <div>
      <form
        className="composer"
        data-agent={agentOn ? 'on' : 'off'}
        data-drop={drop ? 'on' : 'off'}
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        onDragOver={(e) => {
          e.preventDefault()
          setDrop(true)
        }}
        onDragLeave={() => setDrop(false)}
        onDrop={onDrop}
      >
        {agentOn && (
          <div className="agent-bar">
            <Globe />
            <span>Browser task</span>
            <input value={startUrl} onChange={(e) => setStartUrl(e.target.value)} placeholder={`Start page, or leave empty for ${defaultStartUrl.replace(/^https?:\/\//, '')}`} aria-label="Start page" />
            {!isPrivate && (
              <select value={profile} onChange={(e) => setProfile(e.target.value as 'shared' | 'private')} aria-label="Browser profile" title="Saved logins stay in the shared profile. A private profile forgets everything when the task ends.">
                <option value="shared">Keep logins</option>
                <option value="private">Forget after</option>
              </select>
            )}
          </div>
        )}
        {images.length > 0 && (
          <div className="attachments">
            {images.map((im, i) => (
              <figure className="thumb" key={i}>
                <img src={im.url} alt={im.name} />
                <button type="button" aria-label={`Remove ${im.name}`} onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))}>
                  <X />
                </button>
              </figure>
            ))}
          </div>
        )}
        <textarea
          ref={ta}
          className="prompt"
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label="Message"
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
        />
        {error && <p className="composer-error" role="alert">{error}</p>}
        <div className="composer-bar">
          <button type="button" className="tool" aria-label="Attach images" title={vision ? 'Attach images (or paste them)' : 'This model can’t see images'} disabled={!vision} onClick={() => file.current?.click()}>
            <Paperclip />
          </button>
          <input
            ref={file}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              void addFiles([...(e.target.files ?? [])])
              e.target.value = ''
            }}
          />
          <button type="button" className="tool" aria-pressed={agentOn} disabled={agentRunning && !agentOn} onClick={() => setAgentOn((v) => !v)} title="Hand this message to the browser agent">
            <Globe /> Browser
          </button>
          {canThink && !agentOn && (
            <button type="button" className="tool" aria-pressed={thinking} onClick={() => setThinking((v) => !v)} title="Let the model think before answering (slower)">
              <Brain /> Think
            </button>
          )}
          <span className="spacer" />
          {busy ? (
            <button type="button" className="send" data-mode="stop" aria-label="Stop" title="Stop" onClick={onStop}>
              <Square fill="currentColor" />
            </button>
          ) : (
            <button type="submit" className="send" aria-label="Send" title="Send (Return)" disabled={!text.trim() && !images.length}>
              <ArrowUp />
            </button>
          )}
        </div>
      </form>
      <p className="composer-note">
        {isPrivate ? 'Private chat: nothing is saved, and it disappears when you delete it or quit.' : 'Runs on this Mac. Chats stay here until you delete them.'}
      </p>
    </div>
  )
}
