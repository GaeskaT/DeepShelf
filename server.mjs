import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import { fileURLToPath } from 'node:url';

dns.setDefaultResultOrder('ipv4first'); // broken IPv6 routes reset TLS handshakes to some archives

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4317);
const UA = 'DeepShelf/1.0 (personal deep-archive research tool)';
const CACHE_TTL = 5 * 60 * 1000;
const cache = new Map();

/* ------------------------------------------------------------------ utils */

const NAMED_ENTITIES = {
  amp: '&',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lt: '<',
  gt: '>',
};

// Numeric refs must go before named ones, and &amp; last, so nothing gets decoded twice.
const codePoint = (n) => (n > 0 && n < 1114112 ? String.fromCodePoint(n) : ' ');

const clean = (s) =>
  String(s ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => codePoint(parseInt(h, 16)))
    .replace(/&#0*(\d+);/g, (_, d) => codePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();

const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

async function get(url, ms = 9000, kind = 'json') {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'user-agent': UA,
          accept: kind === 'json' ? 'application/json' : '*/*',
        },
        signal: AbortSignal.timeout(ms),
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        if (res.status >= 400 && res.status < 500) throw err;
        lastErr = err;
      } else {
        return kind === 'json' ? await res.json() : await res.text();
      }
    } catch (err) {
      if (String(err.message).startsWith('HTTP 4')) throw err;
      lastErr = err;
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
  }
  throw lastErr;
}

// Lower `value` => more obscure => higher score. Heuristic, shown as "deep cut".
function rarity(value, cap) {
  const n = Number(value);
  if (value == null || Number.isNaN(n)) return 50;
  const out = 92 - 80 * (Math.log10(1 + Math.max(0, n)) / Math.log10(1 + cap));
  return Math.round(Math.min(95, Math.max(4, out)));
}

const withTimeout = (promise, ms) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    timer.unref?.();
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });

const yearOf = (t) => {
  const m = String(t ?? '').match(/(1[5-9]\d{2}|20\d{2})/);
  return m ? Number(m[1]) : null;
};

const PD = (note) => ({ class: 'pd', label: note || 'Public domain' });
const OA = (note) => ({ class: 'oa', label: note || 'Open access' });

/* ---------------------------------------------------------------- sources */

