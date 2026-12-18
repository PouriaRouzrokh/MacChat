# Mac Chat

A private Mac chat app for local Ollama models (censored and uncensored), with a browser built into the window
and an agent that works it. The user can browse first, hand over a task on the open page, chat with the agent
while it works, and take over (for example, to log in). Personal tool first.
The repo is public on GitHub (PouriaRouzrokh/MacChat) and may become a web product later.

## Where work happens

Develop, test and build on Pouria's Mac in `~/Developer/MacChat`. Nothing here runs on the VPS.
Stack: Electron 45 + electron-vite 6 + React 19 + TypeScript, Node 22. Models run only in Ollama
(`http://127.0.0.1:11434`).

- `npm run dev` starts the app with hot reload. `npm run build` builds it. `npm start` runs the built app.
- `npm test` runs the unit tests (vitest). `npm run typecheck` checks types.
- `npm run capture -- [light|dark]` screenshots the built app with sample data (no model, runs hidden).
- `npm run tabs` checks opening and closing tabs and pop-ups through the UI (no model, runs hidden).
- `npm run chats` checks blank chats, the agent's questions with choices, and one task at a time, against a
  stand-in Ollama (`MACCHAT_OLLAMA_URL`, honoured only for an address on this Mac). No model, runs hidden.
- `npm run live -- [model]` is a live run against one real model; it refuses to start if a model is loaded.
- `npm run long -- [model]` is a long live task (grocery list, checkout, stop before paying), scored from the page.
- `npm run dist` packages `Mac Chat.app` (ad-hoc signed) into `dist.noindex/` (the suffix keeps Spotlight from listing a second copy).

## Hard safety rules (memory)

The Mac has 32 GB of unified memory. On 2026-12-16 it kernel-panicked because two ~17 GB models were loaded at
the same time (one in LM Studio, one in Ollama used by another Claude session). So:

- Never load a model while another one is resident. Check `curl -s 127.0.0.1:11434/api/ps` and wired memory (`vm_stat`) first. Don't use the `ollama` CLI for checks: when the server is down it opens the Ollama app, window and all.
  Other local programs (for example another Claude Code session) may use Ollama at the same time.
- Use Ollama only, never LM Studio. Don't restart Ollama while another session is using it.
- The app enforces this itself in `src/main/memory.ts`. Never weaken that check.
- Tests that need a model must reuse whatever model is already loaded, or wait until nothing is loaded.

## Public repo rules

No personal data in the repo: the user's name is a setting, and chats, screenshots, model files and logs live
in `~/Library/Application Support/Mac Chat/`, never in the tree. Test fixtures use made-up names.

## Architecture

- `src/main/`: Electron main process.
  - `index.ts`: window, IPC, menu, the `mcfile://` protocol for chat images, the quit flow.
  - `chat.ts`: conversations, streaming, regenerate and edit; each chat's browser (open, place over the
    pane, commands, close); browser tasks and messages to a running agent. One task at a time: a new chat
    or a message in another chat first offers to stop it (a native sheet). New chat reuses a blank chat.
  - `ollama.ts`: Ollama HTTP client.
  - `ollamaApp.ts`: starting the Ollama server headless (`ollama serve`, never the Ollama app and its window),
    quitting it, its one-model safety settings, who else uses it.
  - `memory.ts`: the memory guard.
  - `models.ts`: model catalog and load/unload lifecycle.
  - `store.ts`: chats on disk, real deletion, private chats in memory; blank chats (no messages, default
    title) left from earlier sessions are deleted at launch.
  - `settings.ts`: settings on disk and the system prompt.
  - `hf.ts`: adding models from the Ollama library or a Hugging Face GGUF repo.
  - `agent/browser.ts`: the agent's tabbed browser. Tabs are `WebContentsView`s placed over the pane, or
    parked in a hidden holder window at the same size. DevTools screenshots and input, pop-ups as tabs,
    telling the user's clicks from the agent's.
  - `agent/view.ts`: pure geometry for it: page zoom, screenshot clip, click mapping, address bar input.
  - `agent/loop.ts`: the step loop. No step limit; user messages and the agent's own notes stay in every
    prompt; pause, take-over, stop; loop detection by repeated screens. The agent writes in the chat (`say`)
    and asks (`ask_user`, with optional choices shown as buttons); it also stops to ask after repeated
    failed actions or going in circles.
  - `agent/prompt.ts`: agent instructions, the per-step prompt, reply parsing.
- `src/preload/`: the typed bridge (`window.mac`).
- `src/renderer/`: the React UI.
- `src/shared/`: types shared across processes.

## Design Context

Operate surface: a tool the user lives in daily. Familiar Mac layout first, character second.

### Direction: Lightbox

- **Thesis:** a private chat whose model can work a browser you can see. It refuses the generic AI-chat
  template: no centered hero prompt, gradient send button, purple accents or glass decoration.
- **Own world:** the radiology film viewbox. Cool graphite neutrals (never cream, never pure black) and one
  viewbox-cyan accent for primary actions, selection and the agent's active state. Amber is used only for
  "waiting for you". The system font (SF Pro) carries all UI. SF Mono is reserved for code. Tabular numerals
  are used for times and memory.
- **Story:** pick a model (badges show vision and uncensored), chat, open the Browser, go to a page, hand
  over a task, keep talking to the agent in the main composer, take over when a login is needed, resume.
- **First viewport:** a translucent sidebar (chats) on the left, the conversation column (max 46rem) in the
  middle, and the browser pane on the right while the chat has a browser or a task. A divider resizes the
  pane; Expand gives it the window (the chat keeps a narrow column). The running task's status and controls
  sit in a strip above the composer.
- **Signature:** the browser pane is a lit viewbox. The live page sits on a backlit surface that brightens
  while the agent acts. Browsing yourself, the page fills the pane at a readable zoom (75–125%); while a task
  is active the page takes the agent's 16:9–16:10, 1280-px layout and the steps run underneath. Reviewing a step shows its screenshot with a thin crosshair on the click, and the
  steps run underneath as a numbered film strip of thumbnails. The metaphor stays inside the pane.
- **Native view rule:** the live page is a native view drawn above all HTML. Anything the UI draws over the
  pane (sheets, dialogs, the divider drag) must take the page off screen first; the pane then shows a still.
