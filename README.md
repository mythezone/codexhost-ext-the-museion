# The Museion · 缪斯殿

<p align="center"><img src="packages/extension/assets/art/museion.webp" alt="The Museion" width="640"></p>

**A silent, non-intrusive meeting & lecture companion for CodexHost.**

The Museion sits alongside your live meeting (Tencent Meeting, Zoom, browser lectures, or in-person microphone sessions) without joining as a bot or hijacking your meeting app. A lightweight native helper captures your chosen window, detects slide changes without LLMs, aligns local OCR terms, transcribes speech in real time, and feeds CodexHost Harnesses to build structured per-slide notes, chapters, Q&A answers, and evidence-linked reports.

## Screenshots

| Hub · Editorial Paper | Hub · Obsidian Night |
| --- | --- |
| ![Hub Light](packages/extension/assets/screenshots/hub-light.webp) | ![Hub Dark](packages/extension/assets/screenshots/hub-dark.webp) |

| Three-Column Workspace | Evidence-Linked Report Reader |
| --- | --- |
| ![Workspace](packages/extension/assets/screenshots/workspace.webp) | ![Report Reader](packages/extension/assets/screenshots/report-reader.webp) |

## Features

- **Non-intrusive passive capture**: You stay in control of the meeting client; the helper only observes the window and audio tracks you explicitly authorize.
- **Switching sources** keeps one meeting timeline and saves new slides, transcripts and optional audio separately. Deleting audio clears recordings from all captures in that meeting while keeping slides and transcripts.
- **Non-LLM slide detection + Q&A revisit tracking**: 4 Hz block-diff & 64-bit pHash debounce with ROI masking; separates `SlidePage` from `PageVisit` so revisiting slides during Q&A appends to existing pages instead of flooding duplicates.
- **Manual controls & freeze mode**: Instant shortcuts & HUD buttons for Capture (`⌥⇧S`), New Chapter (`⌥⇧C`), Freeze Auto-Capture (`⌥⇧F`), Star for Deep Analysis (`⌥⇧Q`), Quick Ask (`⌥⇧A`), and Undo Auto Page (`⌥⇧Z`).
- **Dual-track audio & pluggable STT**: Captures meeting application audio + optional microphone (default off), transcribes via macOS `SpeechAnalyzer` with zero-audio-retention mode by default or optional 30-second atomic audio segments.
- **Four built-in meeting presets**:
  - **Lab Meeting (`lab-meeting`)**: Claims, evidence, assumptions, critical questions, and experiments.
  - **Academic Talk (`academic-talk`)**: Problem, methodology, baselines, key figures, terms, and exploratory questions.
  - **Lecture (`lecture`)**: Structured textbook notes, notation/abbreviations, theorems/lemmas, proof gaps, and cropped formula references.
  - **Training / Notice (`training-notice`)**: Processes, policy changes, timelines, exceptions, and grounded action items.
- **Evidence-grounded Q&A & Reports**: Instant SQLite FTS5 pre-retrieval followed by Harness synthesis with clickable `[P03]` slide references, printable HTML, and Markdown exports.

## Installation

### 1. Install the CodexHost Extension

In **CodexHost Desktop** (`Settings -> Extensions -> Import`) or **CodexHost Web** (`Plugins -> Import`), paste the GitHub repository URL:

```text
https://github.com/mythezone/codexhost-ext-the-museion
```

CodexHost will automatically download `the-museion.zip` from the latest stable Release. You can then type `/museion` in chat or open **The Museion** from the sidebar/extensions panel.

### 2. Optional: Install the macOS Helper (for Live Window & Audio Capture on macOS 26+)

If you only need imported slides/transcripts, no native helper is needed. To capture live meeting windows, system audio, and local SpeechAnalyzer transcription on macOS 26+, build and install the signed helper once:

```sh
git clone https://github.com/mythezone/codexhost-ext-the-museion.git
cd codexhost-ext-the-museion/packages/macos-helper
swift test
./scripts/install-helper.sh
```

## Development

### 1. Build & install the macOS Helper (macOS 26+)

```sh
cd packages/macos-helper
swift test
./scripts/install-helper.sh
```

### 2. Build, test & pack the CodexHost extension

```sh
cd packages/extension
npm ci
npm run typecheck
npm run build
npm run pack
npm test
```

Import `packages/extension/dist` (development) or `packages/extension/dist-release/the-museion.zip` inside CodexHost Settings -> Extensions.

See [README.zh-CN.md](README.zh-CN.md) for the Chinese guide.
