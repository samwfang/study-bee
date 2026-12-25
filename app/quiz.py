"""Which word comes next, and what an answer does to it.

Flags decide what comes back: red asks for two more clean tries, yellow for one. A miss turns the word red.

standard        flagged words come back until they are solid
full            every word once, no repeats
red / flagged   standard rules, only on red words / on red and yellow words
endless         never finishes; reaches every word first, then favours hard and long-unseen ones
"""
import random

from .text import fold

MODES = {"standard": "1", "full": "1", "red": "w.flag = 2", "flagged": "w.flag >= 1", "endless": "1"}
SOON, LATER = 4, 10  # how many other words pass before a red or yellow word returns
STREAK = 3  # clean tries in a row before offering to remove a flag


def get_run(con, list_id, mode):
    con.execute("INSERT OR IGNORE INTO runs (list_id, mode) VALUES (?, ?)", (list_id, mode))
    return con.execute("SELECT * FROM runs WHERE list_id = ? AND mode = ?", (list_id, mode)).fetchone()


ROWS = """SELECT w.id, w.text, w.flag, COALESCE(s.status, 'new') AS status, COALESCE(s.needed, 0) AS needed,
                 COALESCE(s.due, 0) AS due, COALESCE(s.seen, 0) AS seen, COALESCE(s.wrong, 0) AS wrong,
                 COALESCE(s.last, 0) AS last, w.streak
          FROM words w LEFT JOIN run_words s ON s.word_id = w.id AND s.run_id = :run
          WHERE w.list_id = :list AND """


def pool(con, run):
    """Every word this run covers."""
    return con.execute(ROWS + MODES[run["mode"]] + " ORDER BY w.id",
                       {"run": run["id"], "list": run["list_id"]}).fetchall()


def current(con, list_id, mode):
    """(word being asked, misses), choosing a new word if needed. (None, 0) when the run is finished."""
    run = get_run(con, list_id, mode)
    word = con.execute(ROWS + "w.id = :word", {"run": run["id"], "list": list_id, "word": run["current_word"]}).fetchone()
    if word and word["status"] != "done":
        return word, run["misses"]
    word = _choose(run, pool(con, run))
    con.execute("UPDATE runs SET current_word = ?, misses = 0, flag_before = NULL, last_review = ? WHERE id = ?",
                (word and word["id"], int(bool(word) and word["status"] == "review"), run["id"]))
    return word, 0


