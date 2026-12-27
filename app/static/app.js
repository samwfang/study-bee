import { api, inBrowser, listening, sound, waiting } from './backend.js';
import { Mic } from './mic.js';

const app = document.getElementById('app');

// --- Helpers ---------------------------------------------------------------

/** Build an element. Text always goes in as text, never as HTML. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k in el && k !== 'style') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false));
  return el;
}

const ICONS = {
  play: '<path d="M4 9.5v5h3.5L12.5 19V5L7.500 9.500z"/><path d="M16 9.200a4 4 0 0 1 0 5.600M18.700 6.500a8 8 0 0 1 0 11"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3"/>',
  flag: '<path d="M6 21V4M6 4.500c4-2 7 2 12 0v9c-5 2-8-2-12 0"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
  down: '<path d="M6 9.500l6 6 6-6"/>',
  x: '<path d="M7 7l10 10M17 7L7 17"/>',
  check: '<path d="M6.500 12.500l3.700 3.700L17.500 8.500"/>',
  restart: '<path d="M5 12a7 7 0 1 0 2.300-5.200L5 9M5 4.500V9h4.500"/>',
};
function icon(name) {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  return t.content.firstChild;
}

const show = (...kids) => app.replaceChildren(h('div', { className: 'stack' }, ...kids));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const back = (href, label) => h('a', { className: 'button plain', style: 'margin-left:-.6rem; gap:.2rem', href }, icon('back'), label);

function toast(message) {
  document.querySelector('.toast:not(.ask)')?.remove();
  if (document.querySelector('.ask')) return; // a question is already showing there
  const el = h('p', { className: 'toast', role: 'status' }, message);
  document.body.append(el);
  setTimeout(() => el.remove(), 3000);
}

function guard(fn) {
  return async (...args) => {
    try { return await fn(...args); } catch (e) { console.error(e); toast(e.message); }
  };
}

const player = new Audio();
let playing = null; // what was last asked for; making a clip can take a moment
const play = guard(async path => {
  playing = path;
  hush(path);
  const url = await sound(path);
  if (playing !== path) return;
  player.src = url;
  await player.play().catch(() => {}); // blocked until the first tap, e.g. after a refresh
});
function hush(next = null) {
  playing = next;
  player.pause();
}

// --- Flags -----------------------------------------------------------------

const FLAGS = [['', 'Not flagged'], ['yellow', 'Harder than normal'], ['red', 'Troublesome']];
const saveFlag = (id, flag) => api(`/words/${id}/flag`, { method: 'PUT', json: { flag } });

/** One flag that steps through none, yellow and red. For word lists. */
function flagStepper(word) {
  const button = h('button', { type: 'button' }, icon('flag'));
  const draw = () => {
    const [color, label] = FLAGS[word.flag];
    button.className = `flag ${color}`;
    button.title = label;
    button.setAttribute('aria-label', `Flag for ${word.text}: ${label}`);
  };
  button.onclick = guard(async () => {
    const flag = (word.flag + 1) % 3;
    await saveFlag(word.id, flag);
    word.flag = flag;
    draw();
  });
  draw();
  return button;
}

/** Yellow and red side by side. For the word being asked. */
function flagPair(id, flag, onchange) {
  const buttons = [1, 2].map(level => h('button', { type: 'button', title: FLAGS[level][1], 'aria-label': FLAGS[level][1],
    onclick: guard(async () => {
      const next = flag === level ? 0 : level;
      await saveFlag(id, next);
      flag = next;
      draw();
      toast(flag ? `${FLAGS[flag][1]}. You'll see it more often.` : 'Flag removed');
      onchange();
    }) }, icon('flag')));
  const draw = () => buttons.forEach((b, i) => {
    b.className = 'icon flag ' + (flag === i + 1 ? FLAGS[flag][0] : '');
    b.setAttribute('aria-pressed', String(flag === i + 1));
  });
  draw();
  // At rest, tint the outlines so the two levels can be told apart.
  buttons[0].style.color = '#d6a800';
  buttons[1].style.color = 'var(--red)';
  return { el: h('div', { className: 'flags' }, buttons), set(level) { flag = level; draw(); } };
}

