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
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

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
        if (res.status >= 400 && res.status < 500 && res.status !== 429) throw err;
        lastErr = err;
      } else {
        return kind === 'json' ? await res.json() : await res.text();
      }
    } catch (err) {
      if (String(err.message).startsWith('HTTP 4') && !String(err.message).startsWith('HTTP 429')) throw err;
      lastErr = err;
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
  }
  throw lastErr;
}

// Wikimedia anonymous API calls are tightly rate-limited, so they go through one
// serialised queue that spaces requests out and honours 429 Retry-After.
let wikiChain = Promise.resolve();
let wikiLast = 0;
function wikiGet(url, ms = 15000) {
  const run = async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const gap = 500 - (Date.now() - wikiLast);
      if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      wikiLast = Date.now();
      let res;
      try {
        res = await fetch(url, {
          headers: { 'user-agent': UA, accept: 'application/json' },
          signal: AbortSignal.timeout(ms),
        });
      } catch (err) {
        if (attempt === 2) throw err;
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        continue;
      }
      if (res.ok) {
        const text = await res.text();
        try {
          return JSON.parse(text);
        } catch {
          throw new Error('Unexpected non-JSON response');
        }
      }
      const err = new Error(`HTTP ${res.status}`);
      err.retryAfter = Number(res.headers.get('retry-after')) || 0;
      if (res.status === 429 && attempt < 2) {
        await new Promise((r) => setTimeout(r, Math.min(err.retryAfter || 5, 15) * 1000));
        continue;
      }
      throw err;
    }
  };
  const p = wikiChain.then(run, run);
  wikiChain = p.catch(() => {});
  return p;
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

/* ------------------------------------------------------------ bizarre score */

// Signals of the strange. Each distinct family that hits nudges the score up (diminishing returns).
const WEIRD_WORDS = [
  /monstrous?/i, /prodig(y|ies)/i, /bizarre/i, /strange/i, /weird/i, /unusual/i, /impossible/i,
  /phantom/i, /ghost/i, /apparition/i, /spectre|specter/i, /haunt/i, /curse/i, /hoax/i,
  /forg(ed|ery)|forger/i, /fraud/i, /mermaid/i, /sea[- ]serpent/i, /kraken/i, /dragon/i,
  /monster/i, /giant/i, /dwarf/i, /two[- ]headed/i, /flying/i, /airship/i, /balloon/i,
  /meteor/i, /comet/i, /wonder/i, /secret/i, /forbidden/i, /occult/i, /witch/i, /devil/i,
  /demon/i, /angel/i, /miracle/i, /prophec/i, /apocalyp/i, /immortal/i, /resurrect/i,
  /vanish/i, /disappear/i, /\blost\b/i, /hidden/i, /forgotten/i, /tomb/i, /mumm(y|ies)/i,
  /skeleton/i, /skull/i, /corpse/i, /\bdeath\b/i, /\bdied\b/i, /\bkilled\b/i, /murder/i,
  /execut/i, /poison/i, /madness/i, /\binsane|insanity\b/i, /plague/i, /dancing/i,
  /\bcult\b/i, /prophet/i, /\bsect\b/i, /utopia/i, /paradox/i, /curiosit/i, /mystery|mysterious/i,
  /puzzle/i, /cipher/i, /\bcode\b/i, /manuscript/i, /invent/i, /patent/i, /\bfake/i,
  /trick/i, /illusion/i, /magic/i, /alchem/i, /philosopher'?s stone/i, /elixir/i,
  /perpetual/i, /spontaneous/i, /combustion/i, /explod/i, /laugh/i, /invisible/i,
  /time travel/i, /fourth dimension/i, /flatland/i, /hollow/i, /subterranean/i, /underground/i,
  /tunnel/i, /treasure/i, /diamond/i, /spirit/i, /seance|séance/i, /ouija|planchette/i,
  /telepath/i, /psychic/i, /mesmer/i, /hypno/i, /vampire/i, /werewolf/i, /zombie/i,
  /fairy|fairies/i, /unicorn/i, /basilisk/i, /tarot/i, /crystal/i, /scry/i, /singular/i,
  /extraordinary/i, /remarkable/i, /account of/i, /relation of/i, /true story/i,
];