const SOURCES = {
  archive: {
    label: 'Internet Archive',
    async search(q, { obscure }) {
      const sort = obscure ? '&sort%5B%5D=downloads+asc' : '';
      const floor = obscure ? ' AND downloads:[1 TO *]' : '';
      const params =
        `q=${encodeURIComponent(`(${q}) AND mediatype:texts${floor}`)}` +
        '&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator&fl%5B%5D=year' +
        '&fl%5B%5D=downloads&fl%5B%5D=licenseurl&fl%5B%5D=description' +
        `&rows=24&output=json${sort}`;
      const data = await get(`https://archive.org/advancedsearch.php?${params}`, 12000);
      const docs = data?.response?.docs || [];
      return docs.map((d, i) => {
        const id = String(d.identifier || '');
        const year = Number(d.year) || yearOf(d.year);
        const lic = String(d.licenseurl || '');
        const rights = /creativecommons\.org/.test(lic)
          ? OA('Creative Commons')
          : year && year <= 1929
            ? PD('Public domain (pre-1930, likely)')
            : { class: 'unknown', label: 'Check rights' };
        const downloads = Number(d.downloads) || 0;
        return {
          id: `ia:${id}`,
          source: 'archive',
          kind: 'text',
          rank: i,
          title: clean(d.title) || id,
          creators: list(d.creator).slice(0, 3).map(clean).filter(Boolean),
          year,
          description: clean(d.description).slice(0, 300),
          rights,
          rarity: rarity(downloads, 5000),
          url: `https://archive.org/details/${encodeURIComponent(id)}`,
          meta: `${downloads.toLocaleString()} downloads`,
        };
      });
    },
  },

  openlibrary: {
    label: 'Open Library',
    async search(q) {
      const fields = 'key,title,author_name,first_publish_year,edition_count,ebook_access,language,ia';
      const data = await get(
        `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=24&fields=${fields}`,
        15000,
      );
      return (data.docs || []).map((d, i) => {
        const acc = d.ebook_access;
        const rights =
          acc === 'public'
            ? PD()
            : acc === 'borrowable'
              ? { class: 'borrow', label: 'Borrowable' }
              : { class: 'copyright', label: 'In copyright' };
        return {
          id: `ol:${d.key}`,
          source: 'openlibrary',
          kind: 'book',
          rank: i,
          title: clean(d.title) || String(d.key),
          creators: list(d.author_name).slice(0, 3).map(clean),
          year: d.first_publish_year || null,
          description: '',
          rights,
          rarity: rarity(d.edition_count, 60),
          url: `https://openlibrary.org${d.key}`,
          meta: `${d.edition_count || '?'} edition${d.edition_count === 1 ? '' : 's'}`,
        };
      });
    },
  },

  gutenberg: {
    label: 'Gutenberg',
    async search(q) {
      try {
        const data = await get(`https://gutendex.com/books?search=${encodeURIComponent(q)}`, 12000);
        return (data.results || []).slice(0, 24).map((b, i) => ({
          id: `pg:${b.id}`,
          source: 'gutenberg',
          kind: 'book',
          rank: i,
          title: clean(b.title) || `Gutenberg #${b.id}`,
          creators: (b.authors || []).map((a) => clean(a.name)).filter(Boolean).slice(0, 3),
          year: null,
          description: (b.subjects || []).slice(0, 4).join(' · '),
          rights: PD(),
          rarity: rarity(b.download_count, 50000),
          url: `https://www.gutenberg.org/ebooks/${b.id}`,
          meta: `${Number(b.download_count || 0).toLocaleString()} downloads`,
        }));
      } catch {
        return await gutenbergOpds(q);
      }
    },
  },

  wikisource: {
    label: 'Wikisource',
    async search(q) {
      const params =
        `action=query&list=search&srsearch=${encodeURIComponent(q)}` +
        '&srlimit=24&srnamespace=0&srprop=snippet%7Cwordcount%7Csize&format=json';
      const data = await get(`https://en.wikisource.org/w/api.php?${params}`, 10000);
      return (data?.query?.search || []).map((s, i) => ({
        id: `ws:${s.pageid}`,
        source: 'wikisource',
        kind: 'story',
        rank: i,
        title: clean(s.title),
        creators: [],
        year: null,
        description: clean(s.snippet).slice(0, 300),
        rights: PD(),
        rarity: s.wordcount && s.wordcount < 2000 ? 82 : s.wordcount && s.wordcount < 8000 ? 60 : 40,
        url: `https://en.wikisource.org/wiki/${encodeURIComponent(String(s.title).replace(/ /g, '_'))}`,
        meta: s.wordcount ? `${s.wordcount.toLocaleString()} words` : '',
      }));
    },
  },

  arxiv: {
    label: 'arXiv',
    async search(q) {
      const xml = await get(
        `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(q)}&max_results=16&sortBy=relevance`,
        15000,
        'text',
      );
      const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].slice(0, 16);
      return entries.map(([, block], i) => {
        const pick = (tag) => {
          const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
          return m ? clean(m[1]) : '';
        };
        const link = pick('id');
        return {
          id: `ax:${link}`,
          source: 'arxiv',
          kind: 'paper',
          rank: i,
          title: pick('title') || 'Untitled preprint',
          creators: [...block.matchAll(/<name>([\s\S]*?)<\/name>/g)].slice(0, 3).map((m) => clean(m[1])),
          year: yearOf(pick('published')),
          description: pick('summary').slice(0, 300),
          rights: OA('Open access (preprint)'),
          rarity: 55,
          url: link || 'https://arxiv.org',
          meta: 'arXiv preprint',
        };
      });
    },
  },

  crossref: {
    label: 'Crossref',
    async search(q) {
      const params =
        `query.bibliographic=${encodeURIComponent(q)}&rows=24` +
        '&select=DOI,title,author,issued,container-title,is-referenced-by-count,license,URL';
      const data = await get(`https://api.crossref.org/works?${params}`, 12000);
      return (data?.message?.items || []).map((w, i) => ({
        id: `cr:${w.DOI}`,
        source: 'crossref',
        kind: 'article',
        rank: i,
        title: clean(list(w.title)[0]) || w.DOI,
        creators: (w.author || [])
          .slice(0, 3)
          .map((a) => clean([a.given, a.family].filter(Boolean).join(' ')))
          .filter(Boolean),
        year: w.issued?.['date-parts']?.[0]?.[0] || null,
        description: clean(list(w['container-title'])[0]),
        rights: list(w.license).length ? OA() : { class: 'unknown', label: 'Check licence' },
        rarity: rarity(w['is-referenced-by-count'], 300),
        url: w.URL || `https://doi.org/${w.DOI}`,
        meta: `${Number(w['is-referenced-by-count'] || 0).toLocaleString()} citations`,
      }));
    },
  },

  doaj: {
    label: 'DOAJ',
    async search(q) {
      const data = await get(
        `https://doaj.org/api/search/articles/${encodeURIComponent(q)}?pageSize=20`,
        12000,
      );
      return (data.results || []).map((r, i) => {
        const b = r.bibjson || {};
        const doi = (b.identifier || []).find((x) => x.type === 'doi')?.id;
        const link = (b.link || []).find((x) => x.type === 'fulltext')?.url || (doi ? `https://doi.org/${doi}` : '');
        return {
          id: `doaj:${doi || b.title || i}`,
          source: 'doaj',
          kind: 'article',
          rank: i,
          title: clean(b.title) || 'Untitled',
          creators: (b.author || []).slice(0, 3).map((a) => clean(a.name)).filter(Boolean),
          year: b.year ? Number(b.year) : null,
          description: clean(b.abstract).slice(0, 300),
          rights: OA(),
          rarity: 62,
          url: link || 'https://doaj.org',
          meta: clean(b.journal?.title),
        };
      });
    },
  },

  openalex: {
    label: 'OpenAlex',
    async search(q) {
      let url =
        `https://api.openalex.org/works?search=${encodeURIComponent(q)}` +
        '&per_page=24&filter=is_oa:true' +
        '&select=doi,title,publication_year,cited_by_count,open_access,primary_location,authorships';
      if (process.env.OPENALEX_API_KEY) url += `&api_key=${encodeURIComponent(process.env.OPENALEX_API_KEY)}`;
      const data = await get(url, 12000);
      return (data.results || []).map((w, i) => {
        const loc = w.primary_location || {};
        return {
          id: `oa:${w.doi || loc.landing_page_url || i}`,
          source: 'openalex',
          kind: 'article',
          rank: i,
          title: clean(w.title) || 'Untitled',
          creators: (w.authorships || [])
            .slice(0, 3)
            .map((a) => clean(a.author?.display_name))
            .filter(Boolean),
          year: w.publication_year || null,
          description: clean(loc.source?.display_name),
          rights: OA(),
          rarity: rarity(w.cited_by_count, 400),
          url: w.doi || w.open_access?.oa_url || loc.landing_page_url || 'https://openalex.org',
          meta: `${Number(w.cited_by_count || 0).toLocaleString()} citations`,
        };
      });
    },
  },

  googlebooks: {
    label: 'Google Books',
    async search(q) {
      const key = process.env.GOOGLE_BOOKS_KEY;
      const url =
        `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=20&printType=BOOKS` +
        (key ? `&key=${encodeURIComponent(key)}` : '');
      const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(9000) });
      if (!res.ok) {
        throw new Error(
          res.status === 429
            ? 'Daily quota used up (set GOOGLE_BOOKS_KEY for your own)'
            : `HTTP ${res.status}`,
        );
      }
      const data = await res.json();
      return (data.items || []).map((it, i) => {
        const v = it.volumeInfo || {};
        const a = it.accessInfo || {};
        return {
          id: `gb:${it.id}`,
          source: 'googlebooks',
          kind: 'book',
          rank: i,
          title: clean(v.title) || 'Untitled',
          creators: (v.authors || []).slice(0, 3).map(clean),
          year: yearOf(v.publishedDate),
          description: clean(v.description).slice(0, 300),
          rights: a.publicDomain
            ? PD('Public domain')
            : a.viewability === 'NO_PAGES'
              ? { class: 'copyright', label: 'No preview' }
              : { class: 'unknown', label: 'Preview available' },
          rarity: rarity(v.ratingsCount, 5000),
          url: v.infoLink || `https://books.google.com/books?id=${it.id}`,
          meta: clean(v.publisher),
        };
      });
    },
  },
};

