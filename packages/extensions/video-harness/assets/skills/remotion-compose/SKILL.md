---
name: remotion-compose
description: 使用 Remotion 将对白、童声配音、首尾帧/真动画片段与动态科普卡片编排并渲染为粗剪（roughcut）或精剪（assembly）MP4。
---

# Remotion 视频合成 Skill

在 `roughcut`（粗剪）与 `assembly`（精剪拼接）阶段调用本 Skill。

## 原则
1. **文字科普卡片必须由 Remotion React 组件渲染**（如对比卡、流程图、得分条），绝不交给视频生成模型画文字。
2. **粗剪阶段（roughcut）**：用首帧草图 / 占位图 + 完整童声配音（`audio/*.wav`）+ 字幕 + 科普卡片快速出片，优先验证逻辑通顺、节奏与停顿。
3. **精剪阶段（assembly）**：把 `clips/shot-*.mp4`（Seedance 或 Flow 生成的真动画片段）替换进 `<OffthreadVideo muted ... />`，对场景切换与卡片入场使用 `spring` / `Easing.inOut(Easing.cubic)` 平滑过渡。

## 执行步骤
1. 调用 `video_project_context` 读取 `remotionTemplateDir` 与 `models.roughcut` 参数（默认 `1280x720`, `24fps`）。
2. 检查 `dialogue.json`、`timing.json` 与 `audio/*.wav` 数量严格一致。
3. 更新 `episode.tsx` 后先执行 `npx tsc --noEmit` 做类型检查。
4. 执行 `npx remotion render episode.tsx EpisodeMain <output.mp4>` 导出 MP4。
5. 渲染完成后，**务必先运行 `video-auto-qc` Skill** 做机器质检，再调用 `video_stage_submit` 送人工审核。
