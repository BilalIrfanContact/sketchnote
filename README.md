<div align="center">

<img src="site/logo.svg" alt="" width="84">

# Sketchnote

**Say it once. Paste it once.**<br>
Talk and draw on your screen. Your coding agent gets the words and the pictures.

[Website](https://get.sketchnote.workers.dev) · [Install](#install) · [How it works](#how-it-works)

[![CI](https://github.com/BilalIrfanContact/sketchnote/actions/workflows/ci.yml/badge.svg)](https://github.com/BilalIrfanContact/sketchnote/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/BilalIrfanContact/sketchnote?color=ff3030)](https://github.com/BilalIrfanContact/sketchnote/releases/latest)
![GNOME 50](https://img.shields.io/badge/GNOME-50%20·%20Wayland-4a86cf)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/film.png">
  <img src="docs/images/film.gif" alt="Someone says three things are wrong with a checkout page and marks each one in red. Each sentence lands beside the film with its picture, then all of it is pasted into a coding agent." width="900">
</picture>

</div>

Press **Alt+Shift+S**, talk and mark your screen, then press it again to finish. Sketchnote turns your speech into text on your computer, matches each sentence to its mark, and crops a picture around each mark. One **Ctrl+V** pastes the notes and pictures into Claude Code, Codex, or any chat that takes text and pictures. Free, for GNOME 50 on Linux. English only for now.

## Install

Needs **GNOME 50** on Wayland, an x86_64 CPU with AVX2, FMA and F16C (most since about 2015), and `pw-record`.

```sh
curl -fsSL https://get.sketchnote.workers.dev/install | bash
sketchnote setup
```

**Log out and back in once** so GNOME loads the new extension. To update later, run `sketchnote update`.

<details>
<summary>What these commands do</summary>

The installer checks every requirement first and names anything missing. It puts the binary in `~/.local/bin` and the extension in `~/.local/share/gnome-shell/extensions/`. No Rust or compiler is needed.

`sketchnote setup` downloads Whisper `small` (264 MB) and a voice detector, tests your microphone, and lets you choose between local and online transcription.

`sketchnote update` keeps your downloaded models, never interrupts a capture, and tells you if the extension changed.

</details>

## Use

| Action | What it does |
|---|---|
| **Alt+Shift+S** | Start, and press again to finish. Clicking the pencil icon in GNOME's top bar does the same |
| **Drag** or **click** | Draw, or drop a numbered pin. Scrolling still scrolls the app |
| **Ctrl+V** | Paste the notes and pictures right after a capture |
| **Alt+Shift+V** | Paste the latest capture again any time |
| **Ctrl+Z** · **Esc** | Undo the last mark · cancel and delete the capture |
| **Alt+D** | Switch between drawing and using the app |
| **Right-click the pencil icon** | Pick one of your last five captures to paste |

Sketchnote's bar sits below GNOME's top bar and shows each stage up to **Ready · Ctrl+V to paste**. If something goes wrong, a notification says why and offers **Retry**. Your recording is kept, so nothing is lost.

<details>
<summary>Using the app while you record</summary>

Press **Alt+D** or click **Draw** in Sketchnote's bar to turn drawing off and switch to Interact mode. Clicks then reach the app as usual and are noted as blue rings. Hold **Shift** to draw or drop a pin. In Draw mode, finished marks fade to a faint trail that clears when you scroll, switch windows, or turn drawing off.

</details>

<details>
<summary>Changing the shortcuts</summary>

Edit `~/.config/sketchnote/config.toml`. Changes apply right away without logging out.

```toml
[shortcuts]
start = "Alt+Shift+S"   # or e.g. "Super+Shift+S", "F9"
paste = "Alt+Shift+V"
draw = "Alt+D"

[capture]
start_in_draw_mode = true
```

</details>

<details>
<summary>What Sketchnote's bar shows</summary>

- **Starting…** (grey dot): waiting for the mic to start, normally a fraction of a second.
- **Red dot and timer**: live recording, with a mic level meter on a fixed −60 to 0 dBFS scale, **Draw**, **Undo**, **Cancel**, and **Finish** buttons, a red glow around the screen, and a stop icon in GNOME's top bar.
- **Mic is silent** (amber): only digital silence for 3 seconds (muted, disconnected, or wrong input). Clears as soon as sound comes in.
- **Saving…** then **Transcribing…** (amber): saving the capture and turning your speech into text.
- **Ready · Ctrl+V to paste** (green): notes are on the clipboard, and the bar hides after a few seconds.

**Ctrl+V** pastes the notes, swaps the clipboard to the contact sheet, and pastes again, so your agent sees two ordinary pastes. Copying anything else restores normal **Ctrl+V**.

</details>

## Turning speech into text

By default, your speech becomes text **on your own computer** with Whisper `small`.

You can use an **online service** instead (Groq, OpenAI, or your own server). It only gets your voice, never your screen, and your key stays in GNOME Keyring, never in a file. If it fails, your computer takes over and a notification says why.

<details>
<summary>Choosing a faster or more accurate model</summary>

Create `~/.config/sketchnote/config.toml`, then run `sketchnote download-model`. The next capture uses it without restarting.

```toml
[local]
model = "large-v3-turbo-q8_0"
```

Model names start with a size (`tiny`, `base`, `small`, `medium`, `large-v3`, `large-v3-turbo`), optionally followed by `.en` for English-only and `-q5_0`, `-q5_1`, or `-q8_0` for a smaller file, as listed on [Hugging Face](https://huggingface.co/ggerganov/whisper.cpp/tree/main). Bigger models hear better and run slower: on a laptop CPU, 30 s of speech took 2 s with `tiny-q8_0` and 26 s with the default `small-q8_0`. A loaded model stays in memory for 10 minutes after use so the next capture doesn't reload it.

</details>

<details>
<summary>Using an online service</summary>

```toml
transcriber = "api"

[api]
url = "https://api.groq.com/openai/v1"
model = "whisper-large-v3-turbo"
```

Add that to `~/.config/sketchnote/config.toml`, then run `sketchnote set-key` and paste your key. Keys are stored per `url`; leave it empty to remove. Set `transcriber = "local"`, or remove the line, to switch back.

| Provider | `url` | `model` | Price |
|---|---|---|---|
| [Groq](https://console.groq.com) (default) | `https://api.groq.com/openai/v1` | `whisper-large-v3-turbo`, or `whisper-large-v3` for a little more accuracy | about $0.04 per hour of audio |
| OpenAI | `https://api.openai.com/v1` | `whisper-1` (retired on 2027-02-26; newer OpenAI models give no word timings) | $0.36 per hour |
| [Speaches](https://github.com/speaches-ai/speaches), self-hosted | e.g. `http://localhost:8000/v1` | e.g. `Systran/faster-whisper-large-v3` | free |

When the API falls back to the local model, Sketchnote's bar shows **Ready (local model) · Ctrl+V to paste**, and **Retry** in the notification tries the API again once you fix the cause.

</details>

## Privacy

While recording, Sketchnote captures your **whole screen** on every monitor and your **microphone**, stopping when you finish or cancel. It all stays on your computer until you paste it. If you choose an online speech service, your voice recording also goes to that service, under its rules. Your screen never does. Captures delete themselves after **24 hours**, or straight away if you cancel.

## How it works

Sketchnote has two halves that talk over D-Bus (`org.sketchnote.Service`). The **extension** runs inside GNOME Shell for shortcuts, live ink, pins, clicks, pasting, and screen snapshots via `Shell.Screenshot`. Only GNOME Shell can call that API directly, so this part has to be an extension, and you never see a screen-sharing prompt. The **service** is a Rust binary that D-Bus starts on demand to record the mic, transcribe, and build the bundle.

<details>
<summary>Problems that were more interesting than they look</summary>

- **Matching speech to marks.** Each sentence goes to the mark it overlaps most in time. A sentence splits only where you paused for at least a second, so "this part… this part… and this part" lands on three circles while a thought spanning two marks stays whole.
- **Honest word timings from APIs.** API transcribers stretch words across nearby silence, hiding those pauses. Sketchnote re-times the API's words against speech found by a local voice-activity model.
- **Text and an image from one key.** A clipboard reliably holds one thing at a time. The extension grabs **Ctrl+V** for a single paste: it pastes the notes, swaps the clipboard to the contact sheet, pastes again via a virtual keyboard, and restores normal behaviour.
- **A portable binary.** Releases build on Ubuntu 24.04 with `whisper.cpp` pinned to an AVX2/FMA/F16C baseline rather than the build machine's CPU, so one binary runs on any GNOME 50 machine from the last decade at a cost of about 20% of transcription speed.
- **Safe self-update.** `sketchnote update` stages the new binary and extension beside the old ones and swaps them in only once ready. It asks the service to quit when idle so an update never interrupts a capture or transcription.

</details>

<details>
<summary>What's in a capture's folder</summary>

Captures are kept for a day in `~/.local/share/sketchnote/captures/`, in case your agent needs more than the paste.

| File | Contents |
|---|---|
| `summary.md` | Notes pasted by Ctrl+V or Alt+Shift+V |
| `contact-sheet.png` | Cropped keyframes in rows of two, in note order, with number badges |
| `frames/frame-NN.png` | One keyframe per mark, cropped to the activity, annotations burned in |
| `frames-full/frame-NN.png` | Same keyframes uncropped |
| `shots/shot-NNN.png` | Raw screen snapshots taken at each mark |
| `audio.wav` | Microphone, 16 kHz mono |
| `sketchnote.json` | Timings, strokes, clicks, pins, target window, word timestamps, and marks |
| `finish.json` | What the extension sent on Finish, so a failed build can be retried |
| `error.txt` | Present only after a failed build: full error behind the notification |

</details>

<details>
<summary>Where the code lives</summary>

| Path | Role |
|---|---|
| `extension/sketchnote@local/extension.js` | Shortcuts, live ink, Sketchnote's bar, pins, clicks, snapshots, recent captures, paste |
| `src/service.rs` | D-Bus service: mic recording, capture lifecycle, retention |
| `src/notes.rs` | Events into marks, speech assigned to marks, `summary.md` |
| `src/transcribe.rs` · `src/api.rs` | `whisper.cpp` with DTW word timestamps and voice-activity re-timing · API client |
| `src/bundle.rs` · `src/media.rs` · `src/draw.rs` | Bundle assembly, mic recording, keyframes, crops, contact sheet |
| `src/setup.rs` · `src/update.rs` | First-run setup · self-update |
| `site/` | Landing page, hosted on Cloudflare (`npx wrangler deploy`) |
| `docs/demo-video/` | Scripts that film the app for the landing page |

</details>

<details>
<summary>Design decisions</summary>

These are the simplest options, picked deliberately.

- **Shortcuts** live under `[shortcuts]` in `~/.config/sketchnote/config.toml` (accepting `"Alt+Shift+S"`, `"<Alt><Shift>s"`, or `""` to disable) and reload live when the file changes. There is no settings UI.
- **Whole screen only.** A capture records all monitors as one image so you can switch apps freely. There is no area or window mode because the contact sheet already crops each keyframe around your marks.
- **Marks.** Every stroke and pin is a numbered mark. A click is numbered only if speech lands on it; otherwise it is an unnumbered `[clicked]` line with no keyframe, unless the capture has only silent clicks. Words before the first mark go to #1. Without punctuation, words split at marks by time. With no marks at all, the whole capture becomes one note on the last frame.
- **Tags.** Clicks are tagged `[clicked]` and pins `[pin]`. `summary.md` has no header because the image is pasted beside it; target app and window live in `sketchnote.json`.
- **Pins** are red dots that fade like strokes, with no number while recording because numbers are final only once the notes are built.
- **Undo** removes the last stroke or pin. Clicks can't be undone, and clicks on Sketchnote's bar or GNOME's top bar are ignored.
- **Timing.** Strokes stay full brightness for 0.5 s, then dim to a faint ghost over 1 s (cleared when you scroll, switch windows, or leave Draw mode). In Interact mode they fade out completely. Snapshots are taken as a stroke or pin begins and 0.1 s after a plain click so menus can open, with live ink hidden so each picture shows only its own mark. Each crop is the activity's bounding box plus 160 px, at least 640×400, clamped to the window underneath.
- **Paste.** The two pastes are 0.4 s apart. **Alt+Shift+V** waits until Alt and Shift are released so the app doesn't see Ctrl+Alt+Shift+V.
- **Silence.** Before local transcription, the voice detector checks for speech. If there is none, transcription is skipped and the notes contain only the marks, finishing in about a second.
- **Esc and Ctrl+Z** are grabbed globally only while a capture runs.

</details>

<details>
<summary>Known limitations</summary>

- **Shift is reserved in Interact mode.** While Draw mode is off and Shift is held, clicks, drags, and keys go to Sketchnote so Shift+drag draws cleanly on a touchpad. Use Draw mode (default on) when you don't want to hold Shift.
- **Snapshots include Sketchnote's UI.** GNOME's stage screenshot captures Shell actors, so raw snapshots include Sketchnote's bar and edge glow (not the ink). Keyframe crops avoid the bar and glow where they can, and marks are drawn cleanly on top.
- **A click right after scrolling can reach the app.** Draw mode lets scrolls through by stepping aside until the pointer moves, or for half a second. Clicking in that moment without moving first reaches the app instead of dropping a pin.
- **Sketchnote's bar sits on the primary monitor.**
- **Clicks are polled every 10 ms**, so a shorter press can be missed.
- **English only.** Auto-detection was slower and sometimes picked the wrong language.
- **Heavy work runs niced.** Building runs at nice 10, and transcription uses half the CPU cores so the desktop stays responsive.

</details>

## Development

```sh
./build-from-source.sh      # cargo build, models, extension symlink, D-Bus file (needs Rust and cmake)
cargo test                  # notes, speech assignment, crops, layout
tests/e2e.py speech.wav     # the full workflow in a throwaway headless GNOME Shell
```

`e2e.py` never touches your session. It starts `gnome-shell --headless` on a private bus with its own dconf, plays any speech WAV into a virtual mic, and drives real keyboard and pointer input through Mutter's RemoteDesktop API (strokes, clicks, pins, undo, cancel-and-restart, finishing, and both paste paths), then checks the bundles and pasted output.

On every pull request, CI runs `cargo fmt --check`, clippy with warnings as errors, `cargo test`, and syntax checks on the extension and scripts. Pushing a `v*` tag builds and publishes a release. `sketchnote transcribe file.wav` prints a recording's words with timestamps for tuning transcription.

## Uninstall

```sh
gnome-extensions disable sketchnote@local
rm -r ~/.local/bin/sketchnote ~/.local/share/gnome-shell/extensions/sketchnote@local \
      ~/.local/share/dbus-1/services/org.sketchnote.Service.service
```

Add `~/.local/share/sketchnote` to also remove the models and any remaining captures.
