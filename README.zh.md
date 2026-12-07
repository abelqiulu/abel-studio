<div align="center">

# 🎬 abel-studio

**Local-first AI 视频制片 IDE — 左栏对话式智能体 + 右栏 7 阶段人工卡点工作台**

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.22.3-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/abelqiulu/abel-studio/pulls)

[English](README.md) | **简体中文**

</div>

---

## 为什么做 abel-studio？

用 AI 做系列短视频/科普动画，常见方案通常有两类痛点：
- **纯聊天式 Agent**：做到第 4 个镜头就忘人设、忘前几集讲过什么，中间产物散落在文件夹里难以审核与返工。
- **节点连线 / 封闭 SaaS 工具**：绑定厂商模型、只能按固定表单单向跑完，没法边聊边改脚本、用 Remotion 写精准动画，也没法随时打回某个前置阶段或只重抽单个镜头。

**`abel-studio`** 把 **「左栏对话式智能体」** 和 **「右栏 7 阶段状态机工作台」** 融为一体：工作区级全局资产自动注入每轮 Prompt，每个阶段严格人工卡点，支持跨步回退 Loop、单镜重抽、SSE 实时待审提醒与配音/动画时长对照。

---

## 架构与核心原创模块

`abel-studio` 基于开源插件底座 [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)（Cordis）构建，核心原创视频制片能力集中在以下 3 个独立包中：

```mermaid
flowchart LR
  subgraph Left["左侧项目栏 (ui-workspace)"]
    W["工作区列表<br/>🎬 视频徽章与切换菜单"]
    G["首次标记自动开启<br/>多模态厂商引导会话"]
  end

  subgraph Center["中间对话区"]
    A["AI 制片智能体<br/>自动注入工作区全局上下文"]
  end

  subgraph Host["后端插件 (video-harness · :3880)"]
    S[".dsh-video/project.yaml<br/>人设 · 配音 · 模型路由"]
    P["7 阶段状态机<br/>人工卡点 & 回退 Loop"]
    SSE["SSE 实时推送 (/api/events)<br/>媒体预览 & 自动质检"]
  end

  subgraph Right["右侧视频工作台 (ui-sidebar-video-studio)"]
    D["7 阶段流水线仪表盘<br/>🔔 待审核实时横幅"]
    AL["第 4/5 阶段<br/>配音 vs 动画时长对照"]
    C["全局素材与多模态<br/>模型路由编辑器"]
  end

  W -->|标记为视频项目| G
  G -->|video_update_context| S
  S -->|System Prompt 自动注入| A
  A -->|video_stage_submit| P
  P -->|广播事件| SSE
  SSE -->|自动刷新 + 待审高亮| D
  D -->|通过 / 跨步回退 / 单镜重抽| P
  D --> AL
```

| 核心包路径 | 层级 | 原创职责 |
| :--- | :--- | :--- |
| [`packages/extensions/video-harness`](packages/extensions/video-harness) | Host 插件 | 10 个原生 `video_*` 工具、3 个内置 Skills（`remotion-compose` / `video-auto-qc` / `script-continuity`）、工作区级 `.dsh-video/project.yaml` 托管、7 阶段回退状态机、多模态 Provider 路由（Seedance / Seedream / Google Flow / Edge-TTS）、企微 Webhook 及本地媒体/SSE 服务（端口 `3880`）。 |
| [`packages/client/ui-sidebar-video-studio`](packages/client/ui-sidebar-video-studio) | Client 插件 | 右侧原生「视频工作台」面板：7 阶段仪表盘、SSE 实时自动刷新与待审提醒、MP4/WAV/首尾帧内联预览、**镜头配音 vs 动画时长对照条**、单镜勾选重抽、跨步回退选择器与全局素材编辑器。 |
| [`packages/client/ui-workspace`](packages/client/ui-workspace) | Client 扩展 | 左侧项目列表绿色 `🎬 视频` 徽章、右键/`...` 菜单安全标记与取消视频项目、首次标记自动开启多模态厂商对话引导。 |

---

## 核心特性

### 1. 工作区即视频项目（Workspace-bound）
- **一键打标 / 安全取消**：左侧任意项目右键 / 点 `...` 选择 **「🎬 标记为视频项目」**；取消标记时仅将 `project.yaml` 重命名为 `.disabled`，不删除任何素材与剧集。
- **视频项目自动展开工作台**：宽屏下进入视频项目会话自动展开右侧 **`视频工作台`**，窄屏自动保护不遮挡对话框。
- **对话式引导配置多模态厂商**：首次标记且未配模型路由时，自动开启引导会话，通过对话配好编剧 LLM、首尾帧生图、视频生成、TTS 配音与 `.env` 密钥。

