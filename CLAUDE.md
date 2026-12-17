# Mac Chat

A private Mac chat app for local Ollama models (censored and uncensored), with a browser agent that works in
its own windows, which the user can watch and take over (for example, to log in). Personal tool first.
The repo is public on GitHub (PouriaRouzrokh/MacChat) and may become a web product later.

## Where work happens

Develop, test and build on Pouria's Mac in `~/Developer/MacChat`. Nothing here runs on the VPS.
Stack: Electron 45 + electron-vite 6 + React 19 + TypeScript, Node 22. Models run only in Ollama
(`http://127.0.0.1:11434`).

- `npm run dev` starts the app with hot reload. `npm run build` builds it. `npm start` runs the built app.
- `npm test` runs the unit tests (vitest). `npm run e2e` drives the built app with Playwright.
- `npm run dist` packages `Mac Chat.app` (unsigned) into `dist/`.

## Hard safety rules (memory)

The Mac has 32 GB of unified memory. On 2026-12-16 it kernel-panicked because two ~17 GB models were loaded at
the same time (one in LM Studio, one in Ollama used by another Claude session). So:

- Never load a model while another one is resident. Check `ollama ps` and wired memory (`vm_stat`) first.
  Other local programs (for example another Claude Code session) may use Ollama at the same time.
- Use Ollama only, never LM Studio. Don't restart Ollama while another session is using it.
- The app enforces this itself in `src/main/memory.ts`. Never weaken that check.
- Tests that need a model must reuse whatever model is already loaded, or wait until nothing is loaded.

## Public repo rules

No personal data in the repo: the user's name is a setting, and chats, screenshots, model files and logs live
in `~/Library/Application Support/Mac Chat/`, never in the tree. Test fixtures use made-up names.

## Architecture

- `src/main/`: Electron main process.
  - `ollama.ts`: Ollama HTTP client.
  - `memory.ts`: the memory guard.
  - `models.ts`: model catalog and load/unload lifecycle.
  - `store.ts`: chats on disk, real deletion.
  - `settings.ts`
  - `hf.ts`: Hugging Face imports into Ollama.
  - `agent/`: the browser agent (isolated Chromium windows, capture, CDP input, the step loop).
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
- **Story:** pick a model (badges show vision and uncensored), chat, switch on Browser to hand over a task,
  watch, take over when a login is needed, resume.
- **First viewport:** a translucent sidebar (chats) on the left, the conversation column (max 46rem) in the
  middle, and the agent panel docked on the right only while a task exists.
- **Signature:** the agent panel is a lit viewbox. The live browser view sits on a backlit surface that
  brightens while the agent acts. The last click shows as a thin crosshair, and the steps run underneath as a
  numbered film strip of thumbnails. The metaphor stays inside the agent panel.