// Base per provenance: 50 = plain record, 68 = curated oddity.
function bizarreScore(text, base = 50) {
  const t = String(text || '');
  let hits = 0;
  for (const re of WEIRD_WORDS) if (re.test(t)) hits++;
  return clamp(Math.round(base + 26 * (1 - Math.exp(-hits / 4))), 10, 96);
}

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
        const title = clean(d.title) || id;
        const description = clean(d.description).slice(0, 300);
        return {
          id: `ia:${id}`,
          source: 'archive',
          kind: 'text',
          rank: i,
          title,
          creators: list(d.creator).slice(0, 3).map(clean).filter(Boolean),
          year,
          description,
          rights,
          rarity: rarity(downloads, 5000),
          bizarre: bizarreScore(`${title} ${description}`, 55),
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
        const title = clean(d.title) || String(d.key);
        return {
          id: `ol:${d.key}`,
          source: 'openlibrary',
          kind: 'book',
          rank: i,
          title,
          creators: list(d.author_name).slice(0, 3).map(clean),
          year: d.first_publish_year || null,
          description: '',
          rights,
          rarity: rarity(d.edition_count, 60),
          bizarre: bizarreScore(title, 50),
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
        return (data.results || []).slice(0, 24).map((b, i) => {
          const title = clean(b.title) || `Gutenberg #${b.id}`;
          const description = (b.subjects || []).slice(0, 4).join(' · ');
          return {
            id: `pg:${b.id}`,
            source: 'gutenberg',
            kind: 'book',
            rank: i,
            title,
            creators: (b.authors || []).map((a) => clean(a.name)).filter(Boolean).slice(0, 3),
            year: null,
            description,
            rights: PD(),
            rarity: rarity(b.download_count, 50000),
            bizarre: bizarreScore(`${title} ${description}`, 52),
            url: `https://www.gutenberg.org/ebooks/${b.id}`,
            meta: `${Number(b.download_count || 0).toLocaleString()} downloads`,
          };
        });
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
      const data = await wikiGet(`https://en.wikisource.org/w/api.php?${params}`, 10000);
      return (data?.query?.search || []).map((s, i) => {
        const title = clean(s.title);
        const description = clean(s.snippet).slice(0, 300);
        return {
          id: `ws:${s.pageid}`,
          source: 'wikisource',
          kind: 'story',
          rank: i,
          title,
          creators: [],
          year: null,
          description,
          rights: PD(),
          rarity: s.wordcount && s.wordcount < 2000 ? 82 : s.wordcount && s.wordcount < 8000 ? 60 : 40,
          bizarre: bizarreScore(`${title} ${description}`, 54),
          url: `https://en.wikisource.org/wiki/${encodeURIComponent(String(s.title).replace(/ /g, '_'))}`,
          meta: s.wordcount ? `${s.wordcount.toLocaleString()} words` : '',
        };
      });
    },
  },

  wikipedia: {
    label: 'Wikipedia',
    async search(q) {
      const params = new URLSearchParams({
        action: 'query',
        generator: 'search',
        gsrsearch: q,
        gsrlimit: '18',
        gsrnamespace: '0',
        prop: 'extracts|pageimages|langlinks|info',
        inprop: 'url',
        exintro: '1',
        explaintext: '1',
        exsentences: '2',
        exlimit: '20',
        piprop: 'thumbnail',
        pithumbsize: '480',
        lllimit: '500',
        format: 'json',
        formatversion: '2',
      });
      const data = await wikiGet(`https://en.wikipedia.org/w/api.php?${params}`, 12000);
      const pages = (data?.query?.pages || []).slice().sort((a, b) => (a.index || 0) - (b.index || 0));
      return pages
        .filter((p) => !p.missing && p.extract)
        .slice(0, 18)
        .map((p, i) => {
          const title = clean(p.title);
          const description = clean(p.extract).slice(0, 320);
          const langs = langCount(p);
          return {
            id: `wp:${p.pageid}`,
            source: 'wikipedia',
            kind: 'fact',
            rank: i,
            title,
            creators: [],
            year: yearOf(description),
            description,
            rights: OA('CC BY-SA'),
            rarity: rarity(langs, 300),
            bizarre: bizarreScore(`${title} ${description}`, 62),
            url: p.fullurl || `https://en.wikipedia.org/?curid=${p.pageid}`,
            meta: `${langs + 1} language edition${langs ? 's' : ''}`,
            thumb: p.thumbnail?.source || '',
          };
        });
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
        const title = pick('title') || 'Untitled preprint';
        const description = pick('summary').slice(0, 300);
        return {
          id: `ax:${link}`,
          source: 'arxiv',
          kind: 'paper',
          rank: i,
          title,
          creators: [...block.matchAll(/<name>([\s\S]*?)<\/name>/g)].slice(0, 3).map((m) => clean(m[1])),
          year: yearOf(pick('published')),
          description,
          rights: OA('Open access (preprint)'),
          rarity: 55,
          bizarre: bizarreScore(`${title} ${description}`, 48),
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
      return (data?.message?.items || []).map((w, i) => {
        const title = clean(list(w.title)[0]) || w.DOI;
        const description = clean(list(w['container-title'])[0]);
        return {
          id: `cr:${w.DOI}`,
          source: 'crossref',
          kind: 'article',
          rank: i,
          title,
          creators: (w.author || [])
            .slice(0, 3)
            .map((a) => clean([a.given, a.family].filter(Boolean).join(' ')))
            .filter(Boolean),
          year: w.issued?.['date-parts']?.[0]?.[0] || null,
          description,
          rights: list(w.license).length ? OA() : { class: 'unknown', label: 'Check licence' },
          rarity: rarity(w['is-referenced-by-count'], 300),
          bizarre: bizarreScore(`${title} ${description}`, 46),
          url: w.URL || `https://doi.org/${w.DOI}`,
          meta: `${Number(w['is-referenced-by-count'] || 0).toLocaleString()} citations`,
        };
      });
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
        const title = clean(b.title) || 'Untitled';
        const description = clean(b.abstract).slice(0, 300);
        return {
          id: `doaj:${doi || b.title || i}`,
          source: 'doaj',
          kind: 'article',
          rank: i,
          title,
          creators: (b.author || []).slice(0, 3).map((a) => clean(a.name)).filter(Boolean),
          year: b.year ? Number(b.year) : null,
          description,
          rights: OA(),
          rarity: 62,
          bizarre: bizarreScore(`${title} ${description}`, 46),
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
        const title = clean(w.title) || 'Untitled';
        const description = clean(loc.source?.display_name);
        return {
          id: `oa:${w.doi || loc.landing_page_url || i}`,
          source: 'openalex',
          kind: 'article',
          rank: i,
          title,
          creators: (w.authorships || [])
            .slice(0, 3)
            .map((a) => clean(a.author?.display_name))
            .filter(Boolean),
          year: w.publication_year || null,
          description,
          rights: OA(),
          rarity: rarity(w.cited_by_count, 400),
          bizarre: bizarreScore(`${title} ${description}`, 46),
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
        const title = clean(v.title) || 'Untitled';
        const description = clean(v.description).slice(0, 300);
        return {
          id: `gb:${it.id}`,
          source: 'googlebooks',
          kind: 'book',
          rank: i,
          title,
          creators: (v.authors || []).slice(0, 3).map(clean),
          year: yearOf(v.publishedDate),
          description,
          rights: a.publicDomain
            ? PD('Public domain')
            : a.viewability === 'NO_PAGES'
              ? { class: 'copyright', label: 'No preview' }
              : { class: 'unknown', label: 'Preview available' },
          rarity: rarity(v.ratingsCount, 5000),
          bizarre: bizarreScore(`${title} ${description}`, 50),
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
    const title = pick('title') || 'Untitled';
    return {
      id: `pg:${href || i}`,
      source: 'gutenberg',
      kind: 'book',
      rank: i,
      title,
      creators: [...b.matchAll(/<name>([\s\S]*?)<\/name>/g)].slice(0, 3).map((m) => clean(m[1])),
      year: yearOf(pick('dc:date')),
      description: '',
      rights: PD(),
      rarity: 55,
      bizarre: bizarreScore(title, 52),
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
  facts: ['wikipedia'],
};

/* -------------------------------------------------------------- the cabinet */

const WIKI_SUBPAGES = [
  ['places', 'Places_and_infrastructure', 'Places & infrastructure'],
  ['history', 'History', 'History'],
  ['numbers', 'Mathematics_and_numbers', 'Maths & numbers'],
  ['language', 'Language', 'Language'],
  ['science', 'Science', 'Science & nature'],
  ['technology', 'Technology,_inventions_and_products', 'Inventions & tech'],
  ['culture', 'Popular_culture,_entertainment_and_the_arts', 'Culture & arts'],
];
const CAT_LABEL = { all: 'Everything', ...Object.fromEntries(WIKI_SUBPAGES.map(([k, , l]) => [k, l])) };

const langCount = (p) => (Array.isArray(p?.langlinks) ? p.langlinks.length : 0);

// Turn wikitext table-cell markup into plain prose (wiki links keep their label, templates vanish).
const stripWiki = (s) => {
  let out = String(s ?? '')
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/\[\[(?:File|Image|Category|Media):[^\]]*\]\]/gi, '')
    .replace(/\{\{(?:icon|classicon)\|[^}]*\}\}/gi, '');
  for (let i = 0; i < 3; i++) {
    out = out.replace(/\{\{([^{}]*)\}\}/g, (m, inner) => {
      const parts = inner.split('|');
      const name = (parts[0] || '').trim().toLowerCase();
      if (['em', 'nowrap', 'nobr', 'small', 'lang', 'transl', 'lit', 'sic', 'abbr'].includes(name)) {
        return parts[parts.length - 1] ?? '';
      }
      if (name === 'pb' || name === 'spnd' || name === 'spaced en dash' || name === 'snd') return ' ';
      return ' ';
    });
  }
  out = out
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/\[(?:https?:)?\/\/[^\s\]]+\s+([^\]]*)\]/g, '$1')
    .replace(/'''?/g, '');
  return clean(out);
};

// Each unusual-article subpage is a wikitable: `| '''[[Title]]'''` followed by a one-line hook.
function parseWeirdPage(wikitext, cat) {
  const out = [];
  const lines = String(wikitext || '').split('\n');
  let section = '';
  const titleRe =
    /^\|\s*(?:width="[^"]*"\s*\|\s*)?(?:\{\{[^{}]*\}\}\s*)*'''\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]'''/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h = line.match(/^===\s*(.+?)\s*===/);
    if (h) {
      section = stripWiki(h[1]);
      continue;
    }
    if (/^==[^=]/.test(line)) {
      section = '';
      continue;
    }
    const m = line.match(titleRe);
    if (!m) continue;
    let hookRaw = '';
    for (let j = i + 1; j < lines.length && j <= i + 4; j++) {
      const nxt = lines[j];
      if (/^\|-/.test(nxt) || /^\|\}/.test(nxt)) break;
      const dm = nxt.match(/^\|\s*(?:width="[^"]*"\s*\|\s*)?(.*)$/);
      if (!dm) continue;
      if (/^\{\{[^{}]*\}\}\s*'''\[\[/.test(dm[1]) || /^'''\[\[/.test(dm[1].trim())) break;
      hookRaw = dm[1];
      break;
    }
    if (!hookRaw) continue;
    const title = clean(m[2] || m[1]);
    if (!title || /^(?:File|Image|Category|Portal|Template|Wikipedia|wikt|Wiktionary):/i.test(title)) continue;
    const hook = /\{\{|\}\}|#expr/.test(hookRaw) ? '' : stripWiki(hookRaw);
    out.push({ title, cat, section, hook });
  }
  return out;
}

let poolCache = { at: 0, entries: [] };

async function getWeirdPool() {
  if (poolCache.entries.length && Date.now() - poolCache.at < 6 * 3600 * 1000) return poolCache.entries;
  // One multi-title request pulls every subpage's wikitext; the anonymous API budget is small.
  const titles = WIKI_SUBPAGES.map(([, sub]) => `Wikipedia:Unusual articles/${sub.replace(/_/g, ' ')}`);
  const params = new URLSearchParams({
    action: 'query',
    prop: 'revisions',
    rvslots: 'main',
    rvprop: 'content',
    titles: titles.join('|'),
    format: 'json',
    formatversion: '2',
  });
  const data = await wikiGet(`https://en.wikipedia.org/w/api.php?${params}`, 15000);
  const byTitle = new Map((data?.query?.pages || []).map((p) => [p.title, p]));
  const chunks = WIKI_SUBPAGES.map(([cat, sub]) => {
    const want = `Wikipedia:Unusual articles/${sub.replace(/_/g, ' ')}`;
    const content = byTitle.get(want)?.revisions?.[0]?.slots?.main?.content || '';
    return parseWeirdPage(content, cat);
  });
  const seen = new Set();
  const entries = [];
  for (const row of chunks.flat()) {
    const k = row.title.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    entries.push({ ...row, id: `wp:${k.replace(/[^a-z0-9]+/g, '-')}` });
  }
  if (entries.length) poolCache = { at: Date.now(), entries };
  return entries;
}

function seededShuffle(arr, seed) {
  const a = [...arr];
  let s = (Number(seed) >>> 0) || 1;
  const rnd = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const WIKI_BATCH = 20;
const pageCache = new Map(); // title -> { at, page }

async function wikiPages(titles) {
  const fresh = Date.now() - 12 * 3600 * 1000;
  const results = new Map();
  const missing = [];
  for (const t of titles) {
    const hit = pageCache.get(t);
    if (hit && hit.at > fresh) results.set(t, hit.page);
    else missing.push(t);
  }
  for (let i = 0; i < missing.length; i += WIKI_BATCH) {
    const chunk = missing.slice(i, i + WIKI_BATCH);
    const params = new URLSearchParams({
      action: 'query',
      prop: 'extracts|pageimages|langlinks|info',
      inprop: 'url',
      exintro: '1',
      explaintext: '1',
      exsentences: '3',
      exlimit: '20',
      piprop: 'thumbnail',
      pithumbsize: '480',
      lllimit: '500',
      redirects: '1',
      titles: chunk.join('|'),
      format: 'json',
      formatversion: '2',
    });
    try {
      const data = await wikiGet(`https://en.wikipedia.org/w/api.php?${params}`, 15000);
      const q = data?.query || {};
      const norm = new Map((q.normalized || []).map((x) => [x.from, x.to]));
      const redir = new Map((q.redirects || []).map((x) => [x.from, x.to]));
      const byTitle = new Map((q.pages || []).map((p) => [p.title, p]));
      for (const t of chunk) {
        let cur = norm.get(t) || t;
        for (let hop = 0; hop < 2; hop++) cur = redir.get(cur) || cur;
        const p = byTitle.get(cur);
        if (p && !p.missing) {
          results.set(t, p);
          pageCache.set(t, { at: Date.now(), page: p });
        }
      }
    } catch (e) {
      if (i === 0 && results.size === 0) throw e;
    }
  }
  return results;
}

async function factsFromSlice(slice) {
  const pages = await wikiPages(slice.map((e) => e.title));
  const items = [];
  slice.forEach((e, idx) => {
    const p = pages.get(e.title);
    if (!p) return;
    const extract = clean(p.extract || '');
    if (!extract && !e.hook) return;
    const langs = langCount(p);
    const description = extract || e.hook;
    items.push({
      id: e.id,
      source: 'wikipedia',
      kind: 'fact',
      rank: idx,
      title: e.title,
      creators: [],
      year: yearOf(description),
      hook: e.hook || '',
      description,
      rights: OA('CC BY-SA'),
      rarity: rarity(langs, 300),
      bizarre: bizarreScore(`${e.title} ${e.hook} ${extract}`, 66),
      category: e.cat,
      categoryLabel: CAT_LABEL[e.cat] || '',
      url: p.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(e.title.replace(/ /g, '_'))}`,
      meta: `${langs + 1} language edition${langs ? 's' : ''}`,
      thumb: p.thumbnail?.source || '',
      langs,
    });
  });
  return items;
}

// Oddity probes: quoted phrases that pull genuinely strange, old, barely-touched records.
const CABINET_PROBES = {
  places: {
    ia: [
      { q: '"phantom island" OR "sunken island" OR "lost island"', from: 1750, to: 1930 },
      { q: '"hollow earth" OR "subterranean world"', from: 1750, to: 1930 },
      { q: '"fountain of youth" OR "el dorado"', from: 1700, to: 1930 },
      { q: '"buried treasure" OR "captain kidd"', from: 1750, to: 1930 },
      { q: '"lost colony" OR "roanoke"', from: 1830, to: 1930 },
      { q: '"underground city" OR "subterranean city"', from: 1750, to: 1930 },
      { q: '"seven cities" OR "city of gold"', from: 1700, to: 1930 },
    ],
    ws: ['phantom island', 'subterranean world', 'buried treasure'],
  },
  history: {
    ia: [
      { q: '"dancing mania" OR "tarantism"', from: 1700, to: 1930 },
      { q: '"children\'s crusade"', from: 1750, to: 1930 },
      { q: '"prester john"', from: 1600, to: 1930 },
      { q: '"monstrous births"', from: 1550, to: 1850 },
      { q: '"witch finder" OR "witchcraft"', from: 1600, to: 1800 },
      { q: '"great moon hoax" OR "moon hoax"', from: 1830, to: 1910 },
      { q: '"cardiff giant"', from: 1860, to: 1900 },
      { q: '"feejee mermaid" OR "fiji mermaid"', from: 1840, to: 1900 },
      { q: '"pope joan"', from: 1600, to: 1930 },
      { q: '"lost tribes" OR "ten lost tribes"', from: 1700, to: 1930 },
      { q: '"flagellants"', from: 1600, to: 1930 },
      { q: '"pied piper" OR "hamelin"', from: 1600, to: 1930 },
    ],
    ws: ["children's crusade", 'prester john', 'witchcraft trial'],
  },
  numbers: {
    ia: [
      { q: '"perpetual motion" OR "perpetuum mobile"', from: 1700, to: 1930 },
      { q: '"squaring the circle"', from: 1650, to: 1930 },
      { q: '"trisecting the angle" OR "duplicating the cube"', from: 1700, to: 1930 },
      { q: '"philosopher\'s stone" OR "transmutation of metals"', from: 1600, to: 1930 },
      { q: '"fourth dimension" OR "flatland"', from: 1850, to: 1930 },
      { q: '"fifteen puzzle" OR "fifteen-puzzle"', from: 1870, to: 1920 },
      { q: '"chess automaton" OR "automaton chess"', from: 1780, to: 1930 },
      { q: '"numerology" OR "cabala"', from: 1700, to: 1930 },
    ],
    ws: ['squaring the circle', 'perpetual motion', "philosopher's stone"],
  },
  language: {
    ia: [
      { q: '"curiosities of literature"', from: 1750, to: 1930 },
      { q: '"universal language" OR "philosophical language"', from: 1650, to: 1930 },
      { q: '"volapuk" OR "volapük" OR "esperanto"', from: 1880, to: 1930 },
      { q: '"acrostic" OR "palindrome" OR "anagram"', from: 1650, to: 1930 },
      { q: '"slang dictionary" OR "cant dictionary"', from: 1700, to: 1930 },
      { q: '"provincial glossary" OR "dialect glossary"', from: 1750, to: 1930 },
      { q: '"cryptography" OR "ciphers"', from: 1650, to: 1930 },
      { q: '"hieroglyphics" OR "hieroglyphic"', from: 1650, to: 1930 },
    ],
    ws: ['curiosities of literature', 'universal language', 'anagram'],
  },
  science: {
    ia: [
      { q: '"spontaneous combustion"', from: 1700, to: 1930 },
      { q: '"sea serpent" OR "great sea serpent"', from: 1700, to: 1930 },
      { q: '"ball lightning"', from: 1750, to: 1930 },
      { q: '"phlogiston"', from: 1700, to: 1830 },
      { q: '"luminiferous ether" OR "luminiferous aether"', from: 1800, to: 1930 },
      { q: '"animal magnetism" OR "mesmerism"', from: 1780, to: 1930 },
      { q: '"phrenology"', from: 1810, to: 1930 },
      { q: '"spirit rapping" OR "table turning" OR "table-turning"', from: 1840, to: 1930 },
      { q: '"rain of frogs" OR "showers of fish" OR "showers of blood" OR "rain of fish"', from: 1700, to: 1930 },
      { q: '"ignis fatuus" OR "will o the wisp" OR "will-o\'-the-wisp"', from: 1650, to: 1930 },
      { q: '"kraken"', from: 1700, to: 1930 },
      { q: '"dowsing" OR "divining rod"', from: 1700, to: 1930 },
      { q: '"canals of mars" OR "plurality of worlds"', from: 1750, to: 1930 },
    ],
    ws: ['sea serpent', 'spontaneous combustion', 'phlogiston'],
  },
  technology: {
    ia: [
      { q: '"airship" OR "aerial ship"', from: 1850, to: 1930 },
      { q: '"automaton" OR "androides"', from: 1750, to: 1930 },
      { q: '"radium"', from: 1900, to: 1925 },
      { q: '"patent medicine" OR "quack medicine"', from: 1850, to: 1930 },
      { q: '"flying machine"', from: 1850, to: 1930 },
      { q: '"submarine boat" OR "diving bell"', from: 1750, to: 1930 },
      { q: '"electro-biology" OR "electrobiology"', from: 1840, to: 1930 },
    ],
    ws: ['automaton', 'airship', 'radium'],
  },
  culture: {
    ia: [
      { q: '"penny dreadful" OR "penny dreadfuls"', from: 1850, to: 1930, field: 'any' },
      { q: '"chapbook" OR "chapbooks"', from: 1700, to: 1930 },
      { q: '"dime novel" OR "dime novels"', from: 1860, to: 1930 },
      { q: '"broadside ballads" OR "broadside ballad"', from: 1650, to: 1900 },
      { q: '"planchette" OR "ouija"', from: 1880, to: 1930 },
      { q: '"crystal gazing" OR "scrying"', from: 1750, to: 1930 },
      { q: '"shilling shocker" OR "sensational novel"', from: 1850, to: 1930 },
      { q: '"tarot"', from: 1750, to: 1930 },
    ],
    ws: ['penny dreadful', 'chapbook', 'crystal gazing'],
  },
};

const probeCache = new Map();
async function cachedProbe(key, fn) {
  const hit = probeCache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60 * 1000) return hit.items;
  const items = await fn();
  probeCache.set(key, { at: Date.now(), items });
  return items;
}

const iaQuery = (probe) => {
  const scope = probe.field === 'any' ? `(${probe.q})` : `title:(${probe.q})`;
  return `${scope} AND mediatype:texts AND year:[${probe.from} TO ${probe.to}]`;
};

async function runIaProbe(probe, cat) {
  const params =
    `q=${encodeURIComponent(iaQuery(probe))}` +
    '&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator&fl%5B%5D=year&fl%5B%5D=downloads' +
    '&fl%5B%5D=licenseurl&fl%5B%5D=description&rows=24&output=json';
  const data = await get(`https://archive.org/advancedsearch.php?${params}`, 14000);
  const docs = data?.response?.docs || [];
  const items = [];
  docs.forEach((d, i) => {
    const id = String(d.identifier || '');
    const year = Number(d.year) || yearOf(d.year);
    if (!id || !year) return;
    const downloads = Number(d.downloads) || 0;
    const title = clean(d.title) || id;
    const description = clean(d.description).slice(0, 300);
    const lic = String(d.licenseurl || '');
    const rights = /creativecommons\.org/.test(lic)
      ? OA('Creative Commons')
      : year <= 1929
        ? PD('Public domain (pre-1929, likely)')
        : { class: 'unknown', label: 'Check rights' };
    items.push({
      id: `ia:${id}`,
      source: 'archive',
      kind: 'text',
      rank: i,
      title,
      creators: list(d.creator).slice(0, 3).map(clean).filter(Boolean),
      year,
      description,
      rights,
      rarity: rarity(downloads, 5000),
      bizarre: bizarreScore(`${title} ${description}`, 60),
      category: cat,
      categoryLabel: CAT_LABEL[cat] || '',
      url: `https://archive.org/details/${encodeURIComponent(id)}`,
      meta: `${downloads.toLocaleString()} download${downloads === 1 ? '' : 's'}`,
      downloads,
    });
  });
  const obscure = items.filter((it) => it.downloads <= 1500);
  const pool = obscure.length >= 3 ? obscure : items;
  pool.sort((a, b) => b.bizarre + b.rarity - (a.bizarre + a.rarity));
  return pool.slice(0, 4).map(({ downloads, ...it }) => it);
}

async function runWsProbe(q, cat) {
  const params =
    `action=query&list=search&srsearch=${encodeURIComponent(q)}` +
    '&srlimit=8&srnamespace=0&srprop=snippet%7Cwordcount&format=json';
  const data = await wikiGet(`https://en.wikisource.org/w/api.php?${params}`, 10000);
  return (data?.query?.search || [])
    .filter((s) => s.wordcount && s.wordcount >= 120 && s.wordcount <= 15000)
    .slice(0, 4)
    .map((s, i) => {
      const title = clean(s.title);
      const description = clean(s.snippet).slice(0, 300);
      return {
        id: `ws:${s.pageid}`,
        source: 'wikisource',
        kind: 'story',
        rank: i,
        title,
        creators: [],
        year: null,
        description,
        rights: PD(),
        rarity: s.wordcount < 2000 ? 82 : s.wordcount < 8000 ? 60 : 45,
        bizarre: bizarreScore(`${title} ${description}`, 56),
        category: cat,
        categoryLabel: CAT_LABEL[cat] || '',
        url: `https://en.wikisource.org/wiki/${encodeURIComponent(String(s.title).replace(/ /g, '_'))}`,
        meta: `${s.wordcount.toLocaleString()} words`,
      };
    });
}

const CABINET_SAMPLE = 40; // candidates sampled per pull…
const CABINET_FACTS = 14; // …of which the least-known become cards

async function handleCabinet(res, url) {
  const rawCat = String(url.searchParams.get('cat') || 'all');
  const cat = CAT_LABEL[rawCat] ? rawCat : 'all';
  const seed = Number(url.searchParams.get('seed')) || Math.floor(Math.random() * 2147483647);

  let closed = false;
  res.on('close', () => { closed = true; });
  res.writeHead(200, {
    'content-type': 'application/x-ndjson; charset=utf-8',
    'cache-control': 'no-store',
  });
  const send = (obj) => { if (!closed) res.write(JSON.stringify(obj) + '\n'); };
  send({ type: 'start', cat, label: CAT_LABEL[cat], seed, sources: ['wikipedia', 'archive', 'wikisource'] });

  // 1) Strange-but-true facts from the unusual-articles index, least-known first.
  try {
    const pool = await withTimeout(getWeirdPool(), 45000);
    const entries = pool.filter((e) => cat === 'all' || e.cat === cat);
    const slice = seededShuffle(entries, seed).slice(0, CABINET_SAMPLE);
    const facts = await withTimeout(factsFromSlice(slice), 45000);
    facts.sort((a, b) => a.langs - b.langs || b.bizarre - a.bizarre);
    const picked = facts.slice(0, CABINET_FACTS).map(({ langs, ...rest }) => rest);
    send({ type: 'facts', source: 'wikipedia', items: picked });
  } catch (e) {
    send({ type: 'facts', source: 'wikipedia', items: [], error: String(e?.message || e).slice(0, 140) });
  }

  // 2) Raw archive oddities from seeded probes.
  const cats = cat === 'all' ? Object.keys(CABINET_PROBES) : [cat];
  const iaProbes = seededShuffle(
    cats.flatMap((c) => (CABINET_PROBES[c]?.ia || []).map((p) => [c, p])),
    seed + 11,
  ).slice(0, cat === 'all' ? 3 : 2);
  const wsProbes = seededShuffle(
    cats.flatMap((c) => (CABINET_PROBES[c]?.ws || []).map((q) => [c, q])),
    seed + 29,
  ).slice(0, cat === 'all' ? 2 : 1);

  await Promise.all([
    (async () => {
      const out = [];
      await Promise.all(
        iaProbes.map(async ([c, p]) => {
          try {
            out.push(...(await withTimeout(cachedProbe(`ia|${iaQuery(p)}|${c}`, () => runIaProbe(p, c)), 22000)));
          } catch { /* one dead probe must not sink the pull */ }
        }),
      );
      out.sort((a, b) => b.bizarre + b.rarity - (a.bizarre + a.rarity));
      out.forEach((it, i) => { it.rank = i; });
      send({ type: 'source', source: 'archive', items: out });
    })(),
    (async () => {
      const out = [];
      await Promise.all(
        wsProbes.map(async ([c, q]) => {
          try {
            out.push(...(await withTimeout(cachedProbe(`ws|${q}|${c}`, () => runWsProbe(q, c)), 22000)));
          } catch { /* same */ }
        }),
      );
      out.sort((a, b) => b.bizarre + b.rarity - (a.bizarre + a.rarity));
      out.forEach((it, i) => { it.rank = i; });
      send({ type: 'source', source: 'wikisource', items: out });
    })(),
  ]);

  send({ type: 'done' });
  if (!closed) res.end();
}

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
    if (url.pathname === '/api/cabinet') {
      handleCabinet(res, url).catch((e) => {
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
    console.log('  Cabinet: /api/cabinet?cat=all|places|history|numbers|language|science|technology|culture\n');
    console.log('  Optional keys: GOOGLE_BOOKS_KEY, OPENALEX_API_KEY\n');
  });
