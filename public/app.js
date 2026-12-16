const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const SOURCE_LABEL = {
  archive: 'Internet Archive',
  openlibrary: 'Open Library',
  gutenberg: 'Gutenberg',
  wikisource: 'Wikisource',
  wikipedia: 'Wikipedia',
  arxiv: 'arXiv',
  crossref: 'Crossref',
  doaj: 'DOAJ',
  openalex: 'OpenAlex',
  googlebooks: 'Google Books',
};

const MODES = {
  all: Object.keys(SOURCE_LABEL),
  books: ['archive', 'openlibrary', 'gutenberg', 'googlebooks'],
  stories: ['wikisource', 'archive', 'gutenberg'],
  articles: ['openalex', 'crossref', 'doaj', 'arxiv'],
  facts: ['wikipedia'],
};

const CATS = {
  all: 'Everything',
  places: 'Places & infrastructure',
  history: 'History',
  numbers: 'Maths & numbers',
  language: 'Language',
  science: 'Science & nature',
  technology: 'Inventions & tech',
  culture: 'Culture & arts',
};

const SKEY = 'deepshelf.saved.v1';

const state = {
  view: 'cabinet', // cabinet | dig | shelf
  lastView: 'cabinet',
  q: '',
  mode: 'all',
  obscure: true,
  cat: 'all',
  sort: 'combined',
  items: [],
  seen: new Set(),
  sources: {},
  pillOrder: [],
  saved: loadSaved(),
};

let controller = null;
let paintQueued = false;

/* ------------------------------------------------------------ persistence */

function loadSaved() {
  try {
    return JSON.parse(localStorage.getItem(SKEY)) || [];
  } catch {
    return [];
  }
}
function persistSaved() {
  localStorage.setItem(SKEY, JSON.stringify(state.saved));
  $('#shelfCount').textContent = state.saved.length;
}
const isSaved = (id) => state.saved.some((x) => x.id === id);

/* ------------------------------------------------------------------ views */

function applyChrome() {
  const v = state.view;
  $('#hero').hidden = v !== 'cabinet';
  $('#catSeg').hidden = v !== 'cabinet';
  $('#modeSeg').hidden = v !== 'dig';
  $('#obscureWrap').hidden = v !== 'dig';
  $('#pullMore').hidden = v !== 'cabinet';
  $('#directSection').hidden = v !== 'dig';
  $('#results').hidden = v === 'shelf';
  $('#shelf').hidden = v !== 'shelf';
  $('#sort').disabled = v === 'shelf';
}

function setSort(value) {
  state.sort = value;
  $('#sort').value = value;
}

function setCatButtons(cat) {
  $$('#catSeg button').forEach((b) => b.classList.toggle('on', b.dataset.cat === cat));
}

/* ------------------------------------------------------------------ search */

async function runSearch() {
  const q = $('#q').value.trim();
  if (!q) return;

  if (controller) controller.abort();
  controller = new AbortController();

  state.view = 'dig';
  state.lastView = 'dig';
  state.q = q;
  state.items = [];
  state.seen = new Set();
  state.sources = {};
  state.pillOrder = MODES[state.mode];
  state.pillOrder.forEach((n) => (state.sources[n] = { state: 'loading' }));
  setSort('relevance');
  applyChrome();

  $('#results').textContent = '';
  $('#resultCount').textContent = `Searching ${MODES[state.mode].length} archives for “${q}”…`;
  renderStatus();
  renderDirect();
  syncHash();

  const params = new URLSearchParams({ q, mode: state.mode, obscure: state.obscure ? '1' : '0' });
  try {
    const res = await fetch(`/api/search?${params}`, { signal: controller.signal });
    if (!res.ok || !res.body) throw new Error(`Search failed (${res.status})`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) consume(JSON.parse(line));
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    $('#resultCount').textContent = `Search error: ${err.message}`;
  }
}

/* ----------------------------------------------------------------- cabinet */

// Pulls the bizarre feed: least-known unusual facts plus obscure archive finds.
async function loadCabinet({ append = false, cat = state.cat } = {}) {
  if (controller) controller.abort();
  controller = new AbortController();

  state.view = 'cabinet';
  state.lastView = 'cabinet';
  state.q = '';
  state.cat = CATS[cat] ? cat : 'all';
  if (!append) {
    state.items = [];
    state.seen = new Set();
    state.sources = {};
    $('#results').textContent = '';
  }
  state.pillOrder = ['wikipedia', 'archive', 'wikisource'];
  state.pillOrder.forEach((n) => (state.sources[n] = { state: 'loading' }));
  if (!append) setSort('combined');
  applyChrome();
  $('#resultCount').textContent = append ? 'Pulling more of the bizarre…' : 'Pulling the bizarre and the barely known…';
  renderStatus();
  schedulePaint();
  syncHash();

  const seed = Math.floor(Math.random() * 2147483647) + 1;
  const params = new URLSearchParams({ cat: state.cat, seed: String(seed) });
  try {
    const res = await fetch(`/api/cabinet?${params}`, { signal: controller.signal });
    if (!res.ok || !res.body) throw new Error(`Cabinet failed (${res.status})`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) consume(JSON.parse(line));
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    $('#resultCount').textContent = `Cabinet error: ${err.message}`;
  }
}

function mergeItems(items) {
  let added = 0;
  for (const it of items || []) {
    const k = dedupeKey(it);
    if (state.seen.has(k)) continue;
    state.seen.add(k);
    state.items.push(it);
    added++;
  }
  return added;
}

