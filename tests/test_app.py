import os
import tempfile

os.environ["BEE_DATA"] = tempfile.mkdtemp()

import numpy as np
import pytest

from app import db, lookup, phonetics, quiz, text, voice
from app.importer import normalise, pick_words

WORDS = ["apple", "bridge", "castle", "dragon", "engine", "forest", "garden", "hammer"]


@pytest.fixture
def con():
    db.init()
    with db.connect() as c:
        c.execute("DELETE FROM lists")
        c.execute("INSERT INTO lists (id, name) VALUES (1, 'test')")
        c.executemany("INSERT INTO words (list_id, text) VALUES (1, ?)", [(w,) for w in WORDS])
        yield c


def play(con, mode, clean=lambda w: True, limit=500):
    order = []
    while len(order) < limit and (word := quiz.current(con, 1, mode)[0]):
        order.append(word["text"])
        quiz.answer(con, 1, mode, word["text"].upper()) if clean(word["text"]) else quiz.give_up(con, 1, mode)
    return order


def flag(con, text_, level):
    quiz.set_flag(con, con.execute("SELECT id FROM words WHERE text = ?", (text_,)).fetchone()[0], level)


def test_clean_run_finishes_every_word_once(con):
    assert sorted(play(con, "standard")) == WORDS


def test_refresh_cannot_skip_a_word(con):
    assert len({quiz.current(con, 1, "standard")[0]["text"] for _ in range(20)}) == 1


@pytest.mark.parametrize("how", ["give up", "retry"])
def test_missed_word_returns_later_and_needs_two_clean_tries(con, how):
    missed = quiz.current(con, 1, "standard")[0]["text"]
    if how == "give up":
        quiz.give_up(con, 1, "standard")
    else:
        assert not quiz.answer(con, 1, "standard", "zzz")[0]
        assert quiz.current(con, 1, "standard")[1] == 1
        assert quiz.answer(con, 1, "standard", missed)[0]
    order = play(con, "standard")
    assert order.index(missed) == quiz.SOON
    assert order.count(missed) == 2


def test_override_undoes_only_the_last_miss(con):
    first = quiz.current(con, 1, "standard")[0]["text"]
    assert quiz.override(con, 1, "standard") is None  # nothing marked wrong yet
    quiz.answer(con, 1, "standard", "zzz")
    assert quiz.override(con, 1, "standard")["text"] == first
    second = quiz.current(con, 1, "standard")[0]["text"]
    quiz.answer(con, 1, "standard", "zzz")
    quiz.answer(con, 1, "standard", "zzz")
    quiz.override(con, 1, "standard")
    assert [w["text"] for w in quiz.covered(con, 1, "standard")] == [first]
    assert second in play(con, "standard")


def test_full_run_never_repeats(con):
    flag(con, "apple", 2)
    assert sorted(play(con, "full", clean=lambda w: False)) == WORDS


@pytest.mark.parametrize("level, times", [(1, 2), (2, 3)])
def test_flagged_words_get_extra_practice(con, level, times):
    flag(con, "castle", level)
    order = play(con, "standard")
    assert order.count("castle") == times and len(order) == len(WORDS) + times - 1


def test_flagging_a_finished_word_brings_it_back(con):
    play(con, "standard")
    flag(con, "castle", 2)
    assert play(con, "standard") == ["castle", "castle"]
    flag(con, "apple", 1)
    flag(con, "apple", 0)  # changed my mind
    assert play(con, "standard") == []


def flag_of(con, text_):
    return con.execute("SELECT flag FROM words WHERE text = ?", (text_,)).fetchone()[0]


def test_a_miss_turns_the_word_red_and_override_restores_it(con):
    for before in (0, 1):
        word = quiz.current(con, 1, "standard")[0]["text"]
        if before:
            flag(con, word, before)
        quiz.answer(con, 1, "standard", "zzz")
        assert flag_of(con, word) == 2
        quiz.override(con, 1, "standard")
        assert flag_of(con, word) == before


