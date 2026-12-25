"""Word comparison, hiding the answer in hints, and the offline dictionaries."""
import re
import unicodedata
from functools import lru_cache

import nltk
from nltk.corpus import cmudict, wordnet

from .db import ROOT

nltk.data.path.insert(0, str(ROOT / "data" / "nltk"))
BLANK = "_____"

# Crude words only; real definitions are otherwise shown as the dictionary wrote them.
UNSUITABLE = re.compile(r"\b(fuck|shit|cunt|bitch|whore|slut|nigg|fag|porn)", re.I)


def load():
    wordnet.ensure_loaded()
    pronunciations()


@lru_cache(maxsize=1)
def pronunciations():
    return cmudict.dict()


def fold(s):
    """Letters only, lower case, no accents: how spellings are compared."""
    s = s.replace("œ", "oe").replace("æ", "ae").replace("Œ", "oe").replace("Æ", "ae")
    s = unicodedata.normalize("NFD", s)
    return "".join(c for c in s.lower() if c.isalpha())


def known(word):
    return word.lower() in pronunciations() or bool(wordnet.synsets(word.replace(" ", "_")))


def suitable(s):
    return not UNSUITABLE.search(s)


@lru_cache(maxsize=4096)
def _bases(w):
    return {w} | {b for pos in "nvar" if (b := wordnet.morphy(w, pos))}


def _same_family(token, word):
    """True if showing `token` would give away how `word` is spelled."""
    t, w = fold(token), fold(word)
    if not t or not w:
        return False
    if t == w or _bases(t) & _bases(w):
        return True
    if re.fullmatch(re.escape(w) + r"\w?(s|es|ed|er|ers|ing|y|ly|est|ness)", t):
        return True
    if len(w) >= 4 and w in t:
        return True
    shared = 0
    for a, b in zip(t, w):
        if a != b:
            break
        shared += 1
    return shared >= max(4, -(-len(w) * 3 // 4))


def _targets(word):
    parts = re.findall(r"[^\W\d_]+", word)
    return [word] + ([p for p in parts if len(p) > 3] if len(parts) > 1 else [])


def mentions(sentence, word):
    if " " in word or "-" in word:
        return word.lower() in sentence.lower()
    return any(_bases(fold(t)) & _bases(fold(word)) for t in re.findall(r"[^\W\d_]+", sentence))


def hide(sentence, word):
    """Blank out the word and its relatives. Errs on the side of hiding too much."""
    out = re.sub(re.escape(word), BLANK, sentence, flags=re.I) if re.search(r"\W", word) else sentence
    targets = _targets(word)

    def blank(m):
        return BLANK if any(_same_family(m[0], t) for t in targets) else m[0]

    out = re.sub(r"[^\W\d_]+(?:['’][^\W\d_]+)*", blank, out)
    return re.sub(r"\w*_____\w*", BLANK, out)


def wordnet_hints(word, part=None):
    """(definition, sentence) from WordNet; either may be None. part limits it to n, v, a or r."""
    synsets = wordnet.synsets(word.replace(" ", "_"), part)
    # "Paris" should mean the city; "bouquet" shouldn't mean a person. Otherwise most common sense first.
    is_name = word[0].isupper()
    synsets.sort(key=lambda s: bool(s.instance_hypernyms()) != is_name)
    pos = {"n": "noun", "v": "verb", "a": "adjective", "s": "adjective", "r": "adverb"}
    definition = next((f"{pos[s.pos()]}: {s.definition()}" for s in synsets if suitable(s.definition())), None)
    sentence = next(
        (e for s in synsets for e in s.examples()
         if len(e.split()) >= 4 and suitable(e) and mentions(e, word)), None)
    return definition, sentence
