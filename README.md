# Spelling practice

**Use it at https://samwfang.github.io/study-bee/**. It runs entirely in the browser. Lists and progress stay in that
browser, so use *Back up* and *Restore* to move them.

## Browser version (`web/`)

It shares its screens with the desktop version (`app/static/`) and replaces the server with `web/src/backend.js`.
The quiz rules exist twice, in `app/quiz.py` and `web/src/quiz.js`: change both.

- `web/build.sh` builds `web/dist`, plain files any web server can host. Needs Node and `pip install nltk`, with the
  NLTK data `run.sh` downloads. Every push to `main` builds, tests and publishes it (`.github/workflows/pages.yml`).
- The voice is the same Kokoro model, compressed (90 MB, downloaded once). Listening uses the small Vosk model (40 MB,
  downloaded when the microphone is first used). *Settings > Listening > Better* adds the desktop version's larger model
  (130 MB), which corrects the small one's letters a moment later (`web/src/ear.js`).
- Definitions come from Free Dictionary, else WordNet. Example sentences come from WordNet, Free Dictionary and Tatoeba.
- Tests: `cd web && npm test`. Credits: `web/credits.txt`.

## Desktop version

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
