# DeepShelf

A local cabinet of **the most bizarre stories and facts that are least known about** — strange-but-true encyclopedia oddities and obscure old-archive finds, pulled proactively and sorted so the weirdest, barely-read material comes first.

It still doubles as a research desk for non-mainstream books, stories and articles: every result shows a **rights badge**, a **bizarre score**, and a **deep-cut score**, and the whole list can be exported as a Markdown research packet or CSV.

---

## Run it

**Double-click the DeepShelf icon on your Desktop** — it starts the server and opens the page. If the icon is gone (fresh Windows install, moved folder), double-click `install-shortcut.cmd` in this folder to recreate it.

You can also run `start.cmd` directly, or `npm start` and open <http://127.0.0.1:4317>.

No install step, no dependencies, no accounts. Node 18+ only (you have v24).

---

## How it surfaces the bizarre

**The Cabinet** loads on start and pulls, in one streamed batch:

- **14 unusual facts** from Wikipedia's *Unusual articles* index (2,400+ entries across Places, History, Numbers, Language, Science, Technology, Culture), ranked by **fewest language editions** — the least-known oddities (with their one-line hook and thumbnail) rise to the top.
- **Obscure archive probes** — Internet Archive phrase searches for oddities (cabinets of curiosities, monstrous births, mystery airships, tarantism, the Cardiff Giant…) kept only where downloads are low, plus short odd texts from Wikisource.
- **Pull more ↻** pulls a fresh randomized batch, mixing in new facts and rotating archive probes so the feed keeps surfacing things almost nobody has read.
- **Category tabs** narrow the facts to one corner of the cabinet (Places, History, Numbers, Language, Science, Tech, Culture) while the archive probes follow that theme.

**Dig** is still a full query-driven search across every source, with the old modes plus a new **Facts** mode.

| Source | Best for | Notes |
|---|---|---|
| **Wikipedia** | bizarre facts (Unusual articles + full-text search) | language-edition count drives the least-known score |
| **Internet Archive** | scanned books, pulp magazines, zines, periodicals, pamphlets | "Obscurity sort" flips it to *fewest downloads first* — real deep cuts |
| **Open Library** | books, with edition counts and lending status | edition count drives the deep-cut score |
| **Wikisource** | public-domain short stories, speeches, essays, transcripts | word count shown; short oddities score high |
| **arXiv** | preprints | open access |
| **Crossref** | journal articles, incl. small and regional journals | citation count drives rarity |
| **DOAJ** | open-access journals worldwide | no key needed |
| **OpenAlex** | scholarly works, open access only | optional free key for a bigger quota |
| **Google Books** | out-of-print and scanned books | optional key; anonymous quota is usually exhausted |
| **Project Gutenberg** | public-domain ebooks | *recovering upstream* — falls back to Gutenberg OPDS when down |

Search modes filter the sources: **Everything**, **Books**, **Stories & texts**, **Articles**, **Facts**.

Below the results is a strip of **one-click deep links** into archives that block apps: HathiTrust full-text, Chronicling America (US newspapers 1690–1963), Internet Archive full-text search, WorldCat, DPLA, Europeana, Trove (AU), Google Books.

---

## Reading the results

- **Rights badge** — green *Public domain*, teal *Open access*, blue *Borrowable*, red *In copyright*, grey *Check rights*. Inferred from the source record, not legal advice. Clear rights before you broadcast.
- **Weird score (10–96)** — keyword-family heuristic: does this read like the *bizarre* stuff (hoaxes, cryptids, cursed things, strange experiments)? Not a quality judgment.
- **Deep-cut score (4–95)** — fewer editions / language editions / downloads / citations ⇒ higher. Useful for finding the thing nobody else has covered.
- Default sort **Weirdest & least known** blends both scores equally.

## Working with results

- **+ Shelf** keeps a result in your browser (localStorage) for the episode.
- **Cite** copies a formatted citation to the clipboard.
- **Script** writes a casual, story-like narration script from the item (prose for the mic, with source quotes verbatim).
- **Packet .md** downloads a Markdown brief with hook, category, scores, and a rights-cleared checkbox per item.
- `.csv` downloads a spreadsheet of the current list or shelf.
- The URL hash holds your cabinet category or query, so both are bookmarkable.
- `/` focuses the search box from anywhere.

---

## Optional API keys

Everything works without keys. Two sources improve with one:

```bat
set GOOGLE_BOOKS_KEY=your-key        :: console.cloud.google.com → enable "Books API"
set OPENALEX_API_KEY=your-key        :: POST https://api.openalex.org/api-keys {"email":"you@example.com"}
```

Set them, then start `start.cmd` again.

---

## What this deliberately does **not** do

- **No pirate libraries** — LibGen, Anna's Archive, Z-Library and their mirrors are excluded. Linking a channel's research to them is how a video gets a copyright strike, and it's not necessary: the legitimately obscure material is all in the sources above.
- **No .onion crawling.** The "dark web" proper is overwhelmingly piracy, fraud and contraband. The material you actually want — rare scans, regional journals, forgotten pamphlets — lives on the *deep* web: unindexed databases like the ones above.
- If you have a specific legitimate Tor-only source in mind (a newsroom's SecureDrop-adjacent archive, a university's onion mirror), it can be added as an explicit opt-in source later.

---

## Troubleshooting

- **Some source shows "failed"** — that source is down or rate-limiting. Results from the others still arrive; the app streams each source independently.
- **Cabinet takes a few seconds on first load** — Wikipedia's unusual-articles index is fetched once and cached for 6 hours (page summaries 12 hours); Wikimedia requests are serialized and throttled to stay under the anonymous rate limit.
- **Port already in use** — run `set PORT=4400 && node server.mjs`.
- **Broken TLS / `fetch failed`** — the server pins DNS to IPv4 on start, which fixes the broken-IPv6 route common on Windows home networks.
