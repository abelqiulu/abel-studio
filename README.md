<div align="center">

# 🎬 abel-studio

**Local-first AI Video Production IDE — Conversational Agent + 7-Stage Human-in-the-Loop Workbench**

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.22.3-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/abelqiulu/abel-studio/pulls)

**English** | [简体中文](README.zh.md)

</div>

---

## Why abel-studio?

Creating recurring AI video series (educational explainers, animated stories, short dramas) usually fails in one of two ways:
- **Pure chat agents** lose character consistency, forget previous episodes, and drift off-style by shot #4.
- **Node-based / SaaS video generators** lock you into fixed templates and proprietary models, with no way to iterate scripts conversationally, run programmatic Remotion compositions, or roll back specific shots.

**`abel-studio`** combines **a conversational coding/creative agent on the left** with **a stateful 7-stage video production workbench on the right** — featuring workspace-bound global asset memory, strict human-in-the-loop review gates, rollback loops, real-time SSE alerts, and per-shot audio-vs-video duration alignment.

---

## Architecture & Original Core Modules

`abel-studio` is built on top of the modular plugin kernel of [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) (Cordis). Our original video-production harness and studio UI live cleanly in three focused packages:

```mermaid
flowchart LR
  subgraph Left["Left Sidebar (ui-workspace)"]
    W["Workspace List<br/>🎬 Video Badge & Toggle"]
    G["Guided Multimodal<br/>Setup Chat"]
  end

  subgraph Center["Center Conversation"]
    A["AI Agent<br/>Auto-injected Global Context"]
  end

  subgraph Host["Host Plugin (video-harness · :3880)"]
    S[".dsh-video/project.yaml<br/>Characters · Voices · Routing"]
    P["7-Stage State Machine<br/>Human Gates & Rollback Loops"]
    SSE["SSE Stream (/api/events)<br/>Media & Auto-QC Server"]
  end

  subgraph Right["Right Workbench (ui-sidebar-video-studio)"]
    D["7-Stage Dashboard<br/>🔔 Pending Review Alerts"]
    AL["Audio vs Video<br/>Duration Alignment Strip"]
    C["Global Assets &<br/>Model Routing Editor"]
  end

  W -->|Mark as Video Project| G
  G -->|video_update_context| S
  S -->|System Prompt Injection| A
  A -->|video_stage_submit| P
  P -->|Broadcast SSE| SSE
  SSE -->|Auto-refresh + Alert| D
  D -->|Approve / Rollback / Redo Shots| P
  D --> AL
```

| Core Package | Layer | What We Built |
| :--- | :--- | :--- |
| [`packages/extensions/video-harness`](packages/extensions/video-harness) | Host Plugin | 10 native `video_*` tools, 3 bundled skills (`remotion-compose`, `video-auto-qc`, `script-continuity`), workspace-bound `.dsh-video/project.yaml` store, 7-stage rollback state machine, multimodal provider routing (Seedance, Seedream, Google Flow manual import, Edge-TTS), WeCom webhook, and local media/SSE server (`:3880`). |
| [`packages/client/ui-sidebar-video-studio`](packages/client/ui-sidebar-video-studio) | Client Plugin | Native right-sidebar Video Studio: 7-stage dashboard, SSE auto-refresh & pending-review badges, inline MP4/WAV/keyframe preview, per-shot **Audio vs Video Duration Alignment Strip**, selective shot redo, rollback target selector, and Global Assets Context editor. |
| [`packages/client/ui-workspace`](packages/client/ui-workspace) | Client Extension | Left-sidebar `🎬 视频` workspace badge, context menu to mark/unmark video projects safely, and automatic guided chat onboarding for multimodal providers on first setup. |

---

## Key Features

### 1. Workspace-Bound Video Projects
- **One-click project tagging**: Right-click any workspace in the left sidebar → **Mark as Video Project** (`🎬 视频`). Unmarking safely renames `project.yaml` to `.disabled` without deleting any assets or episodes.
- **Auto-expanding workbench**: Opening a video project session automatically opens the right-hand Video Studio on wide viewports (and stays out of the way on narrow screens).
- **Conversational multimodal setup**: Newly marked projects automatically launch a guided setup chat to configure Script LLM, Keyframe Image Gen, Video Gen, TTS, and local `.env` API keys step-by-step.