def test_override_keeps_a_flag_chosen_by_hand(con):
    word = quiz.current(con, 1, "standard")[0]["text"]
    quiz.answer(con, 1, "standard", "zzz")
    flag(con, word, 1)
    quiz.override(con, 1, "standard")
    assert flag_of(con, word) == 1


def test_clearing_the_flag_stops_a_missed_word_coming_back(con):
    missed = quiz.give_up(con, 1, "standard")["text"]
    flag(con, missed, 0)
    assert missed not in play(con, "standard")


def test_a_miss_in_another_mode_brings_the_word_back_in_standard(con):
    play(con, "standard")
    missed = quiz.give_up(con, 1, "full")["text"]
    assert play(con, "standard") == [missed, missed]


def test_asks_about_a_flag_after_enough_clean_tries(con):
    flag(con, "castle", 2)
    word_id = con.execute("SELECT id FROM words WHERE text = 'castle'").fetchone()[0]
    asks = []
    for _ in range(quiz.STREAK):
        play(con, "red", limit=1)
        asks.append(quiz.ask_about_flag(con, word_id))
    assert asks == [(2, None), (2, None), (2, 3)]
    quiz.set_flag(con, word_id, 2)  # keep it
    assert quiz.ask_about_flag(con, word_id) == (2, None)
    assert quiz.current(con, 1, "red")[0] is None  # keeping it doesn't restart the word


def test_flagged_modes_only_use_flagged_words(con):
    flag(con, "apple", 1)
    flag(con, "castle", 2)
    assert set(play(con, "red")) == {"castle"}
    assert set(play(con, "flagged")) == {"apple", "castle"}
    assert quiz.counts(con, 1, "standard")["answered"] == 0  # other modes don't touch the main run


def test_unflagging_the_word_on_screen_does_not_change_it(con):
    flag(con, "castle", 2)
    quiz.current(con, 1, "red")
    flag(con, "castle", 0)
    assert quiz.answer(con, 1, "red", "castle")[0]


@pytest.mark.parametrize("clean", [lambda w: True, lambda w: False])
def test_endless_reaches_every_word_even_when_missing_everything(con, clean):
    order = play(con, "endless", clean, limit=2 * len(WORDS))
    assert set(order) == set(WORDS)
    assert all(a != b for a, b in zip(order, order[1:]))
    counts = quiz.counts(con, 1, "endless")
    assert (counts["answered"], counts["reached"]) == (16, 8)


def test_endless_keeps_cycling_and_favours_flags(con):
    flag(con, "castle", 2)
    quiz.random.seed(1)
    order = play(con, "endless", limit=400)
    assert len(order) == 400
    assert min(order.count(w) for w in WORDS) > 20
    assert order.count("castle") > 1.2 * (400 - order.count("castle")) / (len(WORDS) - 1)


