# 🎬 abel-studio

**Local-first AI Video Production Studio / AI 视频制片工作台**

`abel-studio` 是基于开源插件化智能体底座 [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)（Cordis）二次开发的**多项目 AI 视频创作 IDE**。它将「左侧对话式智能体创作」与「右侧 7 阶段视频制片工作台 + 人工审核卡点 + 全局素材上下文」深度融合，专为需要**人设一致、剧情连续、可控打回返工**的系列短视频/科普动画创作打造。

---

## 核心特性

### 1. 工作区即视频项目（Workspace-bound）
- **显式标记切换**：在左侧任意工作区右键 / 点击 `...` 选择 **「🎬 标记为视频项目」**，项目行立即亮起绿色 `🎬 视频` 徽章；支持随时 **「取消视频项目标记」**（仅重命名为 `.disabled`，不删除任何素材与剧集文件）。
- **视频项目默认展开右侧工作台**：进入已标记为视频项目的会话时，宽屏下自动展开右侧 **`视频工作台`** 面板（窄屏自动保护，不遮挡中间对话框）。
- **对话式引导配置多模态厂商**：首次标记为视频项目且尚未配置模型路由时，自动开启一个引导会话，通过对话一步步配好编剧 LLM、首尾帧生图、视频生成、TTS 配音与项目 `.env` 密钥。

### 2. 全局素材与上下文托管（自动注入 System Prompt）
- 每个视频项目在目录下维护独立的 `.dsh-video/project.yaml`，统一托管：
  - **人物与场景资产**：固定外观描述锚点（Prompt）+ 标准三视图/参考图路径；
  - **角色配音参数**：音色、音高、语速与样带路径；
  - **多模态模型路由**：编剧 LLM、粗剪引擎（Remotion）、首尾帧生图（Seedream / 人工导入）、视频生成（Seedance / Google Flow 人工模式）、配音引擎（Edge-TTS / 火山语音）分别独立配置；
  - **历史剧集记忆**：自动挂载项目剧集记录与制作准则。
- 每次对话自动将当前工作区全局上下文注入智能体 System Prompt；智能体也可在制作过程中调用 `video_update_context` 增量沉淀新角色、参考图或定稿记录，并实时刷新。

### 3. 7 阶段人工审核状态机 + SSE 实时联动
```
① 选题 → ② 梗概对白 → ③ 粗剪视频 → ④ 首尾帧 → ⑤ 动画镜头 → ⑥ 精剪拼接 → ⑦ 成片交付
```
- **严格人工卡点**：每个阶段产出后进入 `waiting_review`，支持 **「✅ 审核通过，走下一步」**、**「打回重做当前步」**、**「回退到任意前置阶段并重置下游状态」**，以及第 4/5 阶段**勾选指定镜头单独重画/重抽**。
- **SSE 实时联动（`/api/events`）**：智能体在左侧聊天调用工具提交产物后，右侧工作台自动刷新并切到对应阶段，顶部亮起 **`🔔 待人工审核`** 横幅，标签页标题同步亮起 **`待审 N`** 徽章。
- **镜头配音 vs 动画时长对照视图**：在第 4（首尾帧）与第 5（动画镜头）阶段，自动读取 `timing.json` / `audio/*.wav` / `dialogue.json`，并排展示每镜的 **🎙️ 配音时长 vs 🎬 动画时长** 比例条，自动标出 `✓ 对齐`、`⚠ 动画偏短`、`⏱ 留白偏长`。

---

## 核心新增模块

| 模块路径 | 类型 | 职责 |
| :--- | :--- | :--- |
| `packages/extensions/video-harness` | Host 插件 | 10 个视频制片工具（`video_*`）、3 个内置 Skills（`remotion-compose` / `video-auto-qc` / `script-continuity`）、System Prompt 注入、Provider 路由与本地审核/媒体/SSE 服务（端口 `3880`） |
| `packages/client/ui-sidebar-video-studio` | Client 插件 | 右侧原生「视频工作台」面板（7 阶段仪表盘、全局素材上下文、SSE 实时联动、音画时长对照视图）与 `abel-studio` 品牌标识 |
| `packages/client/ui-workspace` | Client 扩展 | 左侧项目列表 `🎬 视频` 徽章、右键/菜单「标记/取消视频项目」与首次引导会话触发 |

---

## 运行环境与依赖

- **Node.js `>= 24.22.3`**、**pnpm `11.x`**
- **本地端口**：`127.0.0.1:3080`（Web UI 与 Agent 后端）、`127.0.0.1:3880`（视频工作台 API、媒体预览与 SSE）
- **可选本地 CLI**（执行完整音视频流水线时）：`ffmpeg` / `ffprobe`、`edge-tts`、项目内 `Remotion`
- **模型配置**：启动后在左下角 **「设置 → 模型」** 中配置任意 OpenAI / Anthropic / Gemini / DeepSeek 兼容 LLM Key；多模态生图/生视频厂商可在项目内通过对话引导配置。

---

## 快速启动

### 一键环境检查与安装（推荐）

本项目内置了环境检测与依赖安装脚本，会自动检查 Node.js / pnpm，并按需安装视频流水线所需的 `ffmpeg` 与 `edge-tts`：

```bash
chmod +x scripts/setup-abel-studio.sh
./scripts/setup-abel-studio.sh
```

### 手动启动

```bash
# 1. 安装依赖
pnpm install

# 2. 全量构建
pnpm run build

# 3. 启动 abel-studio Web 工作台（默认监听 127.0.0.1:3080）
node --import tsx/esm apps/cli/src/bin.ts web
```

---

## 致谢

本项目基于 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 开源底座构建，遵循其上游开源协议。
