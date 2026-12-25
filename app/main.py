import json
import logging
import threading
from contextlib import asynccontextmanager
from typing import Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import importer, lookup, quiz, text, voice
from .db import AUDIO, ROOT, connect, init

logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
MAX_UPLOAD = 25 * 1024 * 1024


@asynccontextmanager
async def lifespan(app):
    init()
    text.load()
    threading.Thread(target=voice.load, daemon=True).start()
    threading.Thread(target=lookup.worker, daemon=True).start()
    with connect() as con:
        lookup.prepare([r["text"] for r in con.execute("SELECT text FROM words")])
    yield


app = FastAPI(lifespan=lifespan)


Mode = Literal["standard", "full", "red", "flagged", "endless"]


class Flag(BaseModel):
    flag: Literal[0, 1, 2]


class NewList(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class NewWords(BaseModel):
    words: list[str] = Field(max_length=5000)


class Answer(BaseModel):
    word_id: int
    text: str = Field(max_length=200)


class WordRef(BaseModel):
    word_id: int


def find_list(con, list_id):
    row = con.execute("SELECT * FROM lists WHERE id = ?", (list_id,)).fetchone()
    return row or _missing()


def _missing():
    raise HTTPException(404, "Not found")


@app.get("/api/lists")
def all_lists():
    with connect() as con:
        rows = con.execute("SELECT id, name FROM lists ORDER BY id DESC").fetchall()
        return [dict(r) | quiz.counts(con, r["id"], "standard") for r in rows]


@app.post("/api/lists")
def create_list(body: NewList):
    with connect() as con:
        return {"id": con.execute("INSERT INTO lists (name) VALUES (?)", (body.name.strip() or "Words",)).lastrowid}


@app.get("/api/lists/{list_id}")
def one_list(list_id: int):
    with connect() as con:
        lst = find_list(con, list_id)
        done = {w["id"] for w in quiz.covered(con, list_id, "standard")}
        words = con.execute("SELECT id, text, flag FROM words WHERE list_id = ? ORDER BY id", (list_id,))
        return {"id": list_id, "name": lst["name"], "words": [dict(w) | {"done": w["id"] in done} for w in words],
                "modes": {m: quiz.counts(con, list_id, m) for m in quiz.MODES}}


@app.delete("/api/lists/{list_id}")
def delete_list(list_id: int):
    with connect() as con:
        con.execute("DELETE FROM lists WHERE id = ?", (list_id,))


@app.post("/api/lists/{list_id}/words")
def add_words(list_id: int, body: NewWords):
    clean, rejected = [], []
    for w in body.words:
        w = w.strip()
        if w:
            ok = len(w) <= 60 and importer.WORD.fullmatch(w)
            (clean if ok else rejected).append(importer.normalise(w) if ok else w)
    with connect() as con:
        find_list(con, list_id)
        before = con.total_changes
        con.executemany("INSERT OR IGNORE INTO words (list_id, text) VALUES (?, ?)", [(list_id, w) for w in clean])
        added = con.total_changes - before
    lookup.prepare(clean)
    return {"added": added, "rejected": rejected}


@app.delete("/api/words/{word_id}")
def delete_word(word_id: int):
    with connect() as con:
        con.execute("DELETE FROM words WHERE id = ?", (word_id,))


@app.put("/api/words/{word_id}/flag")
def flag_word(word_id: int, body: Flag):
    with connect() as con:
        quiz.set_flag(con, word_id, body.flag)


@app.get("/api/backup")
def backup():
    """Every list with its flags and progress, in the form the browser version restores."""
    with connect() as con:
        return {"app": "study-bee", "lists": [quiz.export(con, r["id"], r["name"])
                                              for r in con.execute("SELECT id, name FROM lists ORDER BY id").fetchall()]}


@app.post("/api/import")
def import_file(file: UploadFile):
    data = file.file.read(MAX_UPLOAD + 1)
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "That file is over 25 MB.")
    try:
        return importer.read_file(data)
    except Exception:
        logging.getLogger("bee").exception("import failed")
        raise HTTPException(422, "Couldn't read that file. Try a PDF, JPG or PNG.")


# --- Quiz. These never send the spelling until the word has been answered. ---

