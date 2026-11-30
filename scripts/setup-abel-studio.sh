#!/usr/bin/env bash
set -euo pipefail

echo "🎬 abel-studio 环境检查与依赖安装"
echo "========================================"

# 1. Check Node.js >= 24.22.3
if ! command -v node >/dev/null 2>&1; then
  echo "❌ 未检测到 Node.js，请先安装 Node.js >= 24.22.3（推荐 https://nodejs.org 或 nvm install 24）"
  exit 1
fi
NODE_VER=$(node -v)
echo "✅ Node.js: $NODE_VER"

# 2. Check pnpm
if ! command -v pnpm >/dev/null 2>&1; then
  echo "⏳ 未检测到 pnpm，尝试通过 corepack 启用..."
  corepack enable || npm install -g pnpm@11
fi
echo "✅ pnpm: $(pnpm -v)"

# 3. Check / install ffmpeg & ffprobe (for video_auto_qc & video assembly)
if command -v ffmpeg >/dev/null 2>&1 && command -v ffprobe >/dev/null 2>&1; then
  echo "✅ ffmpeg / ffprobe 已安装"
else
  echo "⚠️ 未检测到 ffmpeg / ffprobe（用于自动机器质检与音视频合成）"
  if command -v brew >/dev/null 2>&1; then
    echo "   正在通过 Homebrew 安装 ffmpeg..."
    brew install ffmpeg || echo "   ⚠️ 自动安装失败，请手动执行: brew install ffmpeg"
  elif command -v apt-get >/dev/null 2>&1; then
    echo "   请执行: sudo apt-get update && sudo apt-get install -y ffmpeg"
  else
    echo "   请手动安装 ffmpeg: https://ffmpeg.org/download.html"
  fi
fi

# 4. Check / install edge-tts (for free neural Chinese TTS voiceovers)
if command -v edge-tts >/dev/null 2>&1; then
  echo "✅ edge-tts 已安装"
else
  echo "⚠️ 未检测到 edge-tts（用于免费神经语音配音）"
  if command -v pip3 >/dev/null 2>&1; then
    echo "   正在安装 edge-tts..."
    pip3 install --user edge-tts || echo "   ⚠️ 自动安装失败，请手动执行: pip3 install --user edge-tts"
  else
    echo "   请安装 Python 3 后执行: pip3 install --user edge-tts"
  fi
fi

# 5. Install workspace JS dependencies & build
echo ""
echo "📦 安装项目依赖 (pnpm install)..."
pnpm install

echo ""
echo "🔨 构建 abel-studio (pnpm run build)..."
pnpm run build

echo ""
echo "========================================"
echo "🎉 abel-studio 安装完成！运行以下命令启动："
echo "   node --import tsx/esm apps/cli/src/bin.ts web"
