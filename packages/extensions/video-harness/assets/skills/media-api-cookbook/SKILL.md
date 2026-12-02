---
name: media-api-cookbook
description: 多模态媒体 API 调用案例与排错参考（火山方舟 Seedream 生图、Seedance 首尾帧生视频，以及工作区自定义 api-examples.md 覆写规则）。仅在调试模型接口、更换新版本模型或内置工具报错时加载。
---

# 多模态媒体 API 调用案例库

## 优先顺序
1. **默认直接调用内置工具**：`video_generate_keyframes`（Seedream 首尾帧，支持并发与跳过已有 PNG）和 `video_generate_clips`（Seedance `submit` / `poll`）。不要在未试内置工具前手写临时脚本。
2. **优先检查工作区自定义案例**：若 `<workspaceDir>/.dsh-video/api-examples.md` 存在，先读取该文件，以工作区中用户粘贴的最新 `curl` / 模型 ID / 参数格式为准。
3. **环境变量读取**：从 `<workspaceDir>/.env` 或进程环境读取 `ARK_API_KEY`（备选 `VOLC_ARK_API_KEY`）与 `ARK_BASE_URL`（默认 `https://ark.cn-beijing.volces.com/api/v3`）。

---

## 1. 火山方舟 Seedream（生图 / 多参考图 / 锁首帧生尾帧）

- 接口：`POST ${ARK_BASE_URL}/images/generations`
- 参考图字段 `image`：单图传字符串，多图传字符串数组，支持 `data:image/png;base64,...` 或可访问 URL。生成尾帧时将首帧追加到 `image` 末尾以锁定构图与角色。

```bash
curl -sS -X POST "${ARK_BASE_URL:-https://ark.cn-beijing.volces.com/api/v3}/images/generations" \
  -H "Authorization: Bearer ${ARK_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<imageGen.model，例如 doubao-seedream-5-5-261028>",
    "prompt": "画面描述...",
    "size": "1280x720",
    "response_format": "b64_json",
    "watermark": false,
    "image": [
      "data:image/png;base64,<角色参考图1>",
      "data:image/png;base64,<首帧图，生成尾帧时附加>"
    ]
  }'
```

- 正常返回：`data[0].b64_json`（base64 解码写盘）或 `data[0].url`（下载写盘）。

---

## 2. 火山方舟 Seedance（首尾帧图生视频）

### 2.1 提交任务
- 接口：`POST ${ARK_BASE_URL}/contents/generations/tasks`
- 时长范围通常为 `3`–`12` 秒；常用参数拼在 `text` 末尾：`--dur 5 --rs 720p`。
- **重要（Seedance 2.5 约束）**：使用 `first_frame` / `last_frame` 图生视频或首尾帧模式时，**严禁传 `--ratio`**（画幅由首帧图片决定，传 `--ratio` 会直接返回 HTTP 400）；仅纯文生视频模式才传 `--ratio 16:9`。
- `content` 中的图片项通过 `role` 区分 `first_frame` 与 `last_frame`（可选）。

```bash
curl -sS -X POST "${ARK_BASE_URL:-https://ark.cn-beijing.volces.com/api/v3}/contents/generations/tasks" \
  -H "Authorization: Bearer ${ARK_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<videoGen.model，例如 doubao-seedance-2-5-260628>",
    "content": [
      {
        "type": "text",
        "text": "镜头动作与运镜描述... --dur 5 --rs 720p"
      },
      {
        "type": "image_url",
        "image_url": { "url": "data:image/png;base64,<首帧PNG>" },
        "role": "first_frame"
      },
      {
        "type": "image_url",
        "image_url": { "url": "data:image/png;base64,<尾帧PNG，可选>" },
        "role": "last_frame"
      }
    ]
  }'
```

- 正常返回：`{ "id": "cgt-..." }`（即 `taskId`）。

### 2.2 轮询任务并下载 MP4
- 接口：`GET ${ARK_BASE_URL}/contents/generations/tasks/{task_id}`

```bash
curl -sS -X GET "${ARK_BASE_URL:-https://ark.cn-beijing.volces.com/api/v3}/contents/generations/tasks/${TASK_ID}" \
  -H "Authorization: Bearer ${ARK_API_KEY}"
```

- 状态字段 `status`：
  - `running` / `queued`：生成中，间隔 15–30s 后再查询。
  - `succeeded`：从 `content.video_url` 下载 MP4 到 `episodes/<ep>/clips/<shotId>.mp4`。
  - `failed` / `cancelled`：读取 `error.message` 排查模型 ID、配额、图片大小或内容审核拦截。

---

## 3. 调试避坑清单
1. **单条冒烟优先**：更换模型 ID 或接口参数后，先用单张图 / 单个 5s 镜头测通再批量跑。
2. **禁止无缓冲后台静默**：若确需临时运行 Python 脚本调试，必须加 `python3 -u` 或 `print(..., flush=True)`，避免后台无输出导致误判卡死。
3. **避免 `sleep` 死循环**：单条 bash 命令默认 60s 超时；优先用 `video_generate_clips` 的 `poll` 按需查询，不要连续 `sleep 60` / `sleep 240`。
4. **沉淀新接口**：测通新模型或新厂商接口后，建议把可用 `curl` 写入 `<workspaceDir>/.dsh-video/api-examples.md`，方便后续剧集直接复用。