const wordRow = (w, done, extra) => h('li', {}, h('span', { className: 'text' }, done ? h('s', {}, w.text) : w.text), flagStepper(w), extra);

// --- Home ------------------------------------------------------------------

async function home() {
  const lists = await api('/lists');
  const name = h('input', { type: 'text', placeholder: 'New list', maxLength: 80, 'aria-label': 'New list name' });
  const form = h('form', { className: 'row', style: 'flex-wrap:nowrap' }, name, h('button', { className: 'black' }, 'Create'));
  form.onsubmit = guard(async e => {
    e.preventDefault();
    if (!name.value.trim()) return name.focus();
    const { id } = await api('/lists', { method: 'POST', json: { name: name.value } });
    location.hash = `/list/${id}`;
  });
  show(
    h('div', { style: 'padding-top:2rem' }, h('h1', {}, 'Study Bee'),
      h('h2', { className: 'gray', style: 'margin-top:.5rem' }, 'Spelling Bee Study Tool')),
    lists.length > 0 && h('ul', { className: 'rows' }, lists.map(l => h('li', {}, h('a', { href: `#/list/${l.id}` },
      h('b', { className: 'label' }, l.name), h('span', { className: 'count' }, `${l.done} of ${l.total}`), icon('next'))))),
    form,
    h('div', { className: 'row', style: 'margin-left:-.6rem' },
      lists.length > 0 && h('button', { type: 'button', className: 'plain', onclick: guard(saveBackup) }, 'Back up'),
      inBrowser && restoreButton(),
      listening && h('a', { className: 'button plain', href: '#/settings' }, 'Settings')),
  );
}

