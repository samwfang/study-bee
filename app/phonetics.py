"""Turn dictionary pronunciations into the phoneme symbols the Kokoro voice was trained on."""
import re
import unicodedata

VOWELS = "AIOWYæɑɔəɛɜɪiʊuʌᵊ"
ALLOWED = set(VOWELS + "bdfhjklmnpstvwzðŋɡɹʃʒʤʧθTˈˌ ")

_PAIRS = [
    ("n̩", "ᵊn"), ("l̩", "ᵊl"), ("m̩", "ᵊm"), ("ɹ̩", "əɹ"),
]
_MAP = [
    ("əʊ", "O"), ("oʊ", "O"), ("eɪ", "A"), ("aɪ", "I"), ("aʊ", "W"), ("ɔɪ", "Y"),
    ("tʃ", "ʧ"), ("dʒ", "ʤ"), ("ɝ", "ɜɹ"), ("ɚ", "əɹ"), ("ɫ", "l"), ("ʍ", "w"),
    ("r", "ɹ"), ("g", "ɡ"), ("ɒ", "ɑ"), ("ɾ", "T"), ("ɨ", "ɪ"), ("ʉ", "u"), ("x", "k"),
    ("oɹ", "ɔɹ"), ("o", "O"), ("e", "ɛ"), ("a", "ɑ"), ("ɐ", "ə"),
]


def _stress_before_vowel(s):
    # Dictionaries mark stress before the syllable; Kokoro expects it before the vowel.
    return re.sub(rf"([ˈˌ])([^{VOWELS}ˈˌ ]+)(?=[{VOWELS}])", r"\2\1", s)


def from_ipa(ipa):
    """Kokoro phonemes, or None if the transcription is partial or has sounds we can't map."""
    s = ipa.strip().strip("/[]").strip()
    if not s or s.startswith("-") or s.endswith("-") or "…" in s:
        return None
    s = unicodedata.normalize("NFD", s)
    for a, b in _PAIRS:
        s = s.replace(a, b)
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = re.sub(r"[.()ːˑ‿ʰ'’\-]", "", s)
    for a, b in _MAP:
        s = s.replace(a, b)
    s = re.sub(r"ɜ(?!ɹ)", "ɜɹ", s)
    if not s or set(s) - ALLOWED or not set(s) & set(VOWELS):
        return None
    return _stress_before_vowel(s)


_ARPA = dict(
    AA="ɑ", AE="æ", AH="ʌ", AO="ɔ", AW="W", AY="I", B="b", CH="ʧ", D="d", DH="ð", EH="ɛ",
    ER="ɜɹ", EY="A", F="f", G="ɡ", HH="h", IH="ɪ", IY="i", JH="ʤ", K="k", L="l", M="m",
    N="n", NG="ŋ", OW="O", OY="Y", P="p", R="ɹ", S="s", SH="ʃ", T="t", TH="θ", UH="ʊ",
    UW="u", V="v", W="w", Y="j", Z="z", ZH="ʒ",
)


def from_arpabet(phones):
    out = ""
    for p in phones:
        base, stress = p.rstrip("012"), p[-1]
        sym = {"AH0": "ə", "ER0": "əɹ"}.get(p, _ARPA[base])
        out += {"1": "ˈ", "2": "ˌ"}.get(stress, "") + sym
    return out