async function gutenbergOpds(q) {
  const xml = await get(`https://www.gutenberg.org/ebooks/search.opds/?query=${encodeURIComponent(q)}`, 15000, 'text');
  if (!/<\?xml/.test(xml.slice(0, 200))) throw new Error('Gutenberg unreachable');
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].slice(0, 24);
  return entries.map(([, b], i) => {
    const pick = (tag) => {
      const m = b.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
      return m ? clean(m[1]) : '';
    };
    const href = b.match(/<link[^>]+href="([^"]+)"/)?.[1] || '';
    return {
      id: `pg:${href || i}`,
      source: 'gutenberg',
      kind: 'book',
      rank: i,
      title: pick('title') || 'Untitled',
      creators: [...b.matchAll(/<name>([\s\S]*?)<\/name>/g)].slice(0, 3).map((m) => clean(m[1])),
      year: yearOf(pick('dc:date')),
      description: '',
      rights: PD(),
      rarity: 55,
      url: href || 'https://www.gutenberg.org',
      meta: 'Gutenberg catalogue',
    };
  });
}

const MODES = {
  all: Object.keys(SOURCES),
  books: ['archive', 'openlibrary', 'gutenberg', 'googlebooks'],
  stories: ['wikisource', 'archive', 'gutenberg'],
  articles: ['openalex', 'crossref', 'doaj', 'arxiv'],
};

