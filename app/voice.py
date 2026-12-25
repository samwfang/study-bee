"""Local speech: Kokoro says words, Vosk hears spelled letters. Nothing leaves this machine."""
import io
import json
import re
import threading

import numpy as np
import soundfile as sf

from .db import ROOT

MODELS = ROOT / "models"
VOICE = "af_heart"
_lock = threading.Lock()
_kokoro = _vosk = None


def kokoro():
    global _kokoro
    if _kokoro is None:
        from kokoro_onnx import Kokoro
        _kokoro = Kokoro(str(MODELS / "kokoro-v1.0.onnx"), str(MODELS / "voices-v1.0.bin"))
    return _kokoro


def vosk_model():
    global _vosk
    if _vosk is None:
        from vosk import Model, SetLogLevel
        SetLogLevel(-1)
        _vosk = Model(str(MODELS / "vosk-model-en-us-0.22-lgraph"))
    return _vosk


def load():
    with _lock:
        kokoro()
        vosk_model()


def tidy(samples, rate):
    """Mono, trimmed, evenly loud WAV bytes, so different recordings sound consistent."""
    a = np.asarray(samples, dtype=np.float32)
    if a.ndim > 1:
        a = a.mean(axis=1)
    if not a.size or not np.abs(a).max() > 1e-4:
        raise ValueError("silent audio")
    a = a / np.abs(a).max()
    frame = max(1, rate // 100)
    level = np.array([np.abs(a[i:i + frame]).max() for i in range(0, len(a), frame)])
    loud = np.flatnonzero(level > 0.04)
    a = a[max(0, (loud[0] - 8) * frame):(loud[-1] + 16) * frame]
    voiced = a[np.abs(a) > 0.02]
    a = np.clip(a * min(1.0, 0.18 / np.sqrt(np.mean(voiced ** 2))) * 0.95, -1, 1)
    a = np.concatenate([np.zeros(rate // 10, np.float32), a, np.zeros(rate // 10, np.float32)])
    buf = io.BytesIO()
    sf.write(buf, a, rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def guess_phonemes(text):
    with _lock:
        return kokoro().tokenizer.phonemize(text, "en-us").strip()


def say_phonemes(phonemes, speed=0.85):
    with _lock:
        audio, rate = kokoro().create(phonemes, voice=VOICE, speed=speed, lang="en-us", is_phonemes=True)
    return tidy(audio, rate)


LEAD_IN = "ðə wˈɜɹd ɪz: "  # "The word is:"


def after_lead_in(audio, rate):
    """Drop the lead-in by cutting in the pause after it. None if there is no clear pause."""
    frame = rate // 100  # 10 ms
    quiet = [np.abs(audio[i:i + frame]).max() < 0.02 for i in range(0, len(audio) - frame, frame)]
    best = (0, 0)
    start = None
    for i, q in enumerate([*quiet, False]):
        if q and start is None:
            start = i
        elif not q and start is not None:
            # The lead-in ends at about 0.85 s. Later pauses are inside or after the word itself.
            if 60 <= start <= 115 and i < len(quiet):
                best = max(best, (i - start, i))
            start = None
    length, end = best
    return audio[(end - 6) * frame:] if length >= 8 else None


def say_word(phonemes):
    """Kokoro adds a stray "uh" before a word said on its own, so have it say a phrase and keep the word."""
    for speed in (0.85, 0.8, 0.9):
        with _lock:
            audio, rate = kokoro().create(LEAD_IN + phonemes + ".", voice=VOICE, speed=speed,
                                          lang="en-us", is_phonemes=True)
        word = after_lead_in(audio, rate)
        if word is not None:
            return tidy(word, rate)
    return say_phonemes(phonemes)


def say_sentence(sentence, word, phonemes):
    """Read a sentence, using the dictionary's pronunciation where the word itself appears."""
    parts = re.split(rf"\b({re.escape(word)})\b", sentence, flags=re.I)
    out = []
    for i, part in enumerate(parts):
        if i % 2:
            out.append(phonemes)
        elif re.search(r"\w", part):
            out.append(guess_phonemes(part))
        elif part.strip():
            out.append(part.strip())
    spoken = re.sub(r"\s+([,.;:!?])", r"\1", " ".join(out))
    return say_phonemes(spoken[:500], speed=0.95)


GRAMMAR = json.dumps([*"abcdefghijklmnopqrstuvwxyz", "double", "[unk]"])


class Ear:
    """Turns one stream of speech into letters, updating as each piece of audio arrives."""

    def __init__(self):
        from vosk import KaldiRecognizer
        with _lock:
            model = vosk_model()
        self._rec = KaldiRecognizer(model, 16000, GRAMMAR)
        self._settled = ""

    def hear(self, pcm16k):
        if self._rec.AcceptWaveform(pcm16k):
            self._settled += " " + json.loads(self._rec.Result())["text"]
            return letters_from(self._settled)
        return letters_from(self._settled + " " + json.loads(self._rec.PartialResult())["partial"])

    def finish(self):
        heard = self._settled + " " + json.loads(self._rec.FinalResult())["text"]
        self.reset()
        return letters_from(heard)

    def reset(self):
        self._rec.Reset()
        self._settled = ""


def letters_from(heard):
    out, times = "", 1
    for token in heard.split():
        if token == "double":
            times = 2
        elif len(token) == 1:
            out += token * times
            times = 1
    return out
