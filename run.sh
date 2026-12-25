#!/usr/bin/env bash
# Sets everything up the first time (about 500 MB of voice models), then starts the app.
set -euo pipefail
cd "$(dirname "$0")"

[ -x .venv/bin/python ] || python3 -m venv .venv
if [ requirements.txt -nt .venv/.installed ]; then
  .venv/bin/pip install -q -r requirements.txt
  touch .venv/.installed
fi

mkdir -p models data
fetch() { [ -e "$1" ] || { echo "Downloading $(basename "$1")..."; curl -fL --progress-bar -o "$1.part" "$2"; mv "$1.part" "$1"; }; }
kokoro=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
fetch models/kokoro-v1.0.onnx "$kokoro/kokoro-v1.0.onnx"
fetch models/voices-v1.0.bin "$kokoro/voices-v1.0.bin"
if [ ! -d models/vosk-model-en-us-0.22-lgraph ]; then
  fetch models/vosk.zip https://alphacephei.com/vosk/models/vosk-model-en-us-0.22-lgraph.zip
  .venv/bin/python -m zipfile -e models/vosk.zip models && rm models/vosk.zip
fi
[ -d data/nltk/corpora/cmudict ] && [ -e data/nltk/corpora/wordnet.zip ] ||
  .venv/bin/python -W ignore -m nltk.downloader -q -d data/nltk wordnet cmudict

# Optional keys: see .env.example
if [ -f .env ]; then set -a; . ./.env; set +a; fi

echo "Open http://localhost:${PORT:-8000}"
exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "${PORT:-8000}" --log-level warning
