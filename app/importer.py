"""Pull a word list out of a photo or PDF. The result is always reviewed before saving."""
import io
import re
import threading

import numpy as np
import pdfplumber
import pypdfium2
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

from .text import known

register_heif_opener()  # iPhone photos
_lock = threading.Lock()  # neither pdfium nor the OCR engine is thread-safe
_ocr = None
MAX_PAGES = 30
WORD = re.compile(r"[^\W\d_]+(?:['’ -][^\W\d_]+)*")
NUMBER = re.compile(r"^\(?\d{1,4}(?:[.):]\s*|\s+)|(?<=\s)\(?\d{1,4}[.)]\s*")


def read_file(data):
    with _lock:
        pieces = _from_pdf(data) if data[:1024].find(b"%PDF-") >= 0 else _from_image(Image.open(io.BytesIO(data)))
    return pick_words(pieces)


def _from_image(img):
    global _ocr
    if _ocr is None:
        from rapidocr import RapidOCR
        _ocr = RapidOCR()
    img = ImageOps.exif_transpose(img).convert("RGB")
    img.thumbnail((3000, 3000))
    result = _ocr(np.array(img)[:, :, ::-1])
    return list(result.txts or [])


def _from_pdf(data):
    pieces = []
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        for n, page in enumerate(pdf.pages[:MAX_PAGES]):
            found = _segments(page.extract_words())
            if found:
                pieces += found
            else:  # a scan: no text layer, so read the picture
                doc = pypdfium2.PdfDocument(data)
                pieces += _from_image(doc[n].render(scale=200 / 72).to_pil())
                doc.close()
    return pieces


def _segments(words):
    """Join words into phrases, breaking at line ends and at column-sized gaps."""
    out, last = [], None
    for w in sorted(words, key=lambda w: (round(w["bottom"] / 4), w["x0"])):
        size = w["bottom"] - w["top"]
        if last and abs(w["bottom"] - last["bottom"]) < size / 2 and 0 <= w["x0"] - last["x1"] < size * 0.8:
            out[-1] += " " + w["text"]
        else:
            out.append(w["text"])
        last = w
    return out


def _clean(s):
    return s.strip(" \t.,;:!?*•·▪●○◦☐□✓–—-_\"“”()[]").replace("’", "'")


def pick_words(pieces):
    """Split text into {words, unsure, skipped}. Nothing is dropped silently."""
    words, skipped = [], []
    for piece in pieces:
        for part in NUMBER.split(piece):
            part = part.strip()
            if not re.search(r"[^\W\d_]", part):
                continue
            m = re.match(r"(.+?)(?:\s+[-–—=]\s+|\s*:\s*|\s*[–—=]\s*|\t|\s*\()(.*)$", part)
            if m:  # "word - meaning", or "Week 1: word, word"
                part = m[2] if "," in m[2] and len(m[1].split()) <= 3 and ":" in part else m[1]
                if not m[2].strip() and ":" in piece:
                    skipped.append(piece)  # a heading such as "Words:"
                    continue
            items = [c for c in map(_clean, re.split(r"[,;/]", part)) if c]
            if any(len(i.split()) > 3 for i in items):
                skipped.append(part)
                continue
            for item in items:
                if WORD.fullmatch(item) and (" " not in item or known(item)) and len(item) > 1:
                    words.append(normalise(item))
                else:
                    skipped.append(item)
    words = list({w.lower(): w for w in reversed(words)}.values())[::-1]
    return dict(words=words, unsure=[w for w in words if not known(w)], skipped=list(dict.fromkeys(skipped)))


def normalise(word):
    """Lists often capitalise every line; only keep capitals the dictionary knows."""
    from nltk.corpus import wordnet
    word = " ".join(word.replace("’", "'").split())
    if word.islower():
        return word
    names = {l.name() for s in wordnet.synsets(word.replace(" ", "_")) for l in s.lemmas()
             if l.name().lower() == word.lower().replace(" ", "_")}
    proper = names and all(n[0].isupper() for n in names)
    return (word.title() if word.isupper() else word) if proper else word.lower()
