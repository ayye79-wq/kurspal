# Kurspal blog pipeline

Run everything from the `kurspal-src` folder:

```
npm run seo
```

It checks every draft and post, updates `log.csv`, and names the next keyword. It never pushes, merges or calls a paid service.

**Pushing to `main` publishes.** Render puts `main` online by itself. Keep drafts and unread posts off `main`.

## Writing a post

1. **Start:** `npm run seo -- new` makes a draft for the next keyword in `drafts/`.
2. **Write:** ask Claude to write it, or write it yourself.
3. **Read it:** `npm run seo -- preview` shows the blog with drafts at http://localhost:5071/blog on this PC only.
4. **Approve:** `npm run seo -- approve <slug>` puts the post on its own branch, `blog/<slug>`, dated today.
5. **Publish:** merge that branch into `main` and push. `npm run seo` marks it live once the page answers.

## Rules for every post

- Help people learn. Never write about hiding AI use, beating AI detectors or getting around school rules.
- When a post mentions AI or Kurspal, tell readers to check their instructor's rules.
- Link a real source (a university, government site or journal) next to each claim about what works.
- Say openly that we make Kurspal, and only describe features it has.

The check covers parts of these: banned wording, sources, the school-rules line, links, lengths and leftover notes.
It can't tell whether the advice is sound. That needs a reader.

## Files

| File | What it is |
|---|---|
| `keywords.csv` | Searches to write for, sorted by priority. Priorities are estimates from a few test searches. |
| `log.csv` | Which keywords have posts, and their status. Written by the command. |
| `drafts/` | Drafts. Never published. |
| `../blog/` | Approved posts, shown at `/blog/<slug>` |
| `../scripts/blog.mjs` | Turns posts into pages during the website build |
