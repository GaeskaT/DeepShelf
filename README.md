# DeepShelf

A local research desk for **non-mainstream books, stories and articles** — the material that lives in archives, catalogues and open-access silos that ordinary search skips over.

Built for sourcing video essays: every result shows a **rights badge** and a **deep-cut score**, and the whole list can be exported as a Markdown research packet or CSV.

---

## Run it

**Double-click the DeepShelf icon on your Desktop** — it starts the server and opens the page. If the icon is gone (fresh Windows install, moved folder), double-click `install-shortcut.cmd` in this folder to recreate it.

You can also run `start.cmd` directly, or `npm start` and open <http://127.0.0.1:4317>.

No install step, no dependencies, no accounts. Node 18+ only (you have v24).

---

## What it searches

| Source | Best for | Notes |
|---|---|---|
| **Internet Archive** | scanned books, pulp magazines, zines, periodicals, pamphlets | "Obscurity sort" flips it to *fewest downloads first* — real deep cuts |
| **Open Library** | books, with edition counts and lending status | edition count drives the deep-cut score |
| **Wikisource** | public-domain short stories, speeches, essays, transcripts | word count shown; short oddities score high |
| **arXiv** | preprints | open access |
| **Crossref** | journal articles, incl. small and regional journals | citation count drives rarity |
| **DOAJ** | open-access journals worldwide | no key needed |
| **OpenAlex** | scholarly works, open access only | optional free key for a bigger quota |
| **Google Books** | out-of-print and scanned books | optional key; anonymous quota is usually exhausted |
| **Project Gutenberg** | public-domain ebooks | *currently down for maintenance upstream* — will recover on its own |

Four modes filter the sources: **Everything**, **Books**, **Stories & texts**, **Articles**.

Below the results is a strip of **one-click deep links** into archives that block apps: HathiTrust full-text, Chronicling America (US newspapers 1690–1963), Internet Archive full-text search, WorldCat, DPLA, Europeana, Trove (AU), Google Books.

---

## Reading the results

- **Rights badge** — green *Public domain*, teal *Open access*, blue *Borrowable*, red *In copyright*, grey *Check rights*. Inferred from the source record, not legal advice. Clear rights before you broadcast.
- **Deep-cut score (4–95)** — a heuristic: fewer editions / downloads / citations ⇒ higher. Useful for finding the thing nobody else has covered, not a quality judgment.

## Working with a search

- **+ Shelf** keeps a result in your browser (localStorage) for the episode.
- **Cite** copies a formatted citation to the clipboard.
- **Packet .md** downloads a Markdown brief with a hook line and a rights-cleared checkbox per item.
- `.csv` downloads a spreadsheet of the current list or shelf.
- The URL hash holds your query, so searches are bookmarkable.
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
- **Port already in use** — run `set PORT=4400 && node server.mjs`.
- **Broken TLS / `fetch failed`** — the server pins DNS to IPv4 on start, which fixes the broken-IPv6 route common on Windows home networks.