/* ----------------------------------------------------------------- server */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(buf);
  });
}

async function handleSearch(res, url) {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
  const mode = url.searchParams.get('mode') || 'all';
  const obscure = url.searchParams.get('obscure') === '1';
  if (!q) {
    res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"missing q"}');
    return;
  }
  const enabled = (MODES[mode] || MODES.all).filter((n) => SOURCES[n]);

  let closed = false;
  res.on('close', () => { closed = true; });
  res.writeHead(200, {
    'content-type': 'application/x-ndjson; charset=utf-8',
    'cache-control': 'no-store',
  });
  const send = (obj) => { if (!closed) res.write(JSON.stringify(obj) + '\n'); };

  send({ type: 'start', q, mode, sources: enabled });

  await Promise.all(
    enabled.map(async (name) => {
      const key = `${name}|${q.toLowerCase()}|${obscure ? 1 : 0}`;
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < CACHE_TTL) {
        send({ type: 'source', source: name, items: hit.items, cached: true });
        return;
      }
      try {
        const items = await withTimeout(SOURCES[name].search(q, { obscure }), 20000);
        cache.set(key, { at: Date.now(), items });
        send({ type: 'source', source: name, items });
      } catch (e) {
        send({ type: 'source', source: name, items: [], error: String(e?.message || e).slice(0, 140) });
      }
    }),
  );
  send({ type: 'done' });
  if (!closed) res.end();
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/api/search') {
      handleSearch(res, url).catch((e) => {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: String(e?.message || e) }));
      });
      return;
    }
    serveStatic(res, url.pathname);
  })
  .listen(PORT, '127.0.0.1', () => {
    console.log(`\n  DeepShelf running → http://127.0.0.1:${PORT}\n`);
    console.log('  Sources: ' + Object.entries(SOURCES).map(([k, v]) => `${k} (${v.label})`).join(', '));
    console.log('  Optional keys: GOOGLE_BOOKS_KEY, OPENALEX_API_KEY\n');
  });
