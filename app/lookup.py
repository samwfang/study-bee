"""Find a trustworthy pronunciation for a word, plus one definition and one sentence.

Pronunciation, best first:
  webster    Merriam-Webster recording (needs a free key in MW_API_KEY)
  recording  person saying it, from Wiktionary / Wikimedia Commons, US accent. Wikimedia asks
             automated clients for contact details, so this is off until WIKI_CONTACT is set
  phonetics  Kokoro reading a dictionary's phonetic spelling (Wiktionary if on, then Free
             Dictionary's US entry, CMUdict, Free Dictionary's unlabelled entry)
  recording  person with another accent
  guess      Kokoro working it out from the spelling; labelled as unverified
"""
import hashlib
import io
import logging
import os
import queue
import re
import threading
import time
import urllib.parse

import httpx
import soundfile as sf

from . import phonetics, text, voice
from .db import AUDIO, connect

log = logging.getLogger("bee")
http = httpx.Client(timeout=12, follow_redirects=True,
                    headers={"User-Agent": "spelling-practice-prototype/0.1"})
US = re.compile(r"\b(US|USA|GA|GenAm|General American|American|California|North Carolina|Texas|Ohio)\b", re.I)
OTHER = re.compile(r"\b(UK|RP|British|England|Australia|AU|AusE|NZ|New Zealand|India|Indic|Scotland|"
                   r"Ireland|Canada|CA|South Africa|Philippines|Singapore)\b", re.I)


def settings():
    """Which optional sources are on. Words are looked up again when this changes."""
    return "v3 " + " ".join(k for k in ("MW_API_KEY", "WIKI_CONTACT") if os.environ.get(k))


_wikimedia_lock = threading.Lock()


def get_wikimedia(url, **kw):
    """One request at a time, under 5 a second, with contact details, as their robot policy asks."""
    agent = f"spelling-practice-prototype/0.1 ({os.environ['WIKI_CONTACT']})"
    with _wikimedia_lock:
        time.sleep(0.25)
        return get(url, headers={"User-Agent": agent}, **kw)


def get(url, **kw):
    for attempt in range(3):
        r = http.get(url, **kw)
        if r.status_code != 429 or attempt == 2:
            break
        wait = r.headers.get("retry-after", "")
        time.sleep(min(int(wait) if wait.isdigit() else 2 * (attempt + 1), 8))
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return r


# --- Wiktionary -------------------------------------------------------------

def _accent_rank(label):
    return 0 if US.search(label) else 2 if OTHER.search(label) else 1


def _template_args(line, name):
    for body in re.findall(r"\{\{" + name + r"\|en\|((?:[^{}]|\{\{[^{}]*\}\})*)\}\}", line):
        args = re.split(r"\|(?![^\[]*\]\])", body)
        yield ([a.strip() for a in args if not re.match(r"\w+=", a)],
               " ".join(a for a in args if re.match(r"(a|aa|q|qq)\d*=", a)))


def _plain(wikitext):
    s = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", wikitext)
    s = re.sub(r"'{2,}|<[^>]*>", "", s)
    return None if re.search(r"[{}\[\]<>|]", s) else s.strip()


