# Read it in my voice

A web page that learns a voice from one spoken sentence and reads any text aloud in it. It runs
[NeuTTS Mini 1](https://huggingface.co/neuphonic/neutts-mini-1) entirely in the visitor's browser, phones included:
there is no server, and recordings never leave the device.

`docs/` is the whole site: static files that any host with HTTPS can serve, such as GitHub Pages.

## How it works

- **Engine.** `engine/` compiles Neuphonic's C++ runtime to WebAssembly with SIMD and threads, with its usage reporting
  compiled out. `docs/engine-worker.js` runs it off the page's main thread.
- **Threads on GitHub Pages.** Browsers allow threads only on pages sent with two headers that GitHub Pages can't set.
  `docs/sw.js`, a service worker, adds them, so the first visit reloads once.
- **Model.** The three model files (128 MB) are cut into parts of 8 MB in `docs/models/`. A browser downloads them once
  and keeps them.
- **"Training".** The model clones a voice in one pass over a recording of 5 to 8 seconds and the words said in it.
  Nothing is fine-tuned. The resulting voice file stays in the browser until the visitor deletes it.

It needs iOS 16.4 or later, or a current Chrome, Edge, Firefox or Safari. Browsers inside other apps (Instagram,
Facebook) may not allow service workers: open the link in the phone's own browser.

## Run it here

    python -m http.server 8123 --directory docs

Then open http://localhost:8123.

## Rebuild

The model: accept the terms on [its page](https://huggingface.co/neuphonic/neutts-mini-1), run `hf auth login`, then

    python tools/get_models.py

The engine: with [emsdk](https://github.com/emscripten-core/emsdk) 7.0.5, CMake, Ninja and a clone of
[neuphonic/neutts](https://github.com/neuphonic/neutts) (`--recurse-submodules`, commit `4041ce5`),

    EMSDK=/path/to/emsdk NEUTTS_SRC=/path/to/neutts engine/build.sh

`OPT=-O1` links in seconds instead of minutes, for development. `engine/test.mjs` clones a voice and speaks with it in
Node 24.

## Licences

The model, its runtime and the two sample voices are Neuphonic's: see
[NeuTTS Open License 1.1](docs/licenses/NeuTTS-LICENSE.txt), which allows redistribution, and commercial use for
organisations with under $1 million in annual revenue, and [the other notices](docs/licenses/NOTICES.txt). This project
isn't made or endorsed by Neuphonic.

Only clone a voice with its owner's permission.
