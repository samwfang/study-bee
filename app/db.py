"""SQLite storage. One short-lived connection per operation, so threads never share one."""
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("BEE_DATA", ROOT / "data"))
AUDIO = DATA / "audio"
VERSION = 2

SCHEMA = """
CREATE TABLE IF NOT EXISTS lists (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS words (
    id INTEGER PRIMARY KEY,
    list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    text TEXT NOT NULL COLLATE NOCASE,
    flag INTEGER NOT NULL DEFAULT 0,      -- 1 = yellow, harder than normal; 2 = red, troublesome or missed
    streak INTEGER NOT NULL DEFAULT 0,    -- clean tries in a row since the flag was last set or kept
    UNIQUE (list_id, text)
);
CREATE TABLE IF NOT EXISTS runs (         -- one trip through a list; each mode keeps its own place
    id INTEGER PRIMARY KEY,
    list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,                   -- standard | full | red | flagged | endless
    turn INTEGER NOT NULL DEFAULT 0,      -- words answered so far; the clock for repeats
    current_word INTEGER,                 -- word being asked, so a refresh can't skip it
    misses INTEGER NOT NULL DEFAULT 0,    -- wrong tries on the current word
    last_review INTEGER NOT NULL DEFAULT 0,
    flag_before INTEGER,                  -- the word's flag before a miss turned it red
    UNIQUE (list_id, mode)
);
CREATE TABLE IF NOT EXISTS run_words (    -- no row yet = not reached in this run
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
    status TEXT NOT NULL,                 -- review | seen (endless only) | done
    needed INTEGER NOT NULL DEFAULT 0,    -- first-try successes still needed
    due INTEGER NOT NULL DEFAULT 0,       -- turn at which a review word comes back
    seen INTEGER NOT NULL DEFAULT 0,      -- times answered
    wrong INTEGER NOT NULL DEFAULT 0,     -- times missed
    last INTEGER NOT NULL DEFAULT 0,      -- turn it was last answered
    PRIMARY KEY (run_id, word_id)
);
CREATE TABLE IF NOT EXISTS lexicon (      -- what we know about a word, shared by all lists
    text TEXT PRIMARY KEY COLLATE NOCASE,
    source TEXT NOT NULL,                 -- webster | recording | phonetics | guess
    source_url TEXT,
    ipa TEXT,
    phonemes TEXT,
    audio TEXT NOT NULL,
    definition TEXT,
    sentence TEXT,
    complete INTEGER NOT NULL,            -- 0 = a lookup failed; try again next time
    settings TEXT NOT NULL                -- optional sources that were on
);
"""

# Version 0: a list held a single run directly on the lists and words tables.
FROM_V0 = """
ALTER TABLE words ADD COLUMN flag INTEGER NOT NULL DEFAULT 0;
INSERT INTO runs (list_id, mode, turn, current_word, misses)
    SELECT id, 'standard', turn, current_word, misses FROM lists;
INSERT INTO run_words (run_id, word_id, status, needed, due, seen, wrong)
    SELECT r.id, w.id, w.status, w.needed, w.due, 1, w.status = 'review'
    FROM words w JOIN runs r ON r.list_id = w.list_id WHERE w.status != 'new';
ALTER TABLE lists DROP COLUMN turn;
ALTER TABLE lists DROP COLUMN current_word;
ALTER TABLE lists DROP COLUMN misses;
ALTER TABLE words DROP COLUMN status;
ALTER TABLE words DROP COLUMN needed;
ALTER TABLE words DROP COLUMN due;
"""
FROM_V1 = """
ALTER TABLE runs ADD COLUMN flag_before INTEGER;
ALTER TABLE run_words DROP COLUMN by_flag;
"""
# Version 2: only flagged words come back, so words that were coming back get the red flag a miss now gives.
TO_V2 = """
ALTER TABLE words ADD COLUMN streak INTEGER NOT NULL DEFAULT 0;
UPDATE words SET flag = 2 WHERE flag = 0 AND id IN (SELECT word_id FROM run_words WHERE status = 'review');
"""


@contextmanager
def connect():
    con = sqlite3.connect(DATA / "bee.db", timeout=15)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    try:
        with con:
            yield con
    finally:
        con.close()


def init():
    AUDIO.mkdir(parents=True, exist_ok=True)
    with connect() as con:
        version = con.execute("PRAGMA user_version").fetchone()[0]
        existing = con.execute("SELECT 1 FROM sqlite_master WHERE name = 'lists'").fetchone()
        steps = ""
        if existing and version < VERSION:
            with sqlite3.connect(DATA / f"bee-v{version}-backup.db") as backup:
                con.backup(backup)
            backup.close()
            steps = (FROM_V0 if version == 0 else FROM_V1) + TO_V2
        con.executescript(f"BEGIN; {SCHEMA} {steps} PRAGMA user_version = {VERSION}; COMMIT;")
