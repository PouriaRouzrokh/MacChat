# Mac Chat

A private chat app for local models on a Mac, with a browser agent you can watch and take over.

![The browser agent reviewing a finished task, with the step it took highlighted](docs/screenshots/agent-dark.png)

## What it does

- **Chats with any model in [Ollama](https://ollama.com).** Answers stream in Markdown with code, tables and math.
  You can paste or drop images for vision models, let thinking models think, and edit, regenerate or copy
  messages.
- **Hands browser tasks to a vision model.** The agent works in its own Chromium windows, separate from your
  normal browser, and you watch it live in a side panel. Each step is kept as a screenshot with the click
  marked. When a site needs a login, the agent stops and asks; you sign in yourself and it carries on. Logins
  stay in the agent's own profile for later tasks. A private profile forgets everything when the task ends.
- **Keeps censored and uncensored models side by side.** Every model gets the same system prompt, which you can
  edit. Models are badged for vision, thinking and uncensored.
- **Adds models from inside the app**, from the Ollama library or from any GGUF repo on Hugging Face, including
  the vision file.
- **Guards memory.** Model weights are locked in memory and can't be swapped out, so the app never loads a
  model on top of another one and refuses loads that would starve macOS. It unloads its model when you switch
  models or quit.
- **Stays on your Mac.** The app talks only to Ollama on your machine. Chats live in
  `~/Library/Application Support/Mac Chat/`, which is excluded from Time Machine. Deleting a chat removes it
  from disk. Private chats are never written to disk at all.

![A chat with a table, math and code](docs/screenshots/chat-light.png)

## Requirements

- macOS on Apple silicon, with enough memory for your models. A 27B model at 4-bit needs about 18 GB.
- Ollama running locally.
- A vision model for the browser agent, for example `qwen3.8:27b`.
- Node 22 to build.

## Run it

```sh
npm install
npm run dev        # development, with hot reload
npm run build && npm start
npm run dist       # unsigned "Mac Chat.app" in dist/
```

Mac Chat starts Ollama when it opens. It asks Ollama to keep one model in memory and handle one request at a
time, so two programs sharing Ollama can never stack models. When you quit, Mac Chat unloads its model and asks
whether to quit Ollama too. You can set this in Settings → Memory to Ask me, Quit Ollama or Leave it running.
Even set to Quit Ollama, it asks first if another program is using Ollama at that moment.

## Development

- `npm test` runs the unit tests (memory guard, agent reply parsing).
- `node --experimental-strip-types tests/e2e/capture.ts light` screenshots the built app with sample data. It
  loads no model and runs hidden.
- `node --experimental-strip-types tests/e2e/live.ts <model>` is a live run against a real model: a chat, then a
  browser task on a local stand-in training page. It refuses to start if a model is already in memory.
- [`models/`](models/) has Modelfiles for the two uncensored vision models the app was first tested with.

## License

[MIT](LICENSE)