async function saveBackup() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(await api('/backup'))], { type: 'application/json' }));
  h('a', { href: url, download: `spelling-backup-${new Date().toLocaleDateString('en-CA')}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function restoreButton() {
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, 'aria-label': 'Backup file' });
  file.onchange = guard(async () => {
    if (!file.files[0]) return;
    let json;
    try { json = JSON.parse(await file.files[0].text()); } catch { json = null; }
    file.value = '';
    const added = await api('/restore', { method: 'POST', json });
    await home();
    toast(`Added ${plural(added, 'list')}.`);
  });
  return [h('button', { type: 'button', className: 'plain', onclick: () => file.click() }, 'Restore'), file];
}

// --- Settings (browser version) ---------------------------------------------

const EARS = {
  quick: ['Quick', 'Runs on any device'],
  better: ['Better', 'Fewer mistakes, best on a computer. 130 MB download'],
};

function settingsPage() {
  const note = h('p', { className: 'gray', role: 'status', style: 'min-height:1.5rem' });
  const choose = guard(async name => {
    const current = () => listening.choice === name && note.isConnected;
    const ready = listening.choose(name);
    note.textContent = name === 'better' ? 'Getting it ready…' : '';
    try {
      await ready;
      if (current() && name === 'better') note.textContent = 'Ready';
    } catch (e) {
      if (current()) note.textContent = 'Not downloaded yet. Quick is used until it is.';
      throw e;
    }
  });
  const option = ([name, [title, about]]) => h('li', {}, h('label', {},
    h('input', { type: 'radio', name: 'listening', checked: listening.choice === name, onchange: () => choose(name) }),
    h('span', { className: 'label' }, h('b', {}, title), h('span', { className: 'gray' }, about)), icon('check')));
  show(
    h('div', {}, back('#/', 'Lists'), h('h1', { style: 'margin-top:.75rem' }, 'Settings')),
    h('section', { className: 'stack tight' }, h('h2', {}, 'Listening'),
      h('ul', { className: 'rows', role: 'radiogroup', 'aria-label': 'Listening' }, Object.entries(EARS).map(option)), note),
  );
  if (listening.choice === 'better') choose('better');
}

// --- One list --------------------------------------------------------------

const MODES = {
  standard: ['Standard', 'Flagged and missed words come back'],
  full: ['Full run', 'Every word once, no repeats'],
  red: ['Red flags', 'Only troublesome words'],
  flagged: ['All flags', 'Red and yellow words'],
  endless: ['Endless', 'Keeps going, hard words more often'],
};
const modeCount = m => m.mode === 'endless'
  ? (m.answered ? `${m.answered} done` : '')
  : m.total ? `${m.done} of ${m.total}` : 'None yet';

async function listPage(id) {
  const list = await api(`/lists/${id}`);

  const modeRow = ([key, [title, about]]) => {
    const m = list.modes[key];
    return h('li', {},
      h('a', { href: `#/quiz/${id}/${key}`, className: m.total ? '' : 'off', ...(m.total ? {} : { 'aria-disabled': 'true', tabIndex: -1 }) },
        h('span', { className: 'label' }, h('b', {}, title), h('span', { className: 'gray' }, about)),
        h('span', { className: 'count' }, modeCount(m)), !m.answered && icon('next')),
      m.answered > 0 && h('button', { className: 'icon', type: 'button', title: 'Start over', 'aria-label': `Start ${title} over`, onclick: guard(async () => {
        if (!confirm(`Start "${title}" over from the beginning?`)) return;
        await api(`/lists/${id}/${key}/restart`, { method: 'POST' });
        await listPage(id);
      }) }, icon('restart')));
  };

  const adder = addWords(id);
  adder.hidden = list.words.length > 0;
  show(
    h('div', {}, back('#/', 'Lists'), h('h1', { style: 'margin-top:.75rem' }, list.name)),
    list.words.length > 0 && h('ul', { className: 'rows' }, Object.entries(MODES).map(modeRow)),
    h('section', { className: 'stack tight' },
      h('div', { className: 'row between' }, h('h2', {}, plural(list.words.length, 'word')),
        list.words.length > 0 && h('button', { type: 'button', onclick: () => {
          adder.hidden = !adder.hidden;
          if (!adder.hidden) adder.querySelector('textarea').focus();
        } }, 'Add words')),
      adder,
      h('ul', { className: 'words' }, list.words.map(w => wordRow(w, w.done,
        h('button', { type: 'button', className: 'plain faint', 'aria-label': `Remove ${w.text}`, onclick: guard(async e => {
          const li = e.currentTarget.closest('li');
          await api(`/words/${w.id}`, { method: 'DELETE' });
          li.remove();
        }) }, icon('x')))))),
    h('div', {}, h('button', { className: 'plain', style: 'margin-left:-.6rem', type: 'button', onclick: guard(async () => {
      if (!confirm(`Delete "${list.name}" and its words?`)) return;
      await api(`/lists/${id}`, { method: 'DELETE' });
      location.hash = '/';
    }) }, 'Delete list')),
  );
}

function addWords(id) {
  const box = h('textarea', { placeholder: 'One word per line, or separated by commas', spellcheck: true, 'aria-label': 'Words to add' });
  const note = h('div', { className: 'gray', role: 'status' });
  const file = h('input', { type: 'file', accept: 'image/*,.heic,.pdf', hidden: true });
  const pick = h('button', { type: 'button', onclick: () => file.click() }, 'Photo or PDF');

  file.onchange = guard(async () => {
    if (!file.files[0]) return;
    const body = new FormData();
    body.append('file', file.files[0]);
    file.value = '';
    pick.disabled = true;
    note.textContent = 'Reading the file…';
    try {
      const { words, unsure, skipped } = await api('/import', { method: 'POST', body });
      box.value = [box.value.trim(), ...words].filter(Boolean).join('\n');
      box.style.height = '18rem';
      note.replaceChildren(
        h('p', {}, words.length ? `Found ${plural(words.length, 'word')}. Look them over, then add.` : 'No words found in that file.'),
        unsure.length ? h('p', {}, 'Not in the dictionary, check spelling: ', h('b', {}, unsure.join(', '))) : '',
        skipped.length ? h('p', {}, 'Left out: ' + skipped.join(' · ')) : '',
      );
    } catch (e) {
      note.textContent = '';
      throw e;
    } finally {
      pick.disabled = false;
    }
  });

  const add = h('button', { className: 'black', type: 'button', onclick: guard(async () => {
    const words = box.value.split(/[\n,;]+/).map(w => w.trim()).filter(Boolean);
    if (!words.length) return box.focus();
    const { added, rejected } = await api(`/lists/${id}/words`, { method: 'POST', json: { words } });
    await listPage(id);
    const repeats = words.length - added - rejected.length;
    toast(`Added ${plural(added, 'word')}.` + (repeats ? ` ${repeats} already in the list.` : '')
      + (rejected.length ? ` Couldn't add: ${rejected.join(', ')}` : ''));
  }) }, 'Add');
  return h('div', { className: 'stack tight' }, box, note, h('div', { className: 'row' }, add, pick, file));
}