def parse_wiktionary(page, word):
    """{'audio': [(rank, file)], 'ipa': [(rank, ipa)], 'sentence': str|None}, best first."""
    m = re.search(r"^==\s*English\s*==\s*$(.*?)(?=^==[^=]|\Z)", page, re.M | re.S)
    found = {"audio": [], "ipa": [], "sentence": None}
    if not m:
        return found
    for line in m[1].splitlines():
        for args, label in _template_args(line, "audio"):
            # Skip clips of a longer phrase: the file must be named after just this word.
            stem = args[0].rsplit(".", 1)[0] if args else ""
            tail = re.sub(r"^(LL-.*?\)-.*?-|en-?(us|uk|gb|au|ca)?-(?:\w+-)?)", "", stem, flags=re.I)
            if text.fold(tail) == text.fold(word) or text.fold(stem).removeprefix("en") in (
                    text.fold(word), "us" + text.fold(word)):
                rank = _accent_rank(label + (" US" if re.match(r"en-us", stem, re.I) else ""))
                found["audio"].append((rank, args[0]))
        for args, label in _template_args(line, "IPA"):
            found["ipa"] += [(_accent_rank(label), a) for a in args if a.startswith("/")]
        if not found["sentence"]:
            for name in ("ux", "uxi"):
                for args, _ in _template_args(line, name):
                    s = _plain(args[0]) if args else None
                    if s and 4 <= len(s.split()) <= 25 and text.suitable(s) and text.mentions(s, word):
                        found["sentence"] = s
                        break
    found["audio"].sort(key=lambda x: x[0])
    found["ipa"].sort(key=lambda x: x[0])
    return found


def wiktionary(word):
    if not os.environ.get("WIKI_CONTACT"):
        return parse_wiktionary("", word), None
    for title in dict.fromkeys([word, word.lower(), word.capitalize()]):
        r = get_wikimedia("https://en.wiktionary.org/w/api.php", params=dict(
            action="parse", page=title, prop="wikitext", format="json", formatversion=2, redirects=1))
        page = r.json().get("parse", {}).get("wikitext", "") if r else ""
        if re.search(r"^==\s*English\s*==", page, re.M):
            url = "https://en.wiktionary.org/wiki/" + urllib.parse.quote(title.replace(" ", "_"))
            return parse_wiktionary(page, word), url
    return parse_wiktionary("", word), None


def commons_audio(filename):
    r = get_wikimedia("https://commons.wikimedia.org/wiki/Special:FilePath/" + urllib.parse.quote(filename))
    return decode(r.content) if r else None


def decode(data):
    samples, rate = sf.read(io.BytesIO(data))
    if len(samples) > rate * 8:
        raise ValueError("clip too long to be a single word")
    return voice.tidy(samples, rate)


# --- Merriam-Webster (optional) ---------------------------------------------

def webster_audio_url(entries, word):
    for e in entries:
        if not isinstance(e, dict):
            continue  # unknown words return a list of suggestions
        hwi = e.get("hwi", {})
        if text.fold(hwi.get("hw", "")) != text.fold(word):
            continue
        for p in hwi.get("prs", []):
            if clip := p.get("sound", {}).get("audio"):
                folder = ("bix" if clip.startswith("bix") else "gg" if clip.startswith("gg")
                          else clip[0] if clip[0].isalpha() else "number")
                return f"https://media.merriam-webster.com/audio/prons/en/us/mp3/{folder}/{clip}.mp3"


def _webster_plain(s):
    """Merriam-Webster markup to plain text, keeping every word of the definition."""
    s = re.sub(r"\{dx(_\w+)?\}.*?\{/dx\1?\}", "", s)                    # "see also" notes
    s = re.sub(r"\{(?:sx|a_link|d_link|i_link|et_link|mat|dxt)\|([^|}]*)[^}]*\}", r"\1", s)
    s = s.replace("{bc}", ": ").replace("{ldquo}", "\u201c").replace("{rdquo}", "\u201d")
    s = re.sub(r"\{[^}]*\}", "", s)
    return re.sub(r"\s+", " ", re.sub(r"\s+([,;:.])", r"\1", s)).strip(" :")


def _definition_texts(node):
    """Every ["text" | "vis", value] pair under an entry's "def", in dictionary order."""
    if isinstance(node, list) and len(node) == 2 and node[0] in ("text", "vis"):
        yield node
    elif isinstance(node, (list, dict)):
        for child in node.values() if isinstance(node, dict) else node:
            yield from _definition_texts(child)