function consume(ev) {
  if (ev.type === 'start') {
    state.pillOrder = ev.sources || [];
    state.sources = {};
    state.pillOrder.forEach((n) => (state.sources[n] = { state: 'loading' }));
    renderStatus();
  } else if (ev.type === 'facts') {
    const added = mergeItems(ev.items);
    state.sources.wikipedia = { state: ev.error ? 'error' : 'ok', count: added, error: ev.error };
    renderStatus();
    schedulePaint();
    updateCount();
  } else if (ev.type === 'source') {
    const added = mergeItems(ev.items);
    const prev = state.sources[ev.source];
    const count = (prev?.state === 'ok' ? prev.count : 0) + added;
    state.sources[ev.source] = { state: ev.error ? 'error' : 'ok', count, error: ev.error };
    renderStatus();
    schedulePaint();
    updateCount();
  } else if (ev.type === 'done') {
    updateCount();
  }
}

const SORT_NOTE = {
  combined: 'weirdest & least known first',
  bizarre: 'most bizarre first',
  rarity: 'least known first',
  relevance: 'top match from each archive first',
  newest: 'newest first',
};

function updateCount() {
  const n = state.items.length;
  if (state.view === 'shelf') {
    $('#resultCount').textContent = `${state.saved.length} on the shelf`;
    return;
  }
  const loading = Object.values(state.sources).some((s) => s.state === 'loading');
  if (loading && !n) {
    $('#resultCount').textContent =
      state.view === 'cabinet'
        ? 'Pulling the bizarre and the barely known…'
        : `Searching ${MODES[state.mode].length} archives for “${state.q}”…`;
    return;
  }
  if (!n) {
    $('#resultCount').textContent = loading
      ? 'Pulling…'
      : state.view === 'cabinet'
        ? 'The cabinet came back empty — pull again.'
        : 'Nothing found across these archives. Try a broader term or another mode.';
    return;
  }
  const noun = state.view === 'cabinet' ? 'bizarre find' : 'result';
  $('#resultCount').textContent =
    `${n} ${noun}${n === 1 ? '' : 's'} — ${SORT_NOTE[state.sort] || ''}${loading ? ' · still pulling…' : ''}`;
}

const dedupeKey = (it) =>
  `${String(it.title).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 60)}|${it.year || ''}`;

/* --------------------------------------------------------------- rendering */

function schedulePaint() {
  if (paintQueued) return;
  paintQueued = true;
  requestAnimationFrame(() => {
    paintQueued = false;
    paint();
  });
}

function ordered() {
  const items = [...state.items];
  const mix = (x) => (x.bizarre ?? 50) * 0.5 + x.rarity * 0.5;
  if (state.sort === 'combined') return items.sort((a, b) => mix(b) - mix(a) || a.rank - b.rank);
  if (state.sort === 'bizarre') return items.sort((a, b) => (b.bizarre ?? 0) - (a.bizarre ?? 0) || b.rarity - a.rarity || a.rank - b.rank);
  if (state.sort === 'rarity') return items.sort((a, b) => b.rarity - a.rarity || a.rank - b.rank);
  if (state.sort === 'newest') return items.sort((a, b) => (b.year || 0) - (a.year || 0) || a.rank - b.rank);
  return items.sort((a, b) => a.rank - b.rank || b.rarity - a.rarity);
}

function paint() {
  const target = state.view === 'shelf' ? $('#shelf') : $('#results');
  target.textContent = '';
  const items = state.view === 'shelf' ? [...state.saved].reverse() : ordered();
  if (!items.length && state.view === 'shelf') {
    const p = document.createElement('p');
    p.className = 'empty-note';
    p.textContent = 'Your shelf is empty. Hit “+ Shelf” on any find to keep it for the episode.';
    target.append(p);
    return;
  }
  const frag = document.createDocumentFragment();
  items.forEach((it) => frag.append(card(it)));
  target.append(frag);
}

function meter(label, value, title) {
  const wrap = document.createElement('div');
  wrap.className = 'rarity';
  wrap.title = title;
  const name = document.createElement('b');
  name.className = 'mlabel';
  name.textContent = label;
  const rail = document.createElement('span');
  const fill = document.createElement('i');
  fill.style.width = `${value}%`;
  rail.append(fill);
  const num = document.createElement('em');
  num.textContent = value;
  wrap.append(name, rail, num);
  return wrap;
}