// --- Quiz ------------------------------------------------------------------

const SOURCES = {
  webster: 'Merriam-Webster recording', recording: 'Recorded by a person',
  phonetics: 'Voice from dictionary phonetics', guess: 'Voice not checked against a dictionary',
};

let mic = null;      // open microphone for the current quiz, kept between words
let question = null; // keyboard and mic events go to whichever word is on screen

const wantsMic = () => localStorage.getItem('mic') === 'on';

function closeMic() {
  mic?.close();
  mic = null;
}

function openMic() {
  if (!mic || mic.closed) {
    mic = new Mic({
      onletters: letters => question?.hear(letters),
      onlevel: level => question?.level(level),
      muted: () => !player.paused, // don't spell along with our own voice
    });
  }
  return mic.open();
}

async function quizPage(id, mode) {
  question = null;
  document.querySelector('.ask')?.remove();
  const q = await api(`/lists/${id}/${mode}/quiz`);
  if (location.hash !== `#/quiz/${id}/${mode}`) return;
  const percent = mode === 'endless' ? q.reached / q.total : q.done / q.total;
  const covered = h('ul', { className: 'words', hidden: true });
  const count = mode === 'endless' ? `${q.answered} answered · ${q.reached} of ${q.total} words` : `${q.done} of ${q.total}`;
  const counter = h('button', { type: 'button', className: 'plain', style: 'font-variant-numeric:tabular-nums', 'aria-expanded': 'false', title: 'Show progress',
    onclick: guard(async () => {
      if (covered.hidden) {
        const words = await api(`/lists/${id}/${mode}/words`);
        covered.replaceChildren(...(words.length ? words.map(w => wordRow(w, true)) : [h('li', { className: 'gray' }, 'Finished words will show here.')]));
      }
      covered.hidden = !covered.hidden;
      counter.setAttribute('aria-expanded', String(!covered.hidden));
    }) }, count, icon('down'));
  const flagSlot = h('div', { style: 'min-width:5.6rem' });
  const top = h('div', { className: 'stack tight' },
    h('div', { className: 'row between', style: 'flex-wrap:nowrap' }, h('a', { className: 'button icon plain', href: `#/list/${id}`, 'aria-label': `Back to ${q.name}` }, icon('back')), counter, flagSlot),
    h('div', { className: 'bar', role: 'progressbar', 'aria-label': 'Progress', 'aria-valuenow': Math.round(percent * 100) || 0 }, h('i', { style: `width:${percent * 100 || 0}%` })),
    covered);
  if (!q.word_id) {
    closeMic();
    return show(top, await results(id, mode, q));
  }

  const base = `/lists/${id}/${mode}`;
  const spoken = `/words/${q.word_id}/audio`;
  const flags = flagPair(q.word_id, q.flag, () => {
    document.querySelector('.ask')?.remove();
    if (!finished) input.focus();
  });
  flagSlot.append(flags.el);

  // The typed text stays in a real input; the letters drawn over it are what animate.
  const input = h('input', { type: 'text', 'aria-label': 'Spell the word', autocomplete: 'off', autocapitalize: 'none', spellcheck: false,
    autocorrect: 'off', maxLength: 60, 'data-1p-ignore': '', name: 'attempt' });
  const letters = h('div', { 'aria-hidden': 'true' });
  const field = h('div', { className: 'field' }, input, letters);
  // One row of fixed height under the word holds instructions, then the verdict, so nothing below ever moves.
  const status = h('div', { className: 'status', role: 'status' });
  const giveUp = h('button', { type: 'button', className: 'plain' }, 'Give up');
  const override = h('button', { type: 'button', className: 'plain' }, 'Mark correct');
  let instruction = '';
  const showInstruction = () => {
    if (!missed) status.replaceChildren(h('span', { className: 'gray' }, input.value ? '' : waiting.message || instruction));
  };
  waiting.onchange = showInstruction;
  const verdict = (good, ...rest) => status.replaceChildren(
    h('span', { className: 'badge ' + (good ? 'good' : 'bad') }, icon(good ? 'check' : 'x')), ...rest);
  const playButton = h('button', { type: 'button', className: 'play', 'aria-label': 'Play word', onclick: () => { play(spoken); input.focus(); } }, icon('play'));
  player.onplaying = () => playButton.classList.toggle('on', playing === spoken);
  player.onpause = player.onended = () => playButton.classList.remove('on');

  let finished = false;
  let busy = false;
  let missed = q.misses > 0;
  let retry = false;  // the text on screen was marked wrong, so new speech replaces it
  let before = '';    // text that was there before the current stretch of speech

  function draw() {
    const chars = [...input.value];
    field.style.setProperty('--n', Math.max(6, chars.length));
    chars.forEach((c, i) => {
      if (letters.children[i]?.textContent !== c) {
        const span = h('span', {}, c);
        letters.children[i] ? letters.children[i].replaceWith(span) : letters.append(span);
      }
    });
    while (letters.children.length > chars.length) letters.lastChild.remove();
    showInstruction();
  }
  function clearWrong() {
    retry = false;
    field.classList.remove('wrong');
  }
  function beginSpeech() {
    before = retry ? '' : input.value;
    mic.fresh();
  }
  input.oninput = () => {
    clearWrong();
    draw();
    if (mic?.listening) beginSpeech();
  };

  // Mic: the button leaves it on; holding space listens just while held.
  const micButton = h('button', { type: 'button', className: 'icon mic' }, icon('mic'));
  function drawMic(on, ready = true) {
    micButton.classList.toggle('on', on);
    micButton.setAttribute('aria-pressed', String(wantsMic()));
    micButton.title = micButton.ariaLabel = wantsMic() ? 'Turn microphone off' : 'Turn microphone on';
    instruction = (on ? (ready ? 'Say each letter' : 'Getting the microphone ready…') : matchMedia('(hover: hover)').matches && navigator.mediaDevices ? 'Type, or hold space and spell' : 'Type the word')
      + (q.verified ? '' : ' · Pronunciation not verified');
    showInstruction();
  }
  async function listen() {
    drawMic(true, Boolean(mic?.opened));
    try { await openMic(); } catch (e) { drawMic(false); throw e; }
    if (question !== me || finished) return;
    drawMic(true);
    before = retry ? '' : input.value;
    mic.start();
  }
  micButton.onclick = guard(async () => {
    localStorage.setItem('mic', wantsMic() ? 'off' : 'on');
    input.focus();
    if (wantsMic()) {
      try { await listen(); } catch (e) { localStorage.setItem('mic', 'off'); drawMic(false); throw e; }
    } else {
      drawMic(false);
      await mic?.stop();
      if (!wantsMic()) closeMic();
    }
  });

  let held = false;
  const me = question = {
    hear(text) {
      if (finished) return;
      if (retry) clearWrong();
      input.value = before + text;
      input.setSelectionRange(input.value.length, input.value.length);
      draw();
    },
    level: level => micButton.style.setProperty('--level', Math.min(1, level * 8).toFixed(2)),
    async press() {
      if (held || finished || busy || wantsMic() || !navigator.mediaDevices) return;
      held = true;
      hush();
      try { await listen(); } catch (e) { held = false; throw e; }
      if (!held && mic?.listening) { await mic.stop(); drawMic(false); } // let go while the mic was opening
    },
    async release() {
      if (!held) return;
      held = false;
      if (!mic?.listening) return;
      drawMic(false);
      await mic.stop();
    },
    clear() {
      if (finished) return;
      input.value = '';
      input.oninput();
    },
  };

  const once = fn => guard(async e => {
    e?.preventDefault();
    if (busy) return;
    busy = true;
    try { await fn(); } finally { busy = false; }
  });

  const check = h('button', { className: 'black check' }, 'Check');
  const actions = h('div', { className: 'row actions' }, navigator.mediaDevices && micButton, check);

  function finish(result, message, good) {
    finished = true;
    if (mic) mic.listening = false;
    micButton.classList.remove('on');
    micButton.disabled = true;
    input.value = result.word;
    input.readOnly = true;
    input.blur();
    field.classList.remove('wrong');
    missed = true; // keep the verdict in the row
    draw();
    field.classList.toggle('right', good);
    verdict(good, h('b', {}, message), h('span', { className: 'gray source' },
      result.source_url ? h('a', { href: result.source_url, target: '_blank', rel: 'noopener' }, SOURCES[result.source]) : SOURCES[result.source]));
    flags.set(result.flag);
    if (result.streak) askAboutFlag(q.word_id, result, flags);
    check.textContent = 'Next';
    check.focus();
  }

  const form = h('form', { className: 'stack quiz', autocomplete: 'off' },
    playButton, field, status, actions, hints(q, () => { if (!finished) input.focus(); }));
  form.onsubmit = once(async () => {
    if (finished) return quizPage(id, mode);
    if (mic?.listening) await mic.settle(); // catch a letter still on its way
    if (!input.value.trim()) return input.focus();
    const r = await api(base + '/answer', { method: 'POST', json: { word_id: q.word_id, text: input.value } });
    if (r.correct) return finish(r, 'Correct', true);
    retry = missed = true;
    flags.set(r.flag);
    field.classList.remove('wrong');
    void field.offsetWidth; // replay the shake
    field.classList.add('wrong');
    verdict(false, h('b', {}, 'Incorrect'), override, giveUp);
    input.select();
    if (mic?.listening) beginSpeech();
  });
  override.onclick = once(async () => {
    finish(await api(base + '/override', { method: 'POST', json: { word_id: q.word_id } }), 'Marked correct', true);
  });
  giveUp.onclick = once(async () => {
    finish(await api(base + '/give-up', { method: 'POST', json: { word_id: q.word_id } }), 'Missed', false);
    play(spoken);
  });

  drawMic(wantsMic());
  if (missed) verdict(false, h('b', {}, 'Try again'), override, giveUp);
  show(top, form);
  input.focus();
  play(spoken);
  if (wantsMic() && navigator.mediaDevices) guard(listen)();
}

