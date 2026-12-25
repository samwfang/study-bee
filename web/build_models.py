"""Repack the listening and photo-reading models for the browser. Usage: build_models.py CACHE_FOLDER DIST_FOLDER"""
import base64
import gzip
import hashlib
import json
import re
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

cache, dist = map(Path, sys.argv[1:])
out = dist / "models"

# vosk-browser wants a .tar.gz with one folder inside.
def repack(source, target):
    with zipfile.ZipFile(cache / source) as z, gzip.open(out / target, "wb", 6) as gz, tarfile.open(fileobj=gz, mode="w") as tar:
        for info in z.infolist():
            entry = tarfile.TarInfo("model/" + info.filename.split("/", 1)[1])
            if info.is_dir():
                entry.type, entry.mode = tarfile.DIRTYPE, 0o755
                tar.addfile(entry)
            else:
                entry.size = info.file_size
                with z.open(info) as f:
                    tar.addfile(entry, f)


repack("vosk.zip", "vosk-small-en-us-0.15.tar.gz")
repack("vosk-large.zip", "vosk-lgraph-en-us-0.22.tar.gz")

# vosk-browser keeps every model in one store and loads all of it each time. Give each model its own.
library = (Path(__file__).parent / "node_modules/vosk-browser/dist/vosk.js").read_text(encoding="utf-8")
packed = max(re.findall(r"'([A-Za-z0-9+/=]{1000,})'", library), key=len)
worker = base64.b64decode(packed)
shared, separate = b'storagePath = "/vosk";', rb'storagePath = "/vosk" + modelUrl.replace(/[\W]/g, "_");'
assert worker.count(shared) == 1
library = library.replace(packed, base64.b64encode(worker.replace(shared, separate)).decode())
(dist / "lib/vosk.js").write_text(library, encoding="utf-8")

# The same photo-reading models the Python version uses, straight from its package.
wheels = list(cache.glob("rapidocr-*.whl"))
if not wheels:
    subprocess.run([sys.executable, "-m", "pip", "download", "-q", "--no-deps", "--only-binary=:all:",
                    "-d", cache, "rapidocr==3.10.1"], check=True)
    wheels = list(cache.glob("rapidocr-*.whl"))
SHA = {"find": ("PP-OCRv6_det_small", "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f"),
       "read": ("PP-OCRv6_rec_small", "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884")}
with zipfile.ZipFile(wheels[0]) as z:
    for name, (model, sha) in SHA.items():
        data = z.read(f"rapidocr/models/{model}.onnx")
        if hashlib.sha256(data).hexdigest() != sha:
            sys.exit(f"{model} is not the expected file")
        (out / f"ocr-{name}.onnx").write_bytes(data)


def fields(buf):
    """(number, value) for each field of a protobuf message."""
    at = 0

    def varint():
        nonlocal at
        value = shift = 0
        while True:
            byte = buf[at]
            at += 1
            value |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                return value
    while at < len(buf):
        tag = varint()
        kind = tag & 7
        size = {1: 8, 5: 4}.get(kind) or varint()
        if kind == 0:
            yield tag >> 3, size
        else:
            yield tag >> 3, buf[at:at + size]
            at += size


# The letters each output stands for are stored in the model's metadata (ModelProto field 14).
meta = [dict(fields(value)) for number, value in fields(memoryview(data)) if number == 14]
letters = next(bytes(m[2]).decode() for m in meta if bytes(m[1]) == b"character").splitlines()
assert len(letters) == 18708
(out / "ocr-letters.json").write_text(json.dumps(letters, ensure_ascii=False), encoding="utf-8")
