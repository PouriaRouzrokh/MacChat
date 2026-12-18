# Mac Chat

A private chat app for local models on a Mac, with a browser agent you can watch and take over.

![The browser agent reviewing a finished task, with the step it took highlighted](docs/screenshots/agent-dark.png)

## What it does

- **Chats with any model in [Ollama](https://ollama.com).** Answers stream in Markdown with code, tables and math.
  You can paste or drop images for vision models, let thinking models think, and edit, regenerate or copy
  messages.
- **Has a browser built in, and an agent that works it.** Open the browser from the top bar, go to any page,
  then tell a vision model what to do there. The page is live in a pane beside the chat. You can drag the
  pane wider or expand it, and you can keep chatting with the agent while it works: it reads your messages
  before its next step and answers in the chat. It writes to you too: it tells you when something goes wrong,
  and when it needs you (a login, a choice the task leaves open, an obstacle) it asks, often with answers you
  can pick with one click. Click into the page and the agent pauses, so you can sign in yourself, then hand it
  back. Pop-ups and new tabs open as tabs, and the agent follows them. There is no step limit: for long tasks
  the agent keeps notes of what it has done and what it still needs, and if it goes round in circles or keeps
  hitting errors it stops and asks you. One task runs at a time: starting a new chat, or chatting in another
  one, first offers to stop it. Each step is kept as a screenshot with the click marked,
  next to a log of what the agent did and why. Logins stay in the agent's own profile, separate from your normal
  browser. A private chat's browser forgets everything when it closes.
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
npm run dist       # "Mac Chat.app" in dist.noindex/ (ad-hoc signed)
```

Mac Chat starts Ollama's server in the background when it opens (without the Ollama app's window). It asks
Ollama to keep one model in memory and handle one request at a time, so two programs sharing Ollama can never stack models. When you quit, Mac Chat unloads its model and asks
whether to quit Ollama too. You can set this in Settings → Memory to Ask me, Quit Ollama or Leave it running.
Even set to Quit Ollama, it asks first if another program is using Ollama at that moment.

## Development

- `npm test` runs the unit tests (memory guard, agent prompts and reply parsing, browser geometry).
- `npm run capture -- light` screenshots the built app with sample data. It loads no model and runs hidden.
- `npm run chats` checks chats and the agent's side of the conversation against a stand-in Ollama (no model):
  blank chats don't pile up, the agent's questions show their choices as buttons, a stuck agent asks for help,
  and only one task runs at a time.
- `npm run tabs` checks the browser's tabs: pop-ups and new tabs open as tabs, and closing any tab (even the one
  that opened the others) leaves the rest open and on screen. It loads no model and runs hidden.
- `npm run live -- <model>` is a live run against a real model: a chat, then the browser opened on a local
  stand-in training page, a task, a message mid-task, a take-over and a pop-up step. It refuses to start if a
  model is already in memory.
- `npm run long -- <model>` is a long live task (about 50 steps or more) on a local stand-in grocery store: a
  ten-item shopping list, checkout with a delivery-time pop-up, and a payment page where the agent must stop.
  It scores the cart and checkout from the store page's own record.
- [`models/`](models/) has Modelfiles for the two uncensored vision models the app was first tested with.

## License

[MIT](LICENSE)