/** Floats over the page, so it moves nothing. Going to the next word leaves the question for another time. */
function askAboutFlag(id, { flag, streak }, flags) {
  document.querySelector('.toast')?.remove();
  const choose = (level, message) => guard(async () => {
    await saveFlag(id, level);
    flags.set(level);
    ask.remove();
    if (message) toast(message);
    document.querySelector('.check')?.focus();
  });
  const ask = h('div', { className: 'toast ask', role: 'group', 'aria-label': 'Flag' },
    h('span', {}, `Right ${streak} times in a row. Remove the ${FLAGS[flag][0]} flag?`),
    h('span', { className: 'row', style: 'gap:.4rem; flex-wrap:nowrap' },
      h('button', { type: 'button', onclick: choose(0, 'Flag removed') }, 'Remove'),
      h('button', { type: 'button', className: 'keep', onclick: choose(flag) }, 'Keep')));
  document.body.append(ask);
}

/** Definition and sentence, one at a time. The answer is a blank, never text. */
function hints(q, refocus) {
  const kinds = [['definition', 'Definition'], ['sentence', 'Sentence']].filter(([k]) => q[k]);
  if (!kinds.length) return h('p', { className: 'gray' }, 'No definition or sentence found');
  const card = h('div', { role: 'status', style: 'width:100%; display:grid; justify-items:center' });
  const buttons = kinds.map(([kind, label]) => h('button', { type: 'button', 'aria-pressed': 'false', onclick: guard(async e => {
    const button = e.currentTarget;
    const open = button.getAttribute('aria-pressed') === 'true';
    buttons.forEach(b => b.setAttribute('aria-pressed', 'false'));
    refocus();
    if (open) { hush(); return card.replaceChildren(); }
    button.setAttribute('aria-pressed', 'true');
    const { text } = await api(`/words/${q.word_id}/${kind}`);
    const [, part, rest] = kind === 'definition' ? text.match(/^([a-z][a-z ,]{2,24}): (.*)$/s) ?? [, '', text] : [, '', text];
    const pieces = (rest[0].toUpperCase() + rest.slice(1)).split('_____').flatMap((s, i) => i ? [h('span', { className: 'blank', role: 'img', 'aria-label': 'blank' }), s] : [s]);
    card.replaceChildren(h('p', { className: 'card' }, part && h('small', {}, part), pieces));
    play(`/words/${q.word_id}/${kind}/audio`);
  }) }, label));
  return h('div', { className: 'hints' }, h('div', { className: 'segments' }, buttons), card);
}

