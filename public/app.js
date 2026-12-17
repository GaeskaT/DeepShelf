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
  script.title = 'Write a casual, story-like narration — quotes every record that carries this work';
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
    say: "Rights? The record says public domain, which is great news — we can show the pages on screen and read a big chunk of it out loud, not just a quick quote.",
    note: 'safe to show the scan or page on screen.',
  },
  oa: {
    say: "It's under an open licence, so quoting it is pretty comfortable — just credit the journal or archive on screen.",
    note: 'short excerpts are normally fine; credit the journal on screen.',
  },
  borrow: {
    say: "It's borrowable, not free. So none of the original wording goes on screen, and this whole thing stays a paraphrase.",
    note: 'do not screen the full text; paraphrase from a library copy.',
  },
  copyright: {
    say: "It's still in copyright. That makes it background, not something to put on screen — a line or two with credit, and that's it.",
    note: 'background research only. Quote briefly; never show pages.',
  },
  unknown: {
    say: "Nobody's settled the rights on this one yet. Until the holding archive spells out its terms, it stays reference only, and nothing from it goes on air.",
    note: 'reference only until you confirm the holding archive terms.',
  },
};

const SOURCE_NOTES = {
  archive: {
    say: "Quick heads-up about the Internet Archive: whoever scanned this thing wrote the entry, so the date and the name on it are claims, not facts yet. Those get checked against the title page of the actual scan.",
    note: 'Internet Archive metadata is user-supplied — confirm date and attribution against the scan title page.',
  },
  openlibrary: {
    say: "This comes from a library listing, and listings describe editions, not the words inside. So before we say anything about the book, we name the exact edition being quoted.",
    note: 'Library catalogue data — confirm which edition you are quoting.',
  },
  gutenberg: {
    say: "Gutenberg's text was typed up by volunteers. So a typo in the file might just be a typo in the file, not how it was printed. Every quote goes back to a page scan before it goes on air.",
    note: 'Volunteer transcription — check any quote against a page scan first.',
  },
  wikisource: {
    say: "Wikisource is proofread by volunteers, not a publishing house. It's good, but it's not perfect, so every sentence we read out loud is worth a glance against the scan.",
    note: 'Community transcription — spot-check every sentence you read aloud.',
  },
  wikipedia: {
    say: "This one's off Wikipedia — written by volunteers under a share-alike licence. So the wild sentence is a claim on an encyclopedia page, not a primary source yet. The footnotes at the bottom are where it actually gets checked.",
    note: 'Community encyclopedia entry (CC BY-SA) — verify the surprising claim against the cited source before broadcast.',
  },
  arxiv: {
    say: "This is a preprint, which means not peer-reviewed yet and maybe a rough draft of something that changed later. Any number or claim gets taken from the published version.",
    note: 'Preprint — cite the published version for any figure or claim.',
  },
  crossref: {
    say: "What came back is the journal's basic listing info, not the paper itself. So the page numbers and the actual published PDF have to be in hand before we quote a single word.",
    note: 'Journal metadata — get page numbers and the published PDF before quoting.',
  },
  doaj: {
    say: "It's open access, which is great for reading and quoting — but the licence on this exact article still decides whether we can reuse its figures and tables.",
    note: 'Open-access journal — check the licence before reusing figures.',
  },
  openalex: {
    say: "OpenAlex gives us an aggregated record — basically a summary of a summary. Follow the DOI back to the publisher's version before repeating anything here as fact.",
    note: 'Aggregated record — follow the DOI to the publisher version of record.',
  },
  googlebooks: {
    say: "Google Books gives us a listing plus a preview, and previews are patchy. So the exact edition and whether each page is viewable both get checked before anything is quoted.",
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
    const bits = [`${label} has the same title${r.year ? `, dated ${r.year}` : ''}.`];
    if (r.meta) bits.push(/\d/.test(r.meta) ? `Its record shows ${quote(r.meta)}.` : `The only extra thing its record says is ${quote(r.meta)}.`);
    const d = stripInvisible(r.description);
    if (d && !isRawSnippet(d, r.source)) {
      if (d.toLowerCase() === stripInvisible(primary.description).toLowerCase()) bits.push("And it's the same blurb, word for word.");
      else if (r.source === 'gutenberg') bits.push(`It files its edition under the subjects ${quote(d)}.`);
      else if (r.source === 'crossref' || r.source === 'openalex') bits.push(`It places it in ${quote(d)}.`);
      else if (r.source === 'wikisource') bits.push(`It quotes a piece of it: ${quote(d, true)}`);
      else bits.push(`Its summary reads: ${quote(d, true)}`);
    } else if (d) {
      bits.push("Its description is scraped page junk, so we're not reading that out.");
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
  creator: { short: 'creator', speak: 'who wrote it', plain: 'who made it' },
  date: { short: 'date', speak: 'when it showed up', plain: 'when it showed up' },
  summary: { short: 'summary', speak: 'what it actually says', plain: 'what it actually says' },
  usage: { short: 'usage figure', speak: 'how many people have even touched it', plain: 'how many people have even touched it' },
};

// The `meta` string is a different shape of fact per archive; never call a word count "traffic".
function metaSpoken(it) {
  const m = String(it.meta || '').trim();
  if (!m) return null;
  const wc = wordsIn(it);
  if (wc) {
    return {
      kind: 'size',
      say: `The record counts ${quote(m)} — that's roughly ${readTime(wc)} of reading if you go straight through at ${WPM} words a minute.`,
    };
  }
  if (/download|citation|language edition|reads?\b|views?\b/i.test(m)) {
    return {
      kind: 'usage',
      say: `The record shows ${quote(m)}, and that's the exact kind of number that decides how hidden something is.`,
    };
  }
  if (/edition/i.test(m)) {
    return {
      kind: 'scarcity',
      say: `The record shows ${quote(m)}. How many editions a thing got is a pretty big clue to how far it travelled.`,
    };
  }
  return { kind: 'label', say: `There's one more line on the record — ${quote(m)} — and that's it. Nothing about how many people have actually seen it.` };
}

function recordFacts(it) {
  const by = andJoin(it.creators);
  const desc = stripInvisible(it.description);
  const meta = metaSpoken(it);

  const stated = [];
  if (by && it.year) stated.push(`The name on the record is ${by}, and it's dated ${it.year}.`);
  else if (by) stated.push(`The name on the record is ${by}. No date anywhere.`);
  else if (it.year) stated.push(`It's dated ${it.year}, and nobody's name is attached.`);
  else stated.push(`The record gives a title, no author, and no date.`);
  stated.push(`It lives at ${SOURCE_LABEL[it.source] || 'the archive'}, filed as ${KIND_SPOKEN[it.kind] || 'a document'}.`);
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

const seedOf = (s) => {
  let h = 0;
  for (const ch of String(s || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h;
};
const pickFor = (arr, seed) => arr[seed % arr.length];

function buildScript(item) {
  const it = item;
  const rec = recordFacts(it);
  const desc = stripInvisible(it.description);
  const rights = RIGHTS_NOTES[it.rights?.class] || RIGHTS_NOTES.unknown;
  const source = SOURCE_NOTES[it.source] || {};
  const archive = SOURCE_LABEL[it.source] || 'the archive';
  const others = relatedRecords(it);
  const P = [];
  const say = (t) => P.push(String(t || '').replace(/\s+/g, ' ').trim());
  const seed = seedOf(`${it.title}|${it.source}|${it.year || ''}`);
  const title = quote(it.title);

  // Hook: start on the title, the name and the date — never on "I found this while
  // searching for...". The search context comes after the hook has landed.
  let hook;
  if (rec.by && it.year) {
    hook = pickFor([
      `${rec.by} is the name on ${title} — dated ${it.year} — and honestly, the title alone makes you look twice.`,
      `${it.year}. ${rec.by}. And a title that stops you mid-scroll: ${title}.`,
      `${rec.by} put out ${title} in ${it.year}, and the title alone tells you this is going to be a strange ride.`,
    ], seed);
  } else if (rec.by) {
    hook = pickFor([
      `${rec.by} is the name on ${title}, and the title alone makes you look twice. The record doesn't give a date.`,
      `No date on this one — just ${rec.by}, and a title that stops you mid-scroll: ${title}.`,
    ], seed);
  } else if (it.year) {
    hook = pickFor([
      `Somebody in ${it.year} put out something called ${title}. The record doesn't say who, which is already a little suspicious.`,
      `${title}. Dated ${it.year}. No name attached — and the title alone makes you look twice.`,
    ], seed);
  } else {
    hook = pickFor([
      `There's something called ${title}, and the record doesn't say who made it or when. The title alone makes you look twice.`,
      `${title}. No author. No date. Just a title that makes you look twice.`,
    ], seed);
  }
  say(hook);
  say(
    state.q
      ? pickFor([
          `You went digging for ${quote(state.q)} and ${archive} handed back this. Here's what the record can actually prove — and what it flat-out doesn't know.`,
          `It turned up while digging for ${quote(state.q)}, sitting in ${archive}. Here's what the record backs up — and where it goes completely quiet.`,
        ], seed)
      : pickFor([
          `I dug it out of ${archive} and went looking for what's really behind it. Here's what the record can actually prove — and what it flat-out doesn't know.`,
          `It came out of ${archive}. I went chasing the story behind that title, and here's what the record backs up — and where it goes completely quiet.`,
        ], seed),
  );

  say(rec.stated.join(' '));
  if (desc && isRawSnippet(desc, it.source)) {
    say(
      `${archive} doesn't hand back a clean summary here — just scraped page junk: ID numbers, field labels, headings lifted off the page. That's a pointer to the record, not something you'd ever read out loud, so we're skipping it.`,
    );
  } else if (desc) {
    const cut = it.source !== 'wikipedia' && desc.length >= 300;
    const body = cut ? `${desc.replace(/[.\s]+$/, '')}…` : desc;
    if (it.source === 'gutenberg') {
      say(`Gutenberg shelves it under the subject tags ${quote(body)}. Those are labels on a shelf, not a summary — they tell you where it sits, not what it says.`);
    } else if (it.source === 'crossref' || it.source === 'openalex') {
      say(`The record drops it in ${quote(body)}. That's where it was published, not what it actually says.`);
    } else if (it.source === 'wikisource') {
      say(
        `What came back isn't a summary — it's a scrap of the actual text: ${quote(body)}` +
          (cut ? ` It cuts off right there; the real page keeps going.` : ''),
      );
    } else {
      say(
        `Here's how ${archive} describes it: ${quote(body, true)}` +
          (cut
            ? ` The summary stops right there, mid-thought — the rest is on the record page.`
            : ` That's the archive's own blurb, word for word.`),
      );
    }
  } else {
    say(`${archive} doesn't describe this one at all. No blurb, no summary, nothing. Which means if we want to know what's actually in it, we have to go look at the thing itself.`);
  }

  if (others.length) {
    say(`Turns out this one shows up more than once.`);
    say(others.map(relatedSentence(it)).join(' '));
  } else {
    say(`And no — it doesn't turn up anywhere else in your results or on your shelf. It's a single entry, so every quote in this script comes from that one record.`);
  }

  const years = [...new Set([it.year, ...others.map((r) => r.year)].filter(Boolean))];
  if (years.length > 1) {
    say(`Even the dates don't agree: ${andJoin(years.map(String))} ${years.length === 2 ? 'both' : 'all'} show up across the records. So the date stays a question mark, not a fact.`);
  }

  if (source.say) say(source.say);
  say(`And one rule before we go further: everything from here on is either word-for-word from those records or me connecting the dots — and I'll make sure you can hear which is which.`);

  if (rec.gaps.length) {
    say(
      `Here's the catch: the record is thin exactly where it matters. It doesn't tell us ${andJoin(rec.gaps.map((g) => g.speak))}. ` +
        `So anything said about that is me reading between the lines, not something the record proves — and you deserve to know that up front.`,
    );
    if (rec.gaps.length > 1) {
      say(
        `So the honest version is this: no one wrote down ${andJoin(rec.gaps.map((g) => g.plain))}, which makes what follows a reading of one document — not the final word on anything bigger.`,
      );
    }
  } else {
    say(
      `Who made it, when it showed up, what it's about, how far it's travelled — the record's got all four. Which actually raises the bar, because there's nowhere here for a lazy claim to hide.`,
    );
  }

  const basis =
    rec.meta && (rec.meta.kind === 'usage' || rec.meta.kind === 'scarcity')
      ? `built from the figure it shows: ${quote(String(it.meta))}`
      : `worked out from whatever the archive gives up, and this record gives up no traffic figure of its own`;
  say(
    `Here's how buried it is: ${it.rarity} out of 95 on the obscure-o-meter, ${basis}. That's not a review — it doesn't mean good or bad. It just means almost nobody's gotten this far down the shelf.` +
      (it.rarity >= 75
        ? ` Anything that far down wasn't rejected. It was just never found — and those are two very different things.`
        : it.rarity >= 45
          ? ` It's not completely unknown, exactly — but it's not on anyone's shortlist either.`
          : ` By that measure it's been around a bit, so the real question isn't why nobody found it — it's why nobody's argued about it yet.`),
  );

  if (typeof it.bizarre === 'number') {
    say(
      `And the weird factor? ${it.bizarre} out of 95 — ` +
        (it.bizarre >= 80
          ? `the deep end of the shelf. The kind of thing you wouldn't believe if it weren't written down.`
          : it.bizarre >= 60
            ? `properly strange, even if it doesn't look that way at first glance.`
            : `odd in a quiet way. It kind of sneaks up on you.`),
    );
  }

  say(rights.say);

  const fullCite = [it.title, it.creators.join(', '), it.year, archive].filter(Boolean).join('. ');
  say(
    `And the last thing on the record is the line to put on screen: ${quote(fullCite, true)} ` +
      `Stick the link to the record page right underneath it, so anyone watching can go pull the original themselves. Seriously — go read it. That's the best part.`,
  );

  const body = P.filter(Boolean).join('\n\n');

  const used = [it, ...others];
  const L = [];
  L.push(`${quote(it.title)} — narration script`);
  L.push('');
  L.push(
    `Casual, story-like prose meant to be read aloud — the way you'd tell a friend about something strange you just dug up. No runtime target — it runs as long as the record supports, so cut to taste rather than to clock. ` +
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
  L.push('  In its moment: early, late, or right on time — and what being right on time cost it.');
  L.push("  Thesis:       the one line you'd tell a friend; if it takes two sentences, the story isn't clear yet.");
  L.push("  Objection:    the smartest person who'd push back — answer them in one line, or admit they've got a point.");
  L.push('  Left alone:   quietly buried, untranslated, or embarrassing to someone still remembered — pick one and show it, because naming all four says nothing.');
  L.push('  Beneficiary:  who wins if it stays obscure — or say straight out that nobody does.');
  L.push('  Close:        back to the same page and the same words, now that we know what we are looking at.');
  L.push("  Last line:    the line people repeat tomorrow — about the document, not about how fun it was to find.");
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
    $('#scriptMeta').textContent = 'Casual, story-like narration — every quotation verbatim, sources listed below the divider.';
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