def _choose(run, words):
    turn = run["turn"]
    review = [w for w in words if w["status"] == "review"]
    due = [w for w in review if w["due"] <= turn]
    new = [w for w in words if w["status"] == "new"]
    # Never two reviews in a row while there are words left to reach, so repeats can't crowd them out.
    if due and not (new and run["last_review"]):
        return min(due, key=lambda w: w["due"])
    if new:
        return random.choice(new)
    if run["mode"] == "endless" and words:
        rest = min(SOON, len(words) // 2)
        fresh = [w for w in words if turn - w["last"] >= rest]
        return random.choices(fresh, [(1 + w["flag"] * 2.5 + min(w["wrong"], 4)) * (turn - w["last"] + 1) for w in fresh])[0]
    return min(review, key=lambda w: w["due"]) if review else None


def _update(con, list_id, mode, sql, *args):
    con.execute(f"UPDATE runs SET {sql} WHERE list_id = ? AND mode = ?", (*args, list_id, mode))


def _miss(con, list_id, mode, word):
    """Count a wrong try and turn the word red, remembering its flag so an override can restore it."""
    if word["flag"] != 2:
        _update(con, list_id, mode, "flag_before = ?", word["flag"])
        con.execute("UPDATE words SET flag = 2 WHERE id = ?", (word["id"],))
    _update(con, list_id, mode, "misses = misses + 1")


def answer(con, list_id, mode, attempt):
    """(correct, word). A wrong answer leaves the word open for another try."""
    word, misses = current(con, list_id, mode)
    if fold(attempt) != fold(word["text"]):
        _miss(con, list_id, mode, word)
        return False, word
    _finish(con, list_id, mode, word, clean=not misses)
    return True, word


def override(con, list_id, mode):
    """The student says their last answer was right: forget that miss, and the red flag it caused, and accept it.
    None if nothing was missed."""
    word, misses = current(con, list_id, mode)
    if not misses:
        return None
    before = get_run(con, list_id, mode)["flag_before"]
    if misses == 1 and before is not None:
        con.execute("UPDATE words SET flag = ? WHERE id = ?", (before, word["id"]))
    _update(con, list_id, mode, "misses = misses - 1")
    return answer(con, list_id, mode, word["text"])[1]


def give_up(con, list_id, mode):
    word, misses = current(con, list_id, mode)
    if not misses:
        _miss(con, list_id, mode, word)
        word, _ = current(con, list_id, mode)
    _finish(con, list_id, mode, word, clean=False)
    return word


def _gap(flag):
    return SOON if flag == 2 else LATER


def _finish(con, list_id, mode, word, clean):
    run = get_run(con, list_id, mode)
    turn, flag = run["turn"] + 1, word["flag"]
    if mode == "full" or mode == "endless" and clean and word["status"] != "review":
        needed = 0
    elif clean and word["status"] == "review":
        needed = min(word["needed"] - 1, flag)
    else:
        needed = flag
    status = "review" if needed else "seen" if mode == "endless" else "done"
    gap = LATER if clean and word["status"] == "review" else _gap(flag)
    con.execute("""INSERT OR REPLACE INTO run_words (run_id, word_id, status, needed, due, seen, wrong, last)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (run["id"], word["id"], status, needed, turn + gap, word["seen"] + 1, word["wrong"] + (not clean), turn))
    _update(con, list_id, mode, "turn = ?, current_word = NULL, misses = 0, flag_before = NULL", turn)
    con.execute("UPDATE words SET streak = ? WHERE id = ?", (word["streak"] + 1 if clean else 0, word["id"]))
    if not clean:
        _reschedule(con, word["id"], flag, skip_run=run["id"])


def set_flag(con, word_id, flag):
    """Flagging a finished word puts it back in rotation; clearing the flag takes it out.
    Setting the flag it already has just means "keep it"."""
    row = con.execute("SELECT flag FROM words WHERE id = ?", (word_id,)).fetchone()
    con.execute("UPDATE words SET flag = ?, streak = 0 WHERE id = ?", (flag, word_id))
    if row and row["flag"] != flag:
        # A flag chosen by hand wins over whatever an override would have restored.
        con.execute("UPDATE runs SET flag_before = NULL WHERE current_word = ?", (word_id,))
        _reschedule(con, word_id, flag)


def _reschedule(con, word_id, flag, skip_run=None):
    """Bring every run that has already covered this word in line with its flag."""
    rows = con.execute("""SELECT s.run_id, s.status, r.turn, r.mode FROM run_words s JOIN runs r ON r.id = s.run_id
                          WHERE s.word_id = ? AND r.mode != 'full' AND r.id IS NOT ?
                          AND r.current_word IS NOT s.word_id""", (word_id, skip_run)).fetchall()
    for r in rows:
        if r["mode"] == "endless" and r["status"] == "seen":
            continue  # endless already favours flagged words
        status = "review" if flag else "seen" if r["mode"] == "endless" else "done"
        con.execute("UPDATE run_words SET status = ?, needed = ?, due = ? WHERE run_id = ? AND word_id = ?",
                    (status, flag, r["turn"] + _gap(flag), r["run_id"], word_id))


def ask_about_flag(con, word_id):
    """(flag, streak if it's time to ask whether the flag is still needed, else None)"""
    w = con.execute("SELECT flag, streak FROM words WHERE id = ?", (word_id,)).fetchone()
    return w["flag"], w["streak"] if w["flag"] and w["streak"] >= STREAK else None


def restart(con, list_id, mode):
    con.execute("DELETE FROM runs WHERE list_id = ? AND mode = ?", (list_id, mode))


def counts(con, list_id, mode):
    run = get_run(con, list_id, mode)
    words = pool(con, run)
    return {"mode": mode, "total": len(words), "answered": run["turn"],
            "done": sum(w["status"] == "done" for w in words), "reached": sum(w["seen"] > 0 for w in words)}


def covered(con, list_id, mode):
    """Words safe to show mid-run: finished ones, or in endless mode any reached except the one being asked."""
    run = get_run(con, list_id, mode)
    return [dict(id=w["id"], text=w["text"], flag=w["flag"], missed=w["wrong"] > 0) for w in pool(con, run)
            if w["id"] != run["current_word"] and (w["status"] == "done" or mode == "endless" and w["seen"])]


def export(con, list_id, name):
    """One list as the browser version stores it (web/src/quiz.js)."""
    words = con.execute("SELECT id, text, flag, streak FROM words WHERE list_id = ? ORDER BY id", (list_id,))
    runs = {}
    for r in con.execute("SELECT * FROM runs WHERE list_id = ?", (list_id,)).fetchall():
        seen = con.execute("SELECT word_id, status, needed, due, seen, wrong, last FROM run_words WHERE run_id = ?", (r["id"],))
        runs[r["mode"]] = {"turn": r["turn"], "current": r["current_word"], "misses": r["misses"],
                           "lastReview": bool(r["last_review"]), "flagBefore": r["flag_before"], "next": [],
                           "words": {s["word_id"]: {k: s[k] for k in s.keys() if k != "word_id"} for s in seen}}
    return {"id": list_id, "name": name, "words": [dict(w) for w in words], "runs": runs}