### 2. 全局素材上下文托管（自动注入每轮对话）
每个视频项目在目录下独立保存 `.dsh-video/project.yaml`：
- **人物与场景资产**：固定外观 Prompt 锚点 + 标准参考图路径；
- **角色配音参数**：角色音色、音高、语速与样带路径；
- **多模态模型路由解耦**：编剧 LLM、Remotion 粗剪、首尾帧生图（`volc-seedream` / `manual-import`）、视频生成（`volc-seedance` / `manual-flow`）、配音（`edge-tts` / `volc-tts`）分别独立配置；
- **历史剧集记忆**：自动注入剧集记录与制作准则，智能体也可在制作中调用 `video_update_context` 增量沉淀并实时同步。

### 3. 7 阶段人工审核状态机 + SSE 实时联动
```
① 选题 → ② 梗概对白 → ③ 粗剪视频 → ④ 首尾帧 → ⑤ 动画镜头 → ⑥ 精剪拼接 → ⑦ 成片交付
```
- **严格卡点与任意回退 Loop**：每个阶段等待人工确认；打回时支持重做当前步、回退到任意前置阶段并自动重置下游状态，以及在第 4/5 阶段勾选指定镜头单独重画/重抽。
- **SSE 实时联动（`/api/events`）**：智能体在左侧提交产物后，右侧自动刷新、跳转对应阶段并亮起 **`🔔 待人工审核`** 横幅与标签 **`待审 N`** 徽章。
- **镜头配音 vs 动画时长对照**：在第 4 / 5 阶段自动读取 `timing.json` / `audio/*.wav` / `dialogue.json`，并排展示每镜 **🎙️ 配音 vs 🎬 动画** 比例条，自动预警 **`⚠ 动画偏短`** 与 **`⏱ 留白偏长`**。

---

## 与同类方案对比

| 类别 | 代表工具 | 擅长场景 | `abel-studio` 的差异化优势 |
| :--- | :--- | :--- | :--- |
| **AI 视频生成平台** | Runway、可灵、即梦、Google Flow | 单镜头画质与运镜生成 | 仅面向单镜出片；`abel-studio` 补齐多集连续性记忆、Remotion 精剪与 7 阶段审核状态机 |
| **SaaS 分镜工具** | LTX Studio、Boords | 表单式分镜向导 | 封闭云端并绑定厂商模型；`abel-studio` 本地优先、多模态路由解耦，支持代码级 Remotion 动画与自定义质检 |
| **视频工作流 / 节点工具** | ComfyUI、n8n、Dify | 单镜头像素级控制（ControlNet / LoRA / 本地开源模型）与固定 DAG 批处理 | 静态节点图难以维护动态变化的整片分镜；`abel-studio` 支持边聊边改镜头数、按 TTS 实际时长动态对齐画面、Agent 自动抽帧质检、单镜重抽与跨步回退复用资产，以及跨集沉淀人设/场景 |
| **编程 Agent + Remotion** | Claude Code / Cursor + Skills | Remotion 代码级精准控制 | 纯 CLI/对话导致产物分散；`abel-studio` 提供可视化 7 阶段面板、媒体内联审片、待审 SSE 提醒与音画时长对照条 |

> **与 ComfyUI 是上下游互补关系，而非互斥替代**：ComfyUI 强在单镜头的底层生成控制与本地开源模型生态；`abel-studio` 负责把一整部片子 / 多集内容从剧本、动态分镜、音画卡点、人工审批到 Remotion 成片交付管起来。由于多模态模型路由解耦，ComfyUI 工作流也可以作为底层视频/图像生成后端接入 `abel-studio`。

---

## 快速启动

### 运行环境
- **Node.js `>= 24.22.3`**、**pnpm `11.x`**
- **可选本地 CLI**（完整音视频渲染与质检）：`ffmpeg` / `ffprobe`、`edge-tts`、项目内 `Remotion`
- **本地端口**：`127.0.0.1:3080`（Web UI 与 Agent 后端）、`127.0.0.1:3880`（视频工作台 API、媒体预览与 SSE）

### 一键环境检查与安装（推荐）

```bash
git clone https://github.com/abelqiulu/abel-studio.git
cd abel-studio
chmod +x scripts/setup-abel-studio.sh
./scripts/setup-abel-studio.sh
```

### 启动服务

```bash
node --import tsx/esm apps/cli/src/bin.ts web
```

打开终端输出的 `http://127.0.0.1:3080/?token=...`，在左下角 **「设置 → 模型」** 配置任意兼容的 LLM API Key，即可右键左侧任意项目开启视频创作！

---

## 致谢

本项目基于 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 与 [Cordis](https://github.com/cordiverse/cordis) 开源插件架构构建。