def webster_text(entries, word):
    """(definition, sentence): the first sense in full, not the abridged "shortdef"."""
    definition = sentence = None
    entries = [e for e in entries if isinstance(e, dict)]
    matches = ([e for e in entries if text.fold(e.get("hwi", {}).get("hw", "")) == text.fold(word)]
               or [e for e in entries if word.lower() in [s.lower() for s in e.get("meta", {}).get("stems", [])]][:1])
    for e in matches:
        for kind, value in _definition_texts(e.get("def", [])):
            if kind == "text" and not definition and (d := _webster_plain(value)):
                definition = f"{e['fl']}: {d}" if e.get("fl") else d
            if kind == "vis" and not sentence:
                sentence = next((s for v in value if len((s := _webster_plain(v["t"])).split()) >= 4
                                 and text.suitable(s) and text.mentions(s, word)), None)
        if not definition and e.get("shortdef"):
            definition = f"{e['fl']}: {e['shortdef'][0]}" if e.get("fl") else e["shortdef"][0]
    return definition, sentence


def webster_entries(word):
    key = os.environ.get("MW_API_KEY")
    if not key:
        return []
    r = get("https://www.dictionaryapi.com/api/v3/references/collegiate/json/"
            + urllib.parse.quote(word), params={"key": key})
    return r.json() if r else []  # a rejected key returns plain text, so .json() raises ValueError


def webster_audio(entries, word):
    url = webster_audio_url(entries, word)
    clip = get(url) if url else None
    return decode(clip.content) if clip else None


# --- Putting it together ----------------------------------------------------

def look_up(word):
    failed = False

    def attempt(fn, *args, default=None):
        nonlocal failed
        try:
            return fn(*args)
        except (httpx.HTTPError, ValueError, sf.LibsndfileError) as e:
            # Never log the URL: it can carry the Merriam-Webster key.
            log.warning("%s failed for %r: %s", fn.__name__, word, type(e).__name__)
            failed = failed or isinstance(e, httpx.HTTPError)
            return default

    wik, page_url = attempt(wiktionary, word, default=(parse_wiktionary("", word), None))

    free = attempt(free_dictionary, word, default=NOTHING)
    ipa, phonemes, phonetic_url = pick_phonetics(word, wik["ipa"], page_url, free)
    verified = bool(phonemes)
    phonemes = phonemes or voice.guess_phonemes(word)

    audio = source = url = None
    entries = attempt(webster_entries, word, default=[])
    if audio := attempt(webster_audio, entries, word):
        source, url = "webster", "https://www.merriam-webster.com/dictionary/" + urllib.parse.quote(word)

    def try_recordings(ranks):
        for rank, name in [a for a in wik["audio"] if a[0] in ranks][:2]:
            if clip := attempt(commons_audio, name):
                return clip

    if not audio and (audio := try_recordings((0, 1))):
        source, url = "recording", page_url
    if not audio and not verified and (audio := try_recordings((2,))):
        source, url = "recording", page_url
    if not audio:
        audio = voice.say_word(phonemes)
        source, url = ("phonetics", phonetic_url) if verified else ("guess", None)

    # Dictionary definitions are used word for word. WordNet is only for words neither one has.
    definition, sentence = webster_text(entries, word)
    plain_definition, plain_sentence = text.wordnet_hints(word)
    definition = definition or free["definition"] or plain_definition
    sentence = sentence or plain_sentence or free["sentence"] or wik["sentence"] or attempt(tatoeba, word)
    return dict(text=word, source=source, source_url=url, ipa=ipa, phonemes=phonemes,
                definition=definition, sentence=sentence,
                complete=int(not failed), settings=settings()), audio


NOTHING = dict(definition=None, sentence=None, ipa=[], url=None)


