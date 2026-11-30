---
name: video-auto-qc
description: 视频机器审核 Skill：在粗剪、镜头生成与精剪送人工审核前，自动检测帧率、时间戳、音画轨道、低运动/疑似跳变区间与坏帧。
---

# 视频机器质检 Skill（Auto-QC）

每次生成 `roughcut`、`clips` 或 `assembly` 成片后，在推送到微信/本地 Web 审核台之前，先执行机器审核。

## 审核清单
1. **基础轨道核验**：调用 `video_auto_qc` 工具，确认：
   - MP4 文件存在且体积正常（> 10 KB）
   - 存在有效视频流（且帧率符合项目配置，如 24fps）
   - 粗剪/精剪成片必须包含音频流（`NO_AUDIO_STREAM` 视为需复核）
2. **连贯性与时间戳检查**（如环境已安装 OpenCV）：
   - 运行项目自带的 `动画连贯性检查.py <video.mp4> --output qc.csv --check-timing`
   - 重点排查 `运动跳变待复核` 和 `时间戳间隔待复核`；区分“正常切镜/有效停顿”与“角色变形/坏帧”。
3. **准入门槛**：
   - 若 `passed === false`（存在 `error` 级问题），**禁止直接送人工审核**，先定位修复并重新渲染；
   - 若仅含 `warning`，将 `qcReport` 附在 `video_stage_submit` 中一并推送给审核人决策。
