# Model recipes

The easiest way to add a model is inside Mac Chat: **Settings → Models → Add from Hugging Face**. Give it a GGUF
repo, pick the model file and its vision file (mmproj), and the app downloads both and adds them to Ollama.

These two Modelfiles document the uncensored vision models Mac Chat was first tested with, for adding them by hand:

| Modelfile | Base | Size | Chat format |
|---|---|---|---|
| `qwen3.8-uncensored-27b.Modelfile` | Qwen3.8-27B, abliterated by huihui-ai | 16.6 GB + 0.9 GB vision | `RENDERER qwen3.8` |
| `holo4-uncensored-35b-a3b.Modelfile` | H Company Holo4-35B-A3B (computer-use model), Heretic abliteration | 17.3 GB + 0.9 GB vision | `RENDERER qwen3.5` |

Download the two files named at the top of a Modelfile into this folder, then run, for example:

```sh
ollama create qwen3.8-uncensored:27b -f models/qwen3.8-uncensored-27b.Modelfile
```

Model files (`*.gguf`) are ignored by git.