### 2. Persistent Global Asset Context (Auto-Injected into Every Turn)
Each project maintains `<workspace>/.dsh-video/project.yaml` storing:
- **Characters & Scene Assets**: Fixed visual appearance prompts + standard reference sheets.
- **Voice Profiles**: Per-character TTS voice, pitch, rate, and reference samples.
- **Decoupled Multimodal Routing**: Mix and match Script LLM, Remotion Roughcut, Image Gen (`volc-seedream` / `manual-import`), Video Gen (`volc-seedance` / `manual-flow`), and TTS (`edge-tts` / `volc-tts`).
- **Episode Continuity Log**: Automatically injects past episode summaries and production guidelines into the Agent's System Prompt, and lets the Agent update context dynamically via `video_update_context`.

### 3. 7-Stage Human-in-the-Loop Pipeline + Rollback Loops
```
① Topic → ② Outline & Script → ③ Roughcut → ④ Storyboard & Keyframes → ⑤ Animated Clips → ⑥ Assembly → ⑦ Final Delivery
```
- **Strict Human Review Gates**: Every stage pauses at `waiting_review` until you click **Approve**; rejecting lets you **redo the current stage**, **roll back to any earlier stage** (automatically resetting downstream stages), or **select individual shots** to redraw/regenerate in Stages 4 & 5.
- **Real-Time SSE Sync (`/api/events`)**: Whenever the Agent submits artifacts in chat, the right workbench refreshes automatically, jumps to the submitted stage, and lights up a **`🔔 Pending Review`** banner and tab badge.
- **Audio vs Video Duration Alignment Strip**: In Stages 4 & 5, automatically reads `timing.json`, WAV headers (`audio/*.wav`), or `dialogue.json` to display proportional **🎙️ Voiceover vs 🎬 Animation** bars per shot — flagging `✓ Aligned`, `⚠ Clip too short`, or `⏱ Excess hold` at a glance.

---

## How abel-studio Compares

| Category | Examples | Strength | How `abel-studio` Differs |
| :--- | :--- | :--- | :--- |
| **AI Video Generators** | Runway, Kling, Jimeng, Google Flow | Single-clip quality & camera motion | Single-shot generation only — no series memory, Remotion assembly, or review state machine |
| **SaaS Storyboard Tools** | LTX Studio, Boords | Guided form-based storyboard pipelines | Closed SaaS tied to vendor models; no local files, code-driven Remotion animations, or custom QC |
| **Workflow / Node Tools** | ComfyUI, n8n, Dify | Single-shot pixel-level control (ControlNet, LoRA, local open models) & fixed DAG batching | Static node graphs struggle with episode-level dynamic shot lists; `abel-studio` handles conversational script/shot iteration, TTS-driven audio-vs-video duration alignment, automated frame QC, selective shot redo with rollback asset reuse, and cross-episode asset memory |
| **Coding Agents + Remotion** | Claude Code / Cursor + Skills | Full code control over Remotion | Pure CLI/chat with scattered files; lacks visual 7-stage dashboard, media reviewer, and shot alignment UI |

> **Complementary with ComfyUI, not mutually exclusive**: ComfyUI excels at low-level single-shot generation and local open-model ecosystems, while `abel-studio` manages end-to-end episode production — dynamic storyboarding, voiceover timing alignment, human review gates, rollback reuse, and Remotion assembly. Because multimodal providers are decoupled, ComfyUI workflows can also be integrated as an underlying generation backend.

---

## Quick Start

### Prerequisites
- **Node.js `>= 24.22.3`** & **pnpm `11.x`**
- **Optional local CLIs** (for full audio/video rendering & QC): `ffmpeg` / `ffprobe`, `edge-tts`, and project-level `Remotion`
- **Local ports**: `127.0.0.1:3080` (Web UI & Agent Host), `127.0.0.1:3880` (Video Studio API, Media Preview & SSE)

### One-Command Setup (macOS / Linux)

```bash
git clone https://github.com/abelqiulu/abel-studio.git
cd abel-studio
chmod +x scripts/setup-abel-studio.sh
./scripts/setup-abel-studio.sh
```

The setup script verifies Node.js & pnpm, installs `ffmpeg` and `edge-tts` if missing, installs workspace dependencies, and builds the app.

### Launch

```bash
node --import tsx/esm apps/cli/src/bin.ts web
```

Open the printed `http://127.0.0.1:3080/?token=...` URL in your browser, configure any OpenAI / Anthropic / Gemini / DeepSeek compatible LLM key in **Settings → Models**, and right-click any workspace folder to mark it as a Video Project!

---

## Acknowledgements

Built on the open-source plugin architecture of [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) and [Cordis](https://github.com/cordiverse/cordis).
