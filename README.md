# Spelling practice

Run `./run.sh`, then open http://localhost:8000. The first run on a new computer downloads about 500 MB.

- **Pronunciation** (`app/lookup.py`): Merriam-Webster recording → Wiktionary recording → Kokoro voice reading
  dictionary phonetics → Kokoro guessing (labelled). Recordings are optional; see `.env.example`.
- **Definitions**: the first full sense from Merriam-Webster, else Free Dictionary, word for word. WordNet only if
  neither has the word.
- **Spelling aloud** (`app/voice.py`, `app/static/mic.js`): Vosk, streaming, on this computer. The mic button leaves
  the microphone on; holding space listens while held; Esc clears.
- **Photo/PDF import** (`app/importer.py`): RapidOCR, on this computer.
- **Modes and repeats** (`app/quiz.py`): each mode keeps its own place. Flags decide what comes back: red after 4 other
  words and then 10 more, yellow after 10. A miss turns a word red; clearing the flag takes it out of rotation.
  Adjust with `SOON`, `LATER` and `STREAK` (clean tries in a row before asking whether to remove a flag).
- **Mark correct**: undoes a wrong mark and the red flag it caused.
- **Data**: `data/bee.db`. Backups from before upgrades sit beside it.

Tests: `.venv/bin/python -m pytest tests`