function card(it) {
  const el = document.createElement('article');
  el.className = 'card';

  const head = document.createElement('div');
  head.className = 'card-head';
  const kind = document.createElement('span');
  kind.className = 'kind';
  kind.textContent = it.kind;
  const src = document.createElement('span');
  src.className = 'src';
  src.textContent = (SOURCE_LABEL[it.source] || it.source) + (it.categoryLabel ? ` · ${it.categoryLabel}` : '');
  const yr = document.createElement('span');
  yr.className = 'yr';
  yr.textContent = it.year || '·';
  head.append(kind, src, yr);

  const body = document.createElement('div');
  body.className = 'card-body';
  const text = document.createElement('div');
  text.className = 'card-text';

  const h = document.createElement('h3');
  const a = document.createElement('a');
  a.href = /^https?:\/\//i.test(it.url) ? it.url : '#';
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = it.title;
  h.append(a);
  text.append(h);

  if (it.creators?.length) {
    const by = document.createElement('p');
    by.className = 'by';
    by.textContent = it.creators.join(' · ');
    text.append(by);
  }

  const descText = it.hook || it.description || '';
  if (descText) {
    const desc = document.createElement('p');
    desc.className = it.hook ? 'desc hook' : 'desc';
    desc.textContent = descText;
    if (it.hook && it.description) desc.title = it.description;
    text.append(desc);
  }

  if (it.thumb) {
    el.classList.add('with-thumb');
    const img = document.createElement('img');
    img.className = 'thumb';
    img.src = it.thumb;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove());
    body.append(text, img);
  } else {
    body.append(text);
  }
  el.append(head, body);

  if (it.meta) {
    const meta = document.createElement('p');
    meta.className = 'meta';
    meta.textContent = it.meta;
    el.append(meta);
  }

  const foot = document.createElement('div');
  foot.className = 'card-foot';

  const rights = document.createElement('span');
  rights.className = `rights ${it.rights.class}`;
  rights.textContent = it.rights.label;
  rights.title = 'Rights are inferred from the source record — verify before publishing.';

  const scores = document.createElement('div');
  scores.className = 'scores';
  if (typeof it.bizarre === 'number') {
    scores.append(meter('Weird', it.bizarre, 'Bizarre score: how strange the record reads. Heuristic, not a verdict.'));
  }
  scores.append(meter('Cut', it.rarity, 'Deep-cut score: fewer copies / downloads / languages rises higher.'));

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'mini' + (isSaved(it.id) ? ' on' : '');
  save.textContent = isSaved(it.id) ? '✓ Shelved' : '+ Shelf';
  save.addEventListener('click', () => toggleSave(it, save));
  const cite = document.createElement('button');
  cite.type = 'button';
  cite.className = 'mini';
  cite.textContent = 'Cite';
  cite.addEventListener('click', () => copyCite(it, cite));
  const script = document.createElement('button');
  script.type = 'button';
  script.className = 'mini accent';
  script.textContent = 'Script';
  script.title = 'Write the narration in prose — quotes every record that carries this work';
  script.addEventListener('click', () => openScript(it));
  actions.append(save, cite, script);

  foot.append(rights, scores);
  el.append(foot, actions);
  return el;
}

function toggleSave(it, btn) {
  if (isSaved(it.id)) {
    state.saved = state.saved.filter((x) => x.id !== it.id);
    btn.classList.remove('on');
    btn.textContent = '+ Shelf';
  } else {
    state.saved.push(it);
    btn.classList.add('on');
    btn.textContent = '✓ Shelved';
  }
  persistSaved();
  if (state.view === 'shelf') paint();
}

async function copyCite(it, btn) {
  const cite = [it.title, it.creators.join(', '), it.year, SOURCE_LABEL[it.source], it.url]
    .filter(Boolean)
    .join('. ');
  try {
    await navigator.clipboard.writeText(cite);
    flash(btn, 'Copied');
  } catch {
    flash(btn, 'Copy failed');
  }
}

function flash(btn, text) {
  const old = btn.textContent;
  btn.textContent = text;
  setTimeout(() => (btn.textContent = old), 1200);
}

function renderStatus() {
  const wrap = $('#status');
  wrap.textContent = '';
  const order = state.pillOrder.length ? state.pillOrder : MODES[state.mode];
  for (const n of order) {
    const s = state.sources[n] || { state: 'idle' };
    const pill = document.createElement('span');
    pill.className = `pill ${s.state}`;
    pill.textContent =
      (SOURCE_LABEL[n] || n) +
      (s.state === 'ok' ? ` · ${s.count}` : s.state === 'error' ? ' · failed' : s.state === 'loading' ? ' · …' : '');
    if (s.error) pill.title = s.error;
    wrap.append(pill);
  }
}

/* ------------------------------------------------------------------ export */

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function packet(items) {
  const out = [
    '# DeepShelf research packet',
    `_${state.view === 'cabinet' ? `Cabinet · ${CATS[state.cat] || 'Everything'}` : state.q ? `Dig: ${state.q}` : 'Saved shelf'} · ${new Date().toLocaleString()}_`,
    '',
  ];
  items.forEach((it, i) => {
    out.push(`## ${i + 1}. ${it.title}`);
    if (it.categoryLabel) out.push(`**Category:** ${it.categoryLabel}`);
    if (it.creators.length) out.push(`**Creator:** ${it.creators.join(', ')}`);
    if (it.year) out.push(`**Year:** ${it.year}`);
    out.push(`**Source:** ${SOURCE_LABEL[it.source]} — **Rights:** ${it.rights.label}`);
    const scores = [typeof it.bizarre === 'number' ? `bizarre ${it.bizarre}/95` : '', `deep cut ${it.rarity}/95`].filter(Boolean);
    out.push(`**Scores:** ${scores.join(' · ')}`);
    out.push(`**Link:** ${it.url}`);
    if (it.hook) out.push('', it.hook);
    if (it.description && it.description !== it.hook) out.push('', it.description);
    out.push('', '- [ ] Hook / why it matters for the video', '- [ ] Rights cleared for broadcast', '');
  });
  return out.join('\n');
}

function csv(items) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['title', 'creators', 'year', 'source', 'rights', 'bizarre', 'deep_cut', 'url']];
  items.forEach((it) =>
    rows.push([
      it.title,
      it.creators.join('; '),
      it.year || '',
      SOURCE_LABEL[it.source],
      it.rights.label,
      it.bizarre ?? '',
      it.rarity,
      it.url,
    ]),
  );
  return rows.map((r) => r.map(esc).join(',')).join('\r\n');
}

const currentSet = () => (state.view === 'shelf' ? [...state.saved].reverse() : ordered());
const slug = () =>
  (state.view === 'cabinet' ? `cabinet-${state.cat}` : state.q || 'shelf')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase() || 'deepshelf';

/* ---------------------------------------------------------- narration draft */

const WPM = 150; // only used to report read time — never to cap the script

