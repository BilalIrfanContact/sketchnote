<div align="center">

<img src="site/logo.svg" alt="" width="84">

# Sketchnote

**Show your coding agent the problem.**<br>
Talk, draw on your screen, and paste timestamped notes with annotated frames into any agent with one Ctrl+V.

[Website](https://get.sketchnote.workers.dev) · [Install](#install) · [How it works](#how-it-works)

[![CI](https://github.com/BilalIrfanContact/sketchnote/actions/workflows/ci.yml/badge.svg)](https://github.com/BilalIrfanContact/sketchnote/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/BilalIrfanContact/sketchnote?color=ff3030)](https://github.com/BilalIrfanContact/sketchnote/releases/latest)
![GNOME 50](https://img.shields.io/badge/GNOME-50%20·%20Wayland-4a86cf)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/film.png">
  <img src="docs/images/film.gif" alt="Someone says three things are wrong with a checkout page and marks each one in red. Each sentence lands beside the film with its picture, then all of it is pasted into a coding agent." width="900">
</picture>

</div>

Describing a UI bug in words is slow and lossy. With Sketchnote you press **Alt+Shift+S**, explain the problem out loud, and circle what you mean while you talk. When you finish, it transcribes your voice, ties each sentence to the mark you drew while saying it, and crops a keyframe around every mark. One Ctrl+V pastes the numbered notes, then a contact sheet of the frames, into Claude Code, Codex, a chat box, or anything else that accepts text and images.

It's a native GNOME Shell extension with a Rust service behind it. Transcription runs locally by default, so nothing leaves your machine unless you paste it.

## Install

Requires **GNOME 50** on Wayland, an x86_64 CPU with AVX2, FMA and F16C (most since about 2015), and `pw-record`.

```sh
curl -fsSL https://get.sketchnote.workers.dev/install | bash
sketchnote setup
```

The installer checks every requirement up front and names anything missing. It places the prebuilt binary in `~/.local/bin` and the extension in `~/.local/share/gnome-shell/extensions/`, with no compiler or Rust toolchain needed. `setup` downloads the speech model (Whisper `small`, 264 MB) and a voice detector, tests your microphone, and lets you choose between local and API transcription. Then **log out and back in once**, since GNOME on Wayland only loads new extensions at login.

`sketchnote update` installs newer releases in place. It keeps your downloaded models, never interrupts a capture in progress, and tells you if the extension changed.

## Use

| Key | Action |
|---|---|
| **Alt+Shift+S** | Start a capture, or finish the running one (the pencil icon in the top bar does the same) |
| **Draw mode** (on by default) | Drag to draw, tap/click to drop a numbered pin — one-handed on a laptop touchpad. Scrolling still scrolls the app. Finished marks dim to a faint trail until you finish, scroll or switch views |
| **Alt+D** (or pill **Draw**) | Toggle between Draw mode and Interact mode while capturing |
| **Interact mode** (Draw off) | Plain clicks reach apps and are logged as blue rings; hold **Shift** + drag/click to draw or drop a pin |
| **Ctrl+Z** · **Esc** | Undo the last stroke or pin · cancel and discard the capture |
| **Ctrl+V** | Right after a capture is ready: paste its notes and contact sheet together |
| **Alt+Shift+V** | Paste the latest capture again, any time |
| **Right-click the pencil icon** | List your last five captures. Pick one, then Ctrl+V pastes it |

Shortcuts and the starting draw mode are configurable in `~/.config/sketchnote/config.toml` and reload live without logging out:

```toml
[shortcuts]
start = "Alt+Shift+S"   # or e.g. "Super+Shift+S", "F9"
paste = "Alt+Shift+V"
draw = "Alt+D"

[capture]
start_in_draw_mode = true
```

A pill at the top of the screen shows the state: **Recording** with a timer and mic level, then **Transcribing…**, then **Ready · Ctrl+V to paste**. If a build fails, a notification explains why in plain words and offers **Retry**; the recordings are kept, so nothing is lost.

<details>
<summary>Pill states in detail</summary>

- **Starting…** (grey dot): waiting for the mic to start (normally a fraction of a second).
- **Recording** (red dot): timer, a mic level bar on a fixed −60 to 0 dBFS scale, a red glow around the screen and a stop icon in the top bar. The pill has Draw, Undo, Cancel and Finish buttons.
- **Mic is silent** (amber): the mic has recorded only digital silence for 3 seconds, so it's muted, or the wrong or a disconnected input. It clears as soon as sound comes in.
- **Saving…** then **Transcribing…** (amber): about 10 s for 20 s of speech with the local model.
- **Ready · Ctrl+V to paste** (green): the notes are on the clipboard. The pill hides after a few seconds.

Ctrl+V pastes the notes, swaps the clipboard to the contact sheet and pastes again, so both arrive from one key press as ordinary pastes. Once you copy something else, Ctrl+V is normal again.

</details>

## What your agent receives

```
- #1 (0:04) “This footer has too much text, let's cut it down.”
- (0:08) [clicked]
- #2 (0:10) “And the model name here is out of date.”
- #3 (0:11) [clicked] “This button should open the settings instead.”
```

…followed by a contact sheet: the cropped keyframes in note order, each with its number and your marks drawn on it. Every capture is also kept as a folder in `~/.local/share/sketchnote/captures/`, in case the agent needs more.

<details>
<summary>The capture bundle</summary>

| File | Contents |
|---|---|
| `summary.md` | The notes above, pasted by Ctrl+V or Alt+Shift+V |
| `contact-sheet.png` | Cropped keyframes in rows of two, in note order, with number badges |
| `frames/frame-NN.png` | One keyframe per mark, cropped to the activity, annotations burned in |
| `frames-full/frame-NN.png` | The same keyframes uncropped |
| `shots/shot-NNN.png` | Raw screen snapshots taken at each mark |
| `audio.wav` | Microphone, 16 kHz mono |
| `sketchnote.json` | Timings, strokes, clicks, pins, target window, word timestamps and marks |
| `finish.json` | What the extension sent on Finish, so a failed build can be retried |
| `error.txt` | Only after a failed build: the full error behind the notification |

</details>

## Transcription

By default, speech is transcribed **on your CPU** with whisper.cpp, compiled into the binary, using the `small` model with word-level timestamps. English only, at roughly half real time. Once loaded, the background service keeps the model warm in RAM between captures and unloads it automatically after 10 minutes of idle time.

For faster, more accurate notes, you can point Sketchnote at a **transcription API**: Groq, OpenAI, or a self-hosted server, as long as its model returns word timings. Only the microphone recording is sent, never the screen. The API key lives in GNOME Keyring, never in a file. If the API fails for any reason (no network, a rejected key, no credit left, an outage), the local model takes over and a notification says what went wrong, so a capture is never lost.

<details>
<summary>Choosing a local model</summary>

Create `~/.config/sketchnote/config.toml`, then run `sketchnote download-model`. The next capture uses it; nothing needs restarting.

```toml
[local]
model = "large-v3-turbo-q8_0"
```

Names are a size (`tiny`, `base`, `small`, `medium`, `large-v3`, `large-v3-turbo`), optionally `.en` for English-only and `-q5_0`, `-q5_1` or `-q8_0` for a smaller file, as listed on [Hugging Face](https://huggingface.co/ggerganov/whisper.cpp/tree/main). Bigger models hear better but run slower: on a laptop CPU, 30 s of speech took 2 s with `tiny-q8_0` and 26 s with the default `small-q8_0`.

</details>

<details>
<summary>Using an API</summary>

```toml
transcriber = "api"

[api]
url = "https://api.groq.com/openai/v1"
model = "whisper-large-v3-turbo"
```

Then run `sketchnote set-key` and paste the key. Keys are stored per `url`; leave the key empty to remove it. Set `transcriber = "local"`, or remove the line, to go back.

| Provider | `url` | `model` | Price |
|---|---|---|---|
| [Groq](https://console.groq.com) (default) | `https://api.groq.com/openai/v1` | `whisper-large-v3-turbo`, or `whisper-large-v3` for a little more accuracy | about $0.04 per hour of audio |
| OpenAI | `https://api.openai.com/v1` | `whisper-1` (retired on 2027-02-26; newer OpenAI models give no word timings) | $0.36 per hour |
| [Speaches](https://github.com/speaches-ai/speaches), self-hosted | e.g. `http://localhost:8000/v1` | e.g. `Systran/faster-whisper-large-v3` | free |

When the API falls back to the local model, the pill says "Ready (local model)", and the notification's Retry transcribes through the API again once you've fixed the cause.

</details>

## Privacy

- A capture takes snapshots of your **whole screen** (every monitor) as you mark things and records your **microphone**, from Alt+Shift+S until you finish or cancel.
- Everything stays local by default. Only what you paste leaves, and only to where you paste it. With an API, the microphone recording goes to that provider under its own data policy.
- Captures delete themselves once they've sat unchanged for **24 hours**; the service checks at startup and hourly. Cancelling deletes a capture immediately. The retention period is `KEEP_CAPTURES` in `src/service.rs`.

## How it works

```mermaid
flowchart LR
    subgraph Shell["GNOME Shell extension (GJS)"]
        K[Hotkeys, ink, pill] --> S[Snapshots]
        K --> P[One-key paste]
    end
    subgraph Service["sketchnote service (Rust)"]
        M[pw-record mic] --> T[whisper.cpp / API]
        T --> N[Marks + notes]
        N --> D[Keyframes + contact sheet]
    end
    K <-->|D-Bus| M
    D --> P
```

Sketchnote has two halves that talk over D-Bus (`org.sketchnote.Service`). The **extension** lives inside GNOME Shell. It owns the hotkeys, live ink, pins, click logging and the paste, and it takes screen snapshots through GNOME Shell's own `Shell.Screenshot` API. Only the Shell may call that directly, which is why there's no screen-sharing prompt and why this part has to be an extension. The **service** is a Rust binary that D-Bus starts on demand. It records the microphone, transcribes, and builds the bundle.

A few problems that were more interesting than they look:

- **Matching speech to marks.** Each sentence goes to the mark it overlaps most in time. A sentence is only split where you paused for at least a second, so "this part… this part… and this part" lands on three different circles, while a thought that spans two marks stays whole.
- **Honest word timings from APIs.** API transcribers stretch each word across the silence around it, which hides those pauses. Sketchnote re-times the API's words against the speech that a local voice-activity model finds in the recording.
- **Text and an image from one key.** A clipboard reliably holds one thing at a time. So the extension takes over Ctrl+V for a single paste: it pastes the notes, swaps the clipboard to the image and pastes again through a virtual keyboard, then restores normal behaviour.
- **A portable binary.** Releases are built on Ubuntu 24.04 with whisper.cpp pinned to an AVX2/FMA/F16C baseline instead of the build machine's CPU, so one binary runs on any GNOME 50 machine from the last decade. The cost is about 20% of transcription speed.
- **Safe self-update.** `update` stages the new binary and extension beside the old ones and swaps them in only when everything is in place. It asks the running service to quit once it's idle, so an update never interrupts a recording or a transcription.

| Path | Role |
|---|---|
| `extension/sketchnote@local/extension.js` | Hotkeys, ink, pill, pins, clicks, snapshots, recent captures, paste |
| `src/service.rs` | D-Bus service: mic recording, capture lifecycle, retention |
| `src/notes.rs` | Events into marks, speech assigned to marks, `summary.md` |
| `src/transcribe.rs` · `src/api.rs` | whisper.cpp with DTW word timestamps and voice-activity re-timing · the API client |
| `src/bundle.rs` · `src/media.rs` · `src/draw.rs` | Bundle assembly, mic recording, keyframes, crops, contact sheet |
| `src/setup.rs` · `src/update.rs` | First-run setup · self-update |
| `site/` | The landing page, hosted on Cloudflare (`npx wrangler deploy`) |

<details>
<summary>Design decisions</summary>

These are the simplest options, picked deliberately.

- **Hotkeys** live in `[shortcuts]` in `~/.config/sketchnote/config.toml` (accepting either `"Alt+Shift+S"` or `"<Alt><Shift>s"`, empty string to disable) and reload live when the file changes. There's no settings UI.
- **Whole screen only.** A capture records all monitors as one image, so you can switch apps freely. There's no area or window mode; the contact sheet already crops each keyframe around your marks.
- **Marks.** Every stroke and pin is a numbered mark. A click is numbered only if something you said lands on it; otherwise it's an unnumbered `[clicked]` line with no keyframe, unless the capture has only clicks and none were spoken about. Words before the first mark go to #1. Without punctuation, words are split at marks by time. With no marks at all, the whole capture becomes one note on the last frame.
- **Tags.** Clicks are tagged `[clicked]` and pins `[pin]`. `summary.md` has no header, because the image is pasted alongside it; the target app and window are in `sketchnote.json`.
- **Pins** are red dots that fade like strokes. They show no number while recording, because numbers are only final once the notes are built.
- **Undo** removes the last stroke or pin. Clicks can't be undone, and clicks on the pill or top bar aren't logged.
- **Timing.** Strokes stay full brightness for 0.5 s, then dim to a faint ghost over 1 s (cleared when you scroll, switch windows or leave Draw mode). In Interact mode they fade out completely. Snapshots are taken as a stroke or pin begins and 0.1 s after a plain click so menus can open. The ink on screen is left out of them, so each picture shows only its own mark. Each crop is the activity's bounding box plus 160 px, at least 640×400, clamped to the window underneath.
- **Paste.** The two pastes are 0.4 s apart. Alt+Shift+V waits until Alt and Shift are released, otherwise the app would see Ctrl+Alt+Shift+V.
- **Silence.** Before transcribing, the voice detector listens for any speech at all. If there is none, transcription is skipped and the notes are just the marks, so a capture made without talking is ready in about a second.
- **Esc and Ctrl+Z** are grabbed globally, but only while a capture runs.

</details>

<details>
<summary>Known limitations</summary>

- **Shift is reserved while in Interact mode.** While Draw mode is off and Shift is held, clicks, drags and keys go to Sketchnote so Shift+drag draws cleanly on a touchpad. Use Draw mode (default on) when you don't want to hold Shift.
- **Snapshots include Sketchnote's own UI.** GNOME's stage screenshot captures Shell actors, so raw snapshots include the pill and edge glow (but not the ink). Keyframe crops avoid the pill and the glow where they can, and marks are drawn crisply on top.
- **A click right after scrolling can reach the app.** Draw mode lets scrolls through by stepping aside until the pointer moves, or for half a second. A click in that moment without moving first goes to the app instead of dropping a pin.
- **The pill sits on the primary monitor.**
- **Clicks are polled every 10 ms**, so a press shorter than that could be missed.
- **English only.** Auto-detection was slower and sometimes picked the wrong language.
- **Heavy work runs niced.** Building runs at nice 10, and transcription uses half the cores, so the desktop stays responsive.

</details>

## Development

```sh
./build-from-source.sh      # cargo build, models, extension symlink, D-Bus file (needs Rust and cmake)
cargo test                  # notes, speech assignment, crops, layout
tests/e2e.py speech.wav     # the full workflow in a throwaway headless GNOME Shell
```

`e2e.py` never touches your session. It starts `gnome-shell --headless` on a private bus with its own dconf, plays any WAV of speech into a virtual microphone, and drives real keyboard and pointer input through Mutter's RemoteDesktop API: strokes, clicks, pins, undo, cancel-and-restart, finishing, and both paste paths. It then checks the bundles and the pasted output.

CI runs `cargo fmt --check`, clippy with warnings as errors, and `cargo test` on every pull request, and syntax-checks the extension and scripts. Pushing a `v*` tag builds and publishes a release. `sketchnote transcribe file.wav` prints a recording's words with timestamps, which is useful when tuning transcription.

## Uninstall

```sh
gnome-extensions disable sketchnote@local
rm -r ~/.local/bin/sketchnote ~/.local/share/gnome-shell/extensions/sketchnote@local \
      ~/.local/share/dbus-1/services/org.sketchnote.Service.service
```

Add `~/.local/share/sketchnote` to also remove the models and any remaining captures.