@app.get("/api/lists/{list_id}/{mode}/quiz")
def quiz_word(list_id: int, mode: Mode):
    with connect() as con:
        name = find_list(con, list_id)["name"]
        word, misses = quiz.current(con, list_id, mode)
        out = quiz.counts(con, list_id, mode) | {"name": name, "word_id": None}
    if word:
        info = lookup.ensure(word["text"])
        out |= {"word_id": word["id"], "misses": misses, "flag": word["flag"], "again": word["seen"] > 0,
                "verified": info["source"] != "guess",
                "definition": bool(info["definition"]), "sentence": bool(info["sentence"])}
    return out


@app.get("/api/lists/{list_id}/{mode}/words")
def covered_words(list_id: int, mode: Mode):
    with connect() as con:
        find_list(con, list_id)
        return quiz.covered(con, list_id, mode)


@app.post("/api/lists/{list_id}/{mode}/restart")
def restart(list_id: int, mode: Mode):
    with connect() as con:
        quiz.restart(con, list_id, mode)


def word_info(word_id):
    with connect() as con:
        row = con.execute("SELECT text FROM words WHERE id = ?", (word_id,)).fetchone() or _missing()
    return lookup.ensure(row["text"])


def _hint(word_id, kind):
    info = word_info(word_id)
    if kind not in ("definition", "sentence") or not info[kind]:
        _missing()
    return info


@app.get("/api/words/{word_id}/audio")
def word_audio(word_id: int):
    return FileResponse(AUDIO / word_info(word_id)["audio"], headers={"Cache-Control": "no-cache"})


@app.get("/api/words/{word_id}/{kind}")
def hint(word_id: int, kind: str):
    info = _hint(word_id, kind)
    return {"text": text.hide(info[kind], info["text"])}


@app.get("/api/words/{word_id}/{kind}/audio")
def hint_audio(word_id: int, kind: str):
    return FileResponse(lookup.hint_audio(_hint(word_id, kind), kind), headers={"Cache-Control": "no-cache"})


def _check_current(con, list_id, mode, word_id):
    find_list(con, list_id)
    word, _ = quiz.current(con, list_id, mode)
    if not word or word["id"] != word_id:
        raise HTTPException(409, "The quiz moved on in another tab. Refresh to catch up.")


def _reveal(word):
    info = lookup.ensure(word["text"])
    with connect() as con:
        flag, streak = quiz.ask_about_flag(con, word["id"])
    return {"word": word["text"], "ipa": info["ipa"], "source": info["source"], "source_url": info["source_url"],
            "flag": flag, "streak": streak}


@app.post("/api/lists/{list_id}/{mode}/answer")
def answer(list_id: int, mode: Mode, body: Answer):
    with connect() as con:
        _check_current(con, list_id, mode, body.word_id)
        correct, word = quiz.answer(con, list_id, mode, body.text)
    return {"correct": True} | _reveal(word) if correct else {"correct": False, "flag": 2}


@app.post("/api/lists/{list_id}/{mode}/override")
def override(list_id: int, mode: Mode, body: WordRef):
    with connect() as con:
        _check_current(con, list_id, mode, body.word_id)
        word = quiz.override(con, list_id, mode)
    if not word:
        raise HTTPException(409, "There is no wrong answer to change.")
    return _reveal(word)


@app.post("/api/lists/{list_id}/{mode}/give-up")
def give_up(list_id: int, mode: Mode, body: WordRef):
    with connect() as con:
        _check_current(con, list_id, mode, body.word_id)
        word = quiz.give_up(con, list_id, mode)
    return _reveal(word)


@app.websocket("/api/hear")
async def hear(ws: WebSocket):
    """Live spelling. In: {"start": n}, then 16 kHz mono 16-bit audio, then "end". Out: letters so far for n."""
    # Browsers let any site open a socket to localhost, so only accept our own page.
    if urlsplit(ws.headers.get("origin", "")).netloc != ws.headers.get("host"):
        return await ws.close(1008)
    await ws.accept()
    ear = await run_in_threadpool(voice.Ear)
    n, sent = 0, ""
    try:
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                return
            if pcm := msg.get("bytes"):
                letters = await run_in_threadpool(ear.hear, pcm[:len(pcm) // 2 * 2])
                if letters != sent:
                    await ws.send_json({"n": n, "letters": letters})
                    sent = letters
            elif msg.get("text") == "end":
                await ws.send_json({"n": n, "letters": await run_in_threadpool(ear.finish), "end": True})
                sent = ""
            elif msg.get("text"):
                n, sent = json.loads(msg["text"])["start"], ""
                ear.reset()
    except WebSocketDisconnect:
        pass


app.mount("/", StaticFiles(directory=ROOT / "app" / "static", html=True))