const KIND_SPOKEN = {
  book: 'a book',
  story: 'a short piece of writing',
  text: 'a text',
  paper: 'a preprint',
  article: 'an article',
  fact: 'an encyclopedia entry',
};

// `say` is narration copy that gets read aloud; `note` stays in the production block.
const RIGHTS_NOTES = {
  pd: {
    say: 'The record is flagged as public domain, which means the pages can go on screen and the language can be read at length, not just glanced at in quotation marks.',
    note: 'safe to show the scan or page on screen.',
  },
  oa: {
    say: 'It sits under an open licence, so quoting it is comfortable as long as the journal or archive is credited on screen.',
    note: 'short excerpts are normally fine; credit the journal on screen.',
  },
  borrow: {
    say: 'It is borrowable rather than free, so none of the original wording goes on screen and this treatment stays a paraphrase.',
    note: 'do not screen the full text; paraphrase from a library copy.',
  },
  copyright: {
    say: 'It is still in copyright. It belongs in the argument, not on the screen — a line or two, attributed, and no more than that.',
    note: 'background research only. Quote briefly; never show pages.',
  },
  unknown: {
    say: 'Nothing in the record settles the rights position, so until the holding archive states its terms this stays reference material and nothing from it goes on air.',
    note: 'reference only until you confirm the holding archive terms.',
  },
};

const SOURCE_NOTES = {
  archive: {
    say: 'The Internet Archive entry was written by whoever scanned it, so the date and the attribution are claims rather than facts until they are read off the title page of the scan itself.',
    note: 'Internet Archive metadata is user-supplied — confirm date and attribution against the scan title page.',
  },
  openlibrary: {
    say: 'This comes out of a library catalogue, which describes editions rather than the text, so the edition being quoted has to be named before anything is said about the book.',
    note: 'Library catalogue data — confirm which edition you are quoting.',
  },
  gutenberg: {
    say: 'The Gutenberg text is a volunteer transcription, which means a typo is a typo in the file and not in the original. Every quotation goes back to a page scan before it goes on air.',
    note: 'Volunteer transcription — check any quote against a page scan first.',
  },
  wikisource: {
    say: 'Wikisource is a community transcription, proofread by volunteers rather than by a press, so each sentence that gets read aloud is a sentence worth checking against the scan.',
    note: 'Community transcription — spot-check every sentence you read aloud.',
  },
  wikipedia: {
    say: 'The entry comes from Wikipedia, written by volunteers under a share-alike licence, so the surprising sentence is a claim on an encyclopedia page rather than a primary source — the references at the bottom of the article are where it gets checked.',
    note: 'Community encyclopedia entry (CC BY-SA) — verify the surprising claim against the cited source before broadcast.',
  },
  arxiv: {
    say: 'This is a preprint: not peer-reviewed, and a draft of something that may have changed since. Any figure or claim gets cited from the published version.',
    note: 'Preprint — cite the published version for any figure or claim.',
  },
  crossref: {
    say: 'What came back is journal metadata rather than the paper itself, so the page numbers and the published PDF have to be in hand before anything is quoted.',
    note: 'Journal metadata — get page numbers and the published PDF before quoting.',
  },
  doaj: {
    say: 'It is open access, which covers reading and quoting, but the licence attached to the specific article still decides whether figures and tables can be reproduced.',
    note: 'Open-access journal — check the licence before reusing figures.',
  },
  openalex: {
    say: 'OpenAlex is an aggregated record, a summary of a summary, so the DOI gets followed back to the publisher version before anything here is repeated as fact.',
    note: 'Aggregated record — follow the DOI to the publisher version of record.',
  },
  googlebooks: {
    say: 'The Google Books entry is metadata plus a preview, and previews are patchwork, so the edition and the viewability of each page both get confirmed before anything is quoted.',
    note: 'Google Books metadata — confirm the edition and that the page is viewable.',
  },
};

const citeOf = (it) =>
  [it.title, it.creators.join(', '), it.year, SOURCE_LABEL[it.source], it.url].filter(Boolean).join('. ');