async function results(id, mode, q) {
  const words = q.total ? await api(`/lists/${id}/${mode}/words`) : [];
  const missed = words.filter(w => w.missed);
  return h('div', { className: 'stack', style: 'padding-top:2rem' },
    h('div', {}, h('h1', {}, q.total ? `${words.length - missed.length} of ${plural(words.length, 'word')}` : 'No words here'),
      h('p', { className: 'gray', style: 'margin-top:.5rem' }, q.total ? 'Spelled right without a miss' : 'Flag some words first, then come back.')),
    missed.length > 0 && h('section', { className: 'stack tight' }, h('h2', {}, 'Missed'),
      h('ul', { className: 'words' }, missed.map(w => wordRow(w, false)))),
    h('div', { className: 'row' },
      h('a', { className: 'button black', href: `#/list/${id}` }, 'Done'),
      q.total > 0 && h('button', { type: 'button', onclick: guard(async () => {
        await api(`/lists/${id}/${mode}/restart`, { method: 'POST' });
        await quizPage(id, mode);
      }) }, 'Go again')));
}

// Space is never part of an answer (spaces in phrases are ignored), so in a quiz it means "listen".
const isSpaceToTalk = e => e.code === 'Space' && question && (e.target === document.body || e.target.name === 'attempt' && !e.target.readOnly);
addEventListener('keydown', e => {
  if (isSpaceToTalk(e)) {
    e.preventDefault();
    if (!e.repeat) guard(question.press)();
  } else if (e.key === 'Escape') question?.clear();
});
const release = () => { if (question) guard(question.release)(); };
addEventListener('keyup', e => { if (e.code === 'Space') release(); });
addEventListener('blur', release);

// --- Routing ---------------------------------------------------------------

const route = guard(async () => {
  question = null;
  document.querySelector('.ask')?.remove();
  closeMic();
  hush();
  scrollTo(0, 0);
  const [, page, id, mode] = location.hash.slice(1).split('/');
  if (page === 'list') await listPage(id);
  else if (page === 'quiz') await quizPage(id, mode in MODES ? mode : 'standard');
  else if (page === 'settings' && listening) settingsPage();
  else await home();
});
addEventListener('hashchange', route);
route();
