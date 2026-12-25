"""Write the offline dictionaries the browser version loads. Usage: build_data.py CACHE_FOLDER OUTPUT_FOLDER"""
import bz2
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from nltk.corpus import wordnet  # noqa: E402

from app import phonetics, text  # noqa: E402

cache, out = map(Path, sys.argv[1:])
(out / "hints").mkdir(parents=True, exist_ok=True)
text.load()

pos_of, names = defaultdict(set), defaultdict(set)
for pos in "nvar":
    for lemma in wordnet.all_lemma_names(pos):
        pos_of[lemma].add(pos)
for s in wordnet.all_synsets():
    for name in s.lemma_names():
        names[name.lower()].add(name)

lines, shards = [], defaultdict(dict)
for lemma in sorted(pos_of):
    proper = names[lemma] and all(n[0].isupper() for n in names[lemma])
    lines.append(f"{lemma}\t{''.join(sorted(pos_of[lemma]))}{'!' if proper else ''}")
    word = lemma.replace("_", " ")
    shard = shards[lemma[0] if "a" <= lemma[0] <= "z" else "0"]
    for pos in pos_of[lemma]:  # "shared" needs only the verb senses of "share"
        shard[f"{lemma}/{pos}"] = hints = text.wordnet_hints(word, pos)
        capital = text.wordnet_hints(word[0].upper() + word[1:], pos)
        # "sully" should mean the verb, not the painter, so names that are also ordinary words need a capital.
        only_names = len(pos_of[lemma]) > 1 and all(s.instance_hypernyms() for s in wordnet.synsets(lemma, pos))
        if only_names:
            del shard[f"{lemma}/{pos}"]
        if only_names or capital != hints:
            shard[f"^{lemma}/{pos}"] = capital

# One everyday sentence per word, written by Tatoeba volunteers: the word itself over its other forms, then about 9 words long.
best = {}
with bz2.open(cache / "tatoeba.tsv.bz2", "rt", encoding="utf-8") as f:
    for line in f:
        sentence = line.rstrip("\n").split("\t")[2]
        length = len(sentence.split())
        if not 5 <= length <= 18 or not text.suitable(sentence):
            continue
        for token in {text.fold(t) for t in re.findall(r"[^\W\d_]+", sentence)}:
            for word in text._bases(token):
                rank = (word != token, abs(length - 9))
                if len(word) > 2 and (word not in best or rank < best[word][0]):
                    best[word] = rank, sentence
for word, (_, sentence) in best.items():
    if word in pos_of or word in text.pronunciations():
        shards[word[0] if "a" <= word[0] <= "z" else "0"]["+" + word] = sentence

compact = dict(ensure_ascii=False, separators=(",", ":"))
(out / "lemmas.txt").write_text("\n".join(lines), encoding="utf-8")
(out / "sounds.txt").write_text(
    "\n".join(f"{w}\t{phonetics.from_arpabet(p[0])}" for w, p in sorted(text.pronunciations().items())), encoding="utf-8")
(out / "irregular.json").write_text(json.dumps({p: wordnet._exception_map[p] for p in "nvar"}, **compact), encoding="utf-8")
for name, shard in shards.items():
    (out / "hints" / f"{name}.json").write_text(json.dumps(shard, **compact), encoding="utf-8")