def free_dictionary(word):
    r = get("https://api.dictionaryapi.dev/api/v2/entries/en/" + urllib.parse.quote(word))
    if not r:
        return NOTHING
    entries = r.json()
    defs = [d for e in entries for m in e["meanings"] for d in m["definitions"]]
    definition = next((f"{m['partOfSpeech']}: {d['definition']}" for e in entries for m in e["meanings"]
                       for d in m["definitions"] if text.suitable(d["definition"])), None)
    sentence = next((d["example"] for d in defs if d.get("example") and len(d["example"].split()) >= 4
                     and text.suitable(d["example"]) and text.mentions(d["example"], word)), None)
    ipa = []
    for e in entries:
        for p in e.get("phonetics", []):
            accent = re.search(r"-(\w+)\.mp3$", p.get("audio") or "")
            if p.get("text"):
                ipa.append((accent[1] if accent else None, p["text"]))
    return dict(definition=definition, sentence=sentence, ipa=ipa, url=(entries[0].get("sourceUrls") or [None])[0])


_tatoeba_lock = threading.Lock()


def tatoeba(word):
    """A short everyday sentence written by a volunteer, or None."""
    with _tatoeba_lock:
        time.sleep(1)
        r = get("https://tatoeba.org/en/api_v0/search", params={
            "from": "eng", "query": f'="{word}"', "sort": "relevance", "word_count_min": 5})
    found = [x["text"] for x in (r.json().get("results", []) if r else [])]
    found = [s for s in found if len(s.split()) <= 18 and text.suitable(s) and text.mentions(s, word)]
    return found[0] if found else None


def pick_phonetics(word, wiktionary_ipa, wiktionary_url, free):
    """(ipa, phonemes, source url), preferring transcriptions known to be American."""
    def first(candidates, url):
        return next(((i, p, url) for i in candidates if (p := phonetics.from_ipa(i))), None)

    cmu = text.pronunciations().get(word.lower())
    return (first([i for rank, i in wiktionary_ipa if rank < 2], wiktionary_url)
            or first([i for accent, i in free["ipa"] if accent == "us"], free["url"])
            or (cmu and (None, phonetics.from_arpabet(cmu[0]), "http://www.speech.cs.cmu.edu/cgi-bin/cmudict"))
            or first([i for accent, i in free["ipa"] if accent is None], free["url"])
            or first([i for _, i in wiktionary_ipa], wiktionary_url)
            or first([i for _, i in free["ipa"]], free["url"])
            or (None, None, None))


_locks, _locks_guard = {}, threading.Lock()
_tried_this_run = set()


def _cached(word):
    with connect() as con:
        row = con.execute("SELECT * FROM lexicon WHERE text = ?", (word,)).fetchone()
    if row and (AUDIO / row["audio"]).exists() and row["settings"] == settings() and (row["complete"] or word.lower() in _tried_this_run):
        return row


def ensure(word):
    """The word's lexicon row, looked up and cached on first use."""
    if row := _cached(word):
        return row
    with _locks_guard:
        lock = _locks.setdefault(word.lower(), threading.Lock())
    with lock:
        if row := _cached(word):
            return row
        entry, audio = look_up(word)
        name = hashlib.sha1(word.lower().encode()).hexdigest()[:16]
        entry["audio"] = name + ".wav"
        (AUDIO / f"{name}.wav").write_bytes(audio)
        for kind in ("sentence", "definition"):
            (AUDIO / f"{name}-{kind}.wav").unlink(missing_ok=True)
        cols = list(entry)
        with connect() as con:
            con.execute(f"INSERT OR REPLACE INTO lexicon ({','.join(cols)}) "
                        f"VALUES ({','.join(':' + c for c in cols)})", entry)
        _tried_this_run.add(word.lower())
        return _cached(word)


def hint_audio(row, kind):
    path = AUDIO / row["audio"].replace(".wav", f"-{kind}.wav")
    if not path.exists():
        path.write_bytes(voice.say_sentence(row[kind], row["text"], row["phonemes"]))
    return path


_queue = queue.Queue()


def prepare(words):
    """Look words up in the background so the quiz never waits."""
    for w in words:
        _queue.put(w)


def worker():
    while True:
        word = _queue.get()
        try:
            if not _cached(word):
                ensure(word)
                time.sleep(0.3)  # be gentle with the free services
        except Exception:
            log.exception("could not prepare %r", word)
