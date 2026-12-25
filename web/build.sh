#!/usr/bin/env bash
# Builds the browser-only version into web/dist: plain files, no server needed. PYTHON needs nltk (requirements.txt has it).
set -euo pipefail
cd "$(dirname "$0")"
python=${PYTHON:-python3}
hf=https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231

fetch() { # name, sha256, url
  if [ ! -e ".cache/$1" ]; then
    curl -fsSL --retry 3 -o ".cache/$1.part" "$3"
    [ -z "$2" ] || echo "$2  .cache/$1.part" | sha256sum -c --quiet
    mv ".cache/$1.part" ".cache/$1"
  fi
}
mkdir -p .cache
pids=()
fetch kokoro.onnx fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478 $hf/onnx/model_quantized.onnx & pids+=($!)
fetch af_heart.bin d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b $hf/voices/af_heart.bin & pids+=($!)
fetch tokenizer.json 77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34 $hf/tokenizer.json & pids+=($!)
fetch vosk.zip 30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498 \
  https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip & pids+=($!)
fetch tatoeba.tsv.bz2 "" https://downloads.tatoeba.org/exports/per_language/eng/eng_sentences.tsv.bz2 & pids+=($!) # updated weekly
fetch vosk-large.zip d9838b4aaa82a75c4a17f5aca300eaca129aaab2a7cbf951bafbb500eb9c4334 \
  https://alphacephei.com/vosk/models/vosk-model-en-us-0.22-lgraph.zip & pids+=($!)
npm ci --silent --no-audit --no-fund & pids+=($!)
for pid in "${pids[@]}"; do wait "$pid"; done

rm -rf dist
mkdir -p dist/{data,models,lib/ort,lib/pdf}
cp ../app/static/* dist/
cp src/*.js dist/ # src/backend.js replaces the server's
cp .cache/{af_heart.bin,tokenizer.json} dist/models/
cp .cache/kokoro.onnx dist/models/kokoro-82m-v1.0-q8.onnx
"$python" build_models.py .cache dist
"$python" build_data.py .cache dist/data

lib=node_modules
cp $lib/onnxruntime-web/dist/{ort.wasm.min.mjs,ort-wasm-simd-threaded.mjs,ort-wasm-simd-threaded.wasm} dist/lib/ort/
cp $lib/pdfjs-dist/build/{pdf,pdf.worker}.min.mjs dist/lib/pdf/
cp $lib/phonemizer/dist/phonemizer.js $lib/heic-to/dist/heic-to.js dist/lib/
cp credits.txt dist/
touch dist/.nojekyll
echo "Built web/dist ($(du -sh dist | cut -f1))"