const quote = (text, terminal = false) => {
  let t = stripInvisible(text).replace(/^["“”\s]+|["“”\s]+$/g, '');
  if (!t) return '';
  t = t.replace(/(^|[\s(\[—–\-/])["“]/g, '$1‘').replace(/["”]/g, '’');
  if (terminal && !/[.!?…]$/.test(t)) t += '.';
  return `“${t}”`;
};

const clipQuote = (s) => {
  const t = stripInvisible(s);
  return t.length > 300 ? `${t.slice(0, 297).trimEnd()}…` : t;
};

const normTitle = (t) =>
  String(t || '')
    .toLowerCase()
    .replace(/\s*[;:].*$/, '')
    .replace(/^(the|a|an)\s+/, '')
    .replace(/[^a-z0-9]+/g, '');

// Same normalised title, or one title opening the other once both are long enough to be specific.
function relatedRecords(item) {
  const key = normTitle(item.title);
  if (!key) return [];
  const seen = new Set([item.id]);
  const out = [];
  for (const r of [...state.items, ...state.saved]) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const k = normTitle(r.title);
    if (!k) continue;
    if (k === key || (key.length >= 12 && k.startsWith(key)) || (k.length >= 12 && key.startsWith(k))) out.push(r);
  }
  return out;
}

const quotedField = (r) => {
  const d = stripInvisible(r.description);
  if (!d) return '';
  if (isRawSnippet(d, r.source)) return `catalogue furniture (not read aloud): ${quote(clipQuote(d))}`;
  if (r.source === 'gutenberg') return `subjects: ${quote(clipQuote(d))}`;
  if (r.source === 'crossref' || r.source === 'openalex') return `venue: ${quote(clipQuote(d))}`;
  if (r.source === 'wikisource') return `excerpt: ${quote(clipQuote(d))}`;
  return `summary: ${quote(clipQuote(d))}`;
};

function relatedSentence(primary) {
  return (r) => {
    const label = SOURCE_LABEL[r.source] || 'the archive';
    const bits = [`${label} returns this title too${r.year ? `, dated ${r.year}` : ''}.`];
    if (r.meta) bits.push(/\d/.test(r.meta) ? `Its record reports ${quote(r.meta)}.` : `Its record says only ${quote(r.meta)}.`);
    const d = stripInvisible(r.description);
    if (d && !isRawSnippet(d, r.source)) {
      if (d.toLowerCase() === stripInvisible(primary.description).toLowerCase()) bits.push('It repeats the same summary, word for word.');
      else if (r.source === 'gutenberg') bits.push(`It files its edition under the subjects ${quote(d)}.`);
      else if (r.source === 'crossref' || r.source === 'openalex') bits.push(`It places its edition in ${quote(d)}.`);
      else if (r.source === 'wikisource') bits.push(`It quotes a passage: ${quote(d, true)}`);
      else bits.push(`Its summary reads: ${quote(d, true)}`);
    } else if (d) {
      bits.push('Its description is catalogue furniture rather than prose, so none of it is read here.');
    }
    return bits.join(' ');
  };
}

const andJoin = (arr) => {
  const a = (arr || []).filter(Boolean);
  if (a.length <= 1) return a[0] || '';
  return `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
};

const wordsIn = (it) => {
  const m = String(it.meta || '').match(/([\d,]+)\s+words/i);
  return m ? Number(m[1].replace(/,/g, '')) : null;
};

const readTime = (words) => {
  const min = Math.max(1, Math.round(words / WPM));
  if (min < 90) return `${min} minute${min === 1 ? '' : 's'}`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h} hour${h === 1 ? '' : 's'}${m ? ` ${m} minutes` : ''}`;
};

// Narration may only assert what the catalogue record actually carries.
const GAP_WORDS = {
  creator: { short: 'creator', speak: 'who wrote it' },
  date: { short: 'date', speak: 'when it appeared' },
  summary: { short: 'summary', speak: 'how the archive characterises it' },
  usage: { short: 'usage figure', speak: 'how often anyone has touched it' },
};

// The `meta` string is a different shape of fact per archive; never call a word count "traffic".
function metaSpoken(it) {
  const m = String(it.meta || '').trim();
  if (!m) return null;
  const wc = wordsIn(it);
  if (wc) {
    return {
      kind: 'size',
      say: `The record counts ${quote(m)}, which is about ${readTime(wc)} read straight through at ${WPM} words a minute.`,
    };
  }
  if (/download|citation|language edition|reads?\b|views?\b/i.test(m)) {
    return { kind: 'usage', say: `The record reports ${quote(m)} — the figure the deep-cut score is built from.` };
  }
  if (/edition/i.test(m)) {
    return { kind: 'scarcity', say: `The record reports ${quote(m)}, and how widely a work was printed is how deep or shallow it sits.` };
  }
  return { kind: 'label', say: `The record carries one other line — ${quote(m)} — and nothing more about how far it has travelled.` };
}

function recordFacts(it) {
  const title = quote(it.title);
  const by = andJoin(it.creators);
  const desc = stripInvisible(it.description);
  const meta = metaSpoken(it);

  const stated = [];
  if (by && it.year) stated.push(`${title} is listed as the work of ${by}, appearing in ${it.year}.`);
  else if (by) stated.push(`${title} is listed as the work of ${by}. No date is attached to the record.`);
  else if (it.year) stated.push(`${title} appears in ${it.year}. The record carries no author.`);
  else stated.push(`The record names no author and no date for ${title}.`);
  stated.push(`It is held by ${SOURCE_LABEL[it.source] || 'the archive'}, catalogued as ${KIND_SPOKEN[it.kind] || 'a document'}.`);
  if (meta) stated.push(meta.say);

  const gaps = [];
  if (!by) gaps.push(GAP_WORDS.creator);
  if (!it.year) gaps.push(GAP_WORDS.date);
  // Venue, subject and excerpt fields are not summaries: Crossref/OpenAlex carry a journal name,
  // Gutenberg a subject list, Wikisource a fragment of the text itself.
  const hasSummary = desc && !isRawSnippet(desc, it.source) && !['crossref', 'openalex', 'gutenberg', 'wikisource'].includes(it.source);
  if (!hasSummary) gaps.push(GAP_WORDS.summary);
  if (!meta || meta.kind === 'label') gaps.push(GAP_WORDS.usage);

  return { stated, gaps, by, meta };
}

// Some archives hand back a scraped page fragment instead of a written summary. Quoting that aloud is unusable.
const stripInvisible = (s) =>
  String(s || '')
    .replace(/[\u200B-\u200F\u2028\u2029\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const isRawSnippet = (s, source) =>
  source !== 'wikipedia' && (/\d{5,}/.test(s) || (String(s).match(/\b[A-ZÀ-Ÿ]{4,}\b/g) || []).length >= 3);

function buildScript(item) {
  const it = item;
  const rec = recordFacts(it);
  const desc = stripInvisible(it.description);
  const rights = RIGHTS_NOTES[it.rights?.class] || RIGHTS_NOTES.unknown;
  const source = SOURCE_NOTES[it.source] || {};
  const archive = SOURCE_LABEL[it.source] || 'the archive';
  const others = relatedRecords(it);
  const n = (MODES[state.mode] || []).length;
  const P = [];
  const say = (t) => P.push(String(t || '').replace(/\s+/g, ' ').trim());

  say(
    state.q
      ? `I found ${quote(it.title)} while looking for ${state.q}. ${n ? `It came out of ${n} archive${n === 1 ? '' : 's'} searched at once, and out of everything they returned, this is the record that stayed with me.` : ''}`
      : `I found ${quote(it.title)} in the cabinet I keep coming back to. ${archive} is what holds it. Out of everything in there, this is the record that stayed with me.`,
  );
  say(`Before anything is said about what it means, here is what the records actually claim — quoted from the catalogue entries, not paraphrased from memory.`);

  say(rec.stated.join(' '));
  if (desc && isRawSnippet(desc, it.source)) {
    say(
      `${archive} hands back no written summary of this. What comes through is catalogue furniture — identifiers, field labels, headings lifted out of the page. It is a pointer to the record, not copy, and none of it gets read aloud.`,
    );
  } else if (desc) {
    const cut = it.source !== 'wikipedia' && desc.length >= 300;
    const body = cut ? `${desc.replace(/[.\s]+$/, '')}…` : desc;
    if (it.source === 'gutenberg') {
      say(`Gutenberg files it under the subjects ${quote(body)}, which are tags on a shelf rather than a summary of the text.`);
    } else if (it.source === 'crossref' || it.source === 'openalex') {
      say(`The record places it in ${quote(body)}.`);
    } else if (it.source === 'wikisource') {
      say(
        `The search returns a fragment of the text itself rather than a summary of it: ${quote(body)}` +
          (cut ? ` The fragment is cut at the length the archive serves; the page runs on from there.` : ''),
      );
    } else {
      say(
        `${archive} describes it like this: ${quote(body, true)}` +
          (cut ? ` The summary stops there — the archive cuts it at the length it serves — and the full entry lives on the record page.` : ''),
      );
    }
  } else {
    say(`${archive} offers no description of this one at all. What it holds, it does not explain, which means the document has to be read rather than introduced.`);
  }

  if (others.length) {
    say(others.map(relatedSentence(it)).join(' '));
  } else {
    say(`No other record in your results or on your shelf carries this title, so every quotation in this script comes from the one entry.`);
  }

  const years = [...new Set([it.year, ...others.map((r) => r.year)].filter(Boolean))];
  if (years.length > 1) {
    say(`The records do not agree on a date — ${andJoin(years.map(String))} ${years.length === 2 ? 'both' : 'all'} appear — and where they disagree the date stays an open question rather than a settled fact.`);
  }

  if (source.say) say(source.say);
  say(`Everything from here on is either a quotation from those records or plainly my own reading of them, and you will be able to hear which.`);

  if (rec.gaps.length) {
    say(
      `The entry is thin where it matters: it carries ${andJoin(rec.gaps.map((g) => `no ${g.short}`))}. ` +
        `Anything said here about ${andJoin(rec.gaps.map((g) => g.speak))} is inference, not evidence, ` +
        `and the audience should hear that distinction made rather than discover it later.`,
    );
    if (rec.gaps.length > 1) {
      say(
        `So the honest framing is this: ${andJoin(rec.gaps.map((g) => g.short))} go unrecorded, and what follows is a reading of one document rather than a settled account of a period.`,
      );
    }
  } else {
    say(
      `Creator, date, summary, usage — the entry carries all of it. A record this complete raises the standard for the rest of the piece, because there is no gap left for a weak claim to hide in.`,
    );
  }

  const basis =
    rec.meta && (rec.meta.kind === 'usage' || rec.meta.kind === 'scarcity')
      ? `built from the ${quote(String(it.meta))} it reports`
      : `computed from whatever the archive exposes, and this record carries no traffic figure of its own`;
  say(
    `${archive} places this at ${it.rarity} out of 95 on the deep-cut scale, ${basis}. ` +
      `A high score is not a judgement of quality. It only says that almost nobody has reached this item, and the scale is a pointer rather than a verdict.` +
      (it.rarity >= 75
        ? ` Anything that far down was not rejected. It was never arrived at, and those are different failures.`
        : it.rarity >= 45
          ? ` It is not unknown, exactly — but it is not on anyone's shortlist either.`
          : ` By this scale the item is well travelled, so the question is not why it was missed but why nobody has argued about it.`),
  );

  if (typeof it.bizarre === 'number') {
    say(
      `On the bizarre scale it sits at ${it.bizarre} out of 95 — ` +
        (it.bizarre >= 80
          ? `the strange end of the shelf, the kind of thing that would not be believed if it were not documented.`
          : it.bizarre >= 60
            ? `properly odd, though it does not always look it at first.`
            : `odd in a quiet way rather than a loud one.`),
    );
  }

  say(rights.say);

  const fullCite = [it.title, it.creators.join(', '), it.year, archive].filter(Boolean).join('. ');
  say(
    `The record closes with its own citation, and it is worth reading exactly as the archive prints it: ${quote(fullCite, true)} ` +
      `That line goes on screen at the end, with the link to the record page beneath it, so the audience leaves with the address and not just the story.`,
  );

  const body = P.filter(Boolean).join('\n\n');

  const used = [it, ...others];
  const L = [];
  L.push(`${quote(it.title)} — narration script`);
  L.push('');
  L.push(
    `Prose narration, meant to be read aloud. No runtime target — it runs as long as the record supports, so cut to taste rather than to clock. ` +
      `Nothing here is invented: every quotation above is verbatim from the records listed under SOURCES QUOTED, and where the record is silent the script names the gap instead of filling it. ` +
      `The document's own lines are not in these records; the cues for pulling them sit below the divider, out of the recording.`,
  );
  L.push('');
  L.push(body);
  L.push('');
  L.push('──────────────────────────────────────────────────────────────');
  L.push('END OF NARRATION — everything below this line stays out of the recording.');
  L.push('──────────────────────────────────────────────────────────────');
  L.push('');
  L.push('RECORD');
  L.push(`  Title:     ${it.title}`);
  L.push(`  Creator:   ${rec.by || '[not recorded]'}`);
  L.push(`  Date:      ${it.year || '[not recorded]'}`);
  L.push(`  Kind:      ${it.kind}`);
  L.push(`  Archive:   ${archive}`);
  L.push(`  Deep cut:  ${it.rarity}/95`);
  if (it.meta) L.push(`  Metadata:  ${it.meta}`);
  L.push(`  Link:      ${it.url}`);
  L.push(`  Cite:      ${citeOf(it)}`);
  L.push('');
  L.push(`SOURCES QUOTED (${used.length})`);
  used.forEach((r, i) => {
    const label = SOURCE_LABEL[r.source] || 'the archive';
    L.push(`  ${i + 1}. ${label} — ${quote(r.title)}`);
    L.push(`     ${r.url}`);
    const facts = [];
    const field = quotedField(r);
    if (field) facts.push(field);
    if (r.meta) facts.push(`record figure: ${quote(r.meta)}`);
    facts.push(`${r.rights.label} · deep cut ${r.rarity}/95`);
    L.push(`     ${facts.join(' — ')}`);
    L.push(`     Cite: ${citeOf(r)}`);
  });
  L.push('');
  L.push('PASSAGES TO PULL (not in the catalogue record — copy these from the text itself)');
  L.push('  [ ] the opening sentence — read it flat, then say what it assumes the reader already believes');
  L.push('  [ ] the strangest line, the one nobody would write today — describe the room it was written for; do not condemn it');
  L.push('  [ ] the passage that does the arguing — let it run long enough that the rhythm is heard before anything is explained');
  L.push('  [ ] the ending, or the last line you can find — say what changed between the first passage and this one');
  L.push('');
  L.push('SEGMENT MOVES (writer guidance, not for the mic)');
  L.push(`  Around it:    three things happening in ${it.year || 'the world at that moment'} that this document ignores, answers, or is too late for — verify each from a second source.`);
  L.push('  In its moment: early, late, or exactly on time — and what being on time cost it.');
  L.push('  Thesis:       one sentence; if it needs two, the thinking is not finished.');
  L.push('  Objection:    the sharpest reader who disagrees — answer in one line, or concede it.');
  L.push('  Left alone:   silenced, scarce, untranslated, or embarrassing to someone still remembered — pick one and show it working; naming all four says nothing.');
  L.push('  Beneficiary:  who benefits from it staying obscure — or say plainly that nobody does.');
  L.push('  Close:        back to the same page and the same words, now that we know what we are looking at.');
  L.push('  Last line:    the one the audience repeats — about the document, not about the pleasure of finding it.');
  L.push('');
  L.push('PRODUCTION NOTES');
  L.push(`  Rights:      ${it.rights.label} — ${rights.note}`);
  L.push(`  Verify:      ${source.note || 'Confirm the citation against the holding archive before quoting.'}`);
  L.push('  Gaps:        ' + (rec.gaps.length ? rec.gaps.map((g) => g.short).join(', ') : 'none recorded in this draft'));
  L.push('');
  L.push('BEFORE YOU RECORD');
  L.push('  [ ] every quotation above checked, word for word, against its record page');
  L.push('  [ ] every summary marked as cut short opened in full before it is read aloud');
  L.push('  [ ] all four passages pulled from the text and read once, on mic');
  L.push(
    it.rights.class === 'pd' || it.rights.class === 'oa'
      ? `  [ ] rights confirmed as ${it.rights.label} against the holding archive page`
      : `  [ ] rights: flagged "${it.rights.label}" — nothing goes on screen until this is cleared`,
  );
  L.push('  [ ] date and attribution checked against the scan, not the catalogue');
  L.push('');

  return L.join('\n');
}

const slugOf = (text) =>
  String(text || '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60) || 'deepshelf';

function openScript(item) {
  state.scriptItem = item;
  $('#scriptTitle').textContent = item.title;
  $('#scriptText').value = buildScript(item);
  updateScriptMeta();
  $('#scriptModal').hidden = false;
  $('#scriptText').focus();
  $('#scriptText').setSelectionRange(0, 0);
  $('#scriptText').scrollTop = 0;
}

function closeScript() {
  $('#scriptModal').hidden = true;
}

function updateScriptMeta() {
  const text = $('#scriptText').value;
  // Only the narration above the divider gets read aloud; the reference block must not inflate the estimate.
  const spoken = text.split('END OF NARRATION')[0];
  const count = (spoken.match(/\S+/g) || []).length;
  if (!count) {
    $('#scriptMeta').textContent = 'Prose narration — every quotation verbatim, sources listed below the divider.';
    return;
  }
  const n = (text.match(/SOURCES QUOTED \((\d+)\)/) || [])[1];
  $('#scriptMeta').textContent =
    `${count.toLocaleString()} words of narration · about ${readTime(count)} aloud at ${WPM} wpm · ${n ? `${n} record${n === '1' ? '' : 's'} quoted` : 'sources listed below'}`;
}

/* ------------------------------------------------------- direct deep links */

const enc = encodeURIComponent;
const DIRECT = [
  ['HathiTrust full-text', (q) => `https://babel.hathitrust.org/cgi/ls?q1=${enc(q)};a=srchls;anyall1=all;lmt=ft`],
  ['Chronicling America', (q) => `https://chroniclingamerica.loc.gov/search/pages/results/?andtext=${enc(q)}`],
  ['IA full-text search', (q) => `https://archive.org/search?query=${enc(q)}&sin=TXT`],
  ['WorldCat', (q) => `https://search.worldcat.org/search?q=${enc(q)}`],
  ['Digital Public Library', (q) => `https://dp.la/search?q=${enc(q)}`],
  ['Europeana', (q) => `https://www.europeana.eu/en/search?query=${enc(q)}`],
  ['Trove (AU)', (q) => `https://trove.nla.gov.au/search?keyword=${enc(q)}`],
  ['Google Books', (q) => `https://www.google.com/search?tbm=bks&q=${enc(q)}`],
];

function renderDirect() {
  const q = $('#q').value.trim() || state.q;
  const wrap = $('#directLinks');
  wrap.textContent = '';
  if (!q) {
    const hint = document.createElement('span');
    hint.className = 'muted';
    hint.textContent = 'Run a search to get one-click links into the archives that block app access.';
    wrap.append(hint);
    return;
  }
  for (const [label, build] of DIRECT) {
    const a = document.createElement('a');
    a.className = 'chip';
    a.href = build(q);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = label;
    wrap.append(a);
  }
}

/* ------------------------------------------------------------------- wiring */

const SUGGESTIONS = [
  'monstrous births',
  'mystery airship',
  'sea serpent',
  'penny dreadful',
  'spontaneous combustion',
  'hollow earth',
  'dancing mania',
  'prester john',
  'perpetual motion',
  'spirit rapping',
];

function renderSuggestions() {
  const wrap = $('#suggestions');
  SUGGESTIONS.forEach((term) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = term;
    b.addEventListener('click', () => {
      $('#q').value = term;
      runSearch();
    });
    wrap.append(b);
  });
}

function setMode(mode) {
  state.mode = mode;
  $$('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  renderStatus();
  if (state.q) runSearch();
  else syncHash();
}

function syncHash() {
  const p = new URLSearchParams();
  const view = state.view === 'shelf' ? state.lastView : state.view;
  if (view === 'dig' && state.q) {
    p.set('q', state.q);
    if (state.mode !== 'all') p.set('mode', state.mode);
    if (state.obscure) p.set('obscure', '1');
  } else if (view === 'cabinet' && state.cat !== 'all') {
    p.set('cat', state.cat);
  }
  const hash = p.toString();
  history.replaceState(null, '', hash ? `#${hash}` : location.pathname);
}

function startFromHash() {
  const p = new URLSearchParams((location.hash || '').replace(/^#/, ''));
  const q = (p.get('q') || '').trim();
  if (q) {
    $('#q').value = q;
    if (MODES[p.get('mode')]) {
      state.mode = p.get('mode');
      $$('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
    }
    state.obscure = p.get('obscure') !== '0';
    $('#obscure').checked = state.obscure;
    runSearch();
    return;
  }
  const cat = CATS[p.get('cat')] ? p.get('cat') : 'all';
  setCatButtons(cat);
  loadCabinet({ cat });
}

function toggleShelf() {
  if (state.view === 'shelf') {
    state.view = state.lastView;
  } else {
    state.lastView = state.view;
    state.view = 'shelf';
  }
  applyChrome();
  updateCount();
  paint();
}

$('#searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  runSearch();
});

$('#q').addEventListener('input', renderDirect);

$('#modeSeg').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-mode]');
  if (btn) setMode(btn.dataset.mode);
});

$('#catSeg').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-cat]');
  if (!btn) return;
  setCatButtons(btn.dataset.cat);
  loadCabinet({ cat: btn.dataset.cat });
});