def test_upgrade_keeps_progress(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DATA", tmp_path)
    monkeypatch.setattr(db, "AUDIO", tmp_path / "audio")
    with db.connect() as c:
        c.executescript("""
            CREATE TABLE lists (id INTEGER PRIMARY KEY, name TEXT NOT NULL, turn INTEGER NOT NULL DEFAULT 0,
                current_word INTEGER, misses INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE words (id INTEGER PRIMARY KEY, list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
                text TEXT NOT NULL COLLATE NOCASE, status TEXT NOT NULL DEFAULT 'new', needed INTEGER NOT NULL DEFAULT 1,
                due INTEGER NOT NULL DEFAULT 0, UNIQUE (list_id, text));
            INSERT INTO lists VALUES (1, 'old', 9, 3, 1);
            INSERT INTO words VALUES (1, 1, 'apple', 'done', 0, 0), (2, 1, 'bridge', 'review', 2, 12), (3, 1, 'castle', 'new', 1, 0);
        """)
    db.init()
    db.init()  # starting again changes nothing
    with db.connect() as c:
        assert [w["text"] for w in quiz.covered(c, 1, "standard")] == ["apple"]
        word, misses = quiz.current(c, 1, "standard")
        assert (word["text"], misses) == ("castle", 1)
        assert quiz.counts(c, 1, "standard")["answered"] == 9
        assert flag_of(c, "bridge") == 2 and flag_of(c, "apple") == 0
    assert (tmp_path / "bee-v0-backup.db").exists()


@pytest.mark.parametrize("word, sentence", [
    ("bouquet", "I received two bouquets."), ("mouse", "Three mice ran."), ("run", "The runner kept running."),
    ("happy", "Happiness is a warm puppy."), ("rhythm", "A rhythmic beat."), ("café", "The Cafe was shut."),
    ("ice cream", "Ice cream and creams."), ("flower", "A wildflower in a flowerpot."),
    ("chrysanthemum", "of the genus Chrysanthemum"), ("child", "The child's toy"),
])
def test_hints_hide_the_word(word, sentence):
    out = text.hide(sentence, word).lower()
    assert text.BLANK in out
    for leak in {word[:4], text.fold(word)[:4]} | {"mice", "running", "cream"}:
        assert leak not in out


def test_hints_leave_other_words_alone():
    assert text.hide("The cat sat on a category of mats.", "cat") == "The _____ sat on a category of mats."


def test_phonetics():
    assert phonetics.from_ipa("/kɹɪˈsænθəməm/") == "kɹɪsˈænθəməm"
    assert phonetics.from_ipa("/boʊˈkeɪ/") == "bOkˈA"
    assert phonetics.from_ipa("/-keɪ/") is None
    assert phonetics.from_ipa("/ǃa/") is None
    assert phonetics.from_arpabet(["B", "UW0", "K", "EY1"]) == "bukˈA"


def test_spoken_letters():
    assert voice.letters_from("[unk] b double o k r z") == "bookrz"


def test_import_formats():
    got = pick_words(["Spelling Words Week Three", "1. Bouquet", "2) rhythm 3) VEX", "chef - a cook", "• ice cream",
                      "Week 1: cat, dog", "recieve", "well-known", "I", "Words:", "France"])
    assert got["words"] == ["bouquet", "rhythm", "vex", "chef", "ice cream", "cat", "dog", "recieve", "well-known", "France"]
    assert "recieve" in got["unsure"]
    assert "Spelling Words Week Three" in got["skipped"] and "Words:" in got["skipped"]


def test_normalise():
    assert [normalise(w) for w in ("APPLE", "Apple", "PARIS")] == ["apple", "apple", "Paris"]


def test_wiktionary_prefers_us_and_ignores_other_languages():
    page = """==English==
* {{IPA|en|/uk/|a=RP}}
* {{IPA|en|/us/|a=US}}
* {{audio|en|LL-Q1860 (eng)-Vealhurl-bouquet.wav|a=Southern England}}
* {{audio|en|en-us-bouquet.ogg|a=US}}
* {{audio|en|en-us-a bouquet of flowers.ogg|a=US}}
#: {{ux|en|She held the '''bouquet''' of [[rose|roses]] tightly.}}
==French==
* {{audio|en|Fr-bouquet.ogg|a=US}}
"""
    got = lookup.parse_wiktionary(page, "bouquet")
    assert [a[1] for a in got["audio"]] == ["en-us-bouquet.ogg", "LL-Q1860 (eng)-Vealhurl-bouquet.wav"]
    assert got["ipa"][0][1] == "/us/"
    assert got["sentence"] == "She held the bouquet of roses tightly."


def test_webster_audio_must_match_the_word():
    entry = {"hwi": {"hw": "bou*quet", "prs": [{"mw": "x", "sound": {"audio": "bouque01"}}]}}
    assert lookup.webster_audio_url([entry], "bouquet").endswith("/mp3/b/bouque01.mp3")
    assert lookup.webster_audio_url([entry], "bucket") is None
    assert lookup.webster_audio_url(["suggestion"], "bouquet") is None


def test_american_phonetics_win():
    free = dict(ipa=[(None, "/ˈnɛsəsɹɪ/"), ("uk", "/uk/"), ("us", "/ˈnɛsəˌsɛɹi/")], url="u")
    assert lookup.pick_phonetics("necessary", [], None, free)[0] == "/ˈnɛsəˌsɛɹi/"
    free["ipa"].pop()
    assert lookup.pick_phonetics("necessary", [], None, free)[2].endswith("cmudict")
    assert lookup.pick_phonetics("zzxq", [], None, lookup.NOTHING) == (None, None, None)


def test_wikimedia_is_off_without_contact(monkeypatch):
    monkeypatch.delenv("WIKI_CONTACT", raising=False)
    monkeypatch.setattr(lookup, "get", lambda *a, **k: pytest.fail("made a request"))
    assert lookup.wiktionary("bouquet")[1] is None


def test_webster_uses_the_full_definition():
    entries = [{"meta": {"stems": ["gladiolus", "gladioli"]}, "hwi": {"hw": "glad*i*o*lus"}, "fl": "noun",
                "shortdef": ["abridged"],
                "def": [{"sseq": [[["sense", {"sn": "1", "dt": [
                    ["text", "{bc}any of a genus ({it}Gladiolus{/it}) of {a_link|perennial} plants {dx}see {dxt|iris||}{/dx}"],
                    ["vis", [{"t": "planted a {wi}gladiolus{/wi} by the fence"}]]]}]],
                    [["sense", {"sn": "2", "dt": [["text", "{bc}{sx|mesosternum||}"]]}]]]}]}]
    want = ("noun: any of a genus (Gladiolus) of perennial plants", "planted a gladiolus by the fence")
    assert lookup.webster_text(entries, "gladiolus") == want
    assert lookup.webster_text(entries, "gladioli")[0] == want[0]
    assert lookup.webster_text(["suggestion"], "gladiolus") == (None, None)


def test_a_bad_webster_key_does_not_break_lookups(monkeypatch):
    class Rejected:
        def json(self):
            raise ValueError("Invalid API key.")
    monkeypatch.setenv("MW_API_KEY", "bad")
    monkeypatch.setattr(lookup, "get", lambda url, **k: Rejected() if "dictionaryapi.com" in url else None)
    monkeypatch.setattr(voice, "say_word", lambda p: b"wav")
    monkeypatch.setattr(lookup, "tatoeba", lambda w: None)
    entry, _ = lookup.look_up("bouquet")
    assert entry["source"] == "phonetics" and entry["definition"]


def test_lead_in_is_cut_at_the_right_pause():
    rate, tone = 24000, lambda s: np.full(int(24000 * s), 0.5, np.float32)
    hush = lambda s: np.zeros(int(24000 * s), np.float32)
    audio = np.concatenate([tone(.85), hush(.18), tone(.3), hush(.05), tone(.3), hush(.4), tone(.02)])
    word = voice.after_lead_in(audio, rate)
    assert abs(len(word) / rate - 1.13) < 0.03
    assert voice.after_lead_in(tone(2), rate) is None


@pytest.mark.parametrize("size", [1, 2, 3])
@pytest.mark.parametrize("clean", [lambda w: True, lambda w: False])
def test_endless_works_on_tiny_lists(con, size, clean):
    con.execute("DELETE FROM words WHERE id NOT IN (SELECT id FROM words LIMIT ?)", (size,))
    order = play(con, "endless", clean, limit=60)
    assert len(order) == 60 and len(set(order)) == size


def test_every_wrong_answer_flags_even_after_an_earlier_miss(con):
    word = quiz.current(con, 1, "standard")[0]["text"]
    quiz.answer(con, 1, "standard", "zzz")
    flag(con, word, 0)
    quiz.answer(con, 1, "standard", "zzz")
    assert flag_of(con, word) == 2