$('#pullMore').addEventListener('click', () => loadCabinet({ append: true }));

$('#obscure').addEventListener('change', (e) => {
  state.obscure = e.target.checked;
  if (state.view === 'dig' && state.q) runSearch();
  else syncHash();
});

$('#sort').addEventListener('change', (e) => {
  state.sort = e.target.value;
  paint();
  updateCount();
});

$('#shelfBtn').addEventListener('click', toggleShelf);

window.addEventListener('hashchange', startFromHash);

$('#exportMd').addEventListener('click', () =>
  download(`deepshelf-${slug()}.md`, packet(currentSet()), 'text/markdown'),
);
$('#exportCsv').addEventListener('click', () =>
  download(`deepshelf-${slug()}.csv`, csv(currentSet()), 'text/csv'),
);

$('#scriptClose').addEventListener('click', closeScript);
$('#scriptModal').addEventListener('click', (e) => {
  if (e.target.id === 'scriptModal') closeScript();
});
$('#scriptText').addEventListener('input', updateScriptMeta);
$('#scriptCopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#scriptText').value);
    flash($('#scriptCopy'), 'Copied');
  } catch {
    flash($('#scriptCopy'), 'Copy failed');
  }
});
$('#scriptDownload').addEventListener('click', () =>
  download(`deepshelf-narration-${slugOf(state.scriptItem?.title || 'draft')}.txt`, $('#scriptText').value, 'text/plain'),
);

document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  if (e.key === 'Escape' && !$('#scriptModal').hidden) {
    closeScript();
    return;
  }
  if (e.key === '/' && !typing) {
    e.preventDefault();
    $('#q').focus();
    $('#q').select();
  }
  if (e.key === 'Escape' && document.activeElement === $('#q')) {
    $('#q').value = '';
    renderDirect();
  }
});

/* --------------------------------------------------------------------- init */

$('#shelfCount').textContent = state.saved.length;
renderSuggestions();
renderStatus();
renderDirect();
applyChrome();
startFromHash();
