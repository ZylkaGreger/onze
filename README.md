# ⚽ Onze

A daily football guessing game: [onzedaily.com](https://onzedaily.com). A new puzzle in each mode every
day at midnight UTC, the same for everyone.

- **Squads**: name one player from each of five club-and-season squads, in six guesses.
- **Mystery player**: guess the player from clues that open one at a time. Sundays belong to the legends.

A shared result is a link to the same puzzle (`?c=p-20261230-3`: mode, day, score to beat). It works for two weeks.

## Run locally

```sh
python3 -m http.server 8765   # then open http://localhost:8765
node --test tools/test.mjs    # the tests
node tools/health-check.mjs   # is the live site playable?
```

No build step and no backend: `index.html` (page), `game.js` (rules), `data/`. Pushing `main` puts it live.
After a change to `game.js` bump `APP_V` in `index.html`; after a change in `data/` bump `DATA_V`.

## Data

- `data/squads.json`: `node tools/build-data.mjs` builds it from the squad CSVs and `tools/wiki-seasons/`. The
  packed format is described at `unpackSquads()` in `game.js`. A new club changes the draw of every day, so pin
  the days around a deploy with `FEATURED_SQUAD`.
- `data/player-clues.json`: the Mystery pool. Append only, never reorder; new players carry an `added` date.

Player and squad facts only; not affiliated with EA or FIFA.

## Statistics

`track()` in `index.html` counts visits, opens, first guesses, wins, losses and shares per mode. The counter is
our own Cloudflare Worker in `worker/` at api.onzedaily.com: a day, an event name and a number, no cookies and no
ids. Deploy it with `npx wrangler deploy` in that folder; read it at [api.onzedaily.com/week](https://api.onzedaily.com/week).
Open `onzedaily.com/?nostats` once to leave your own browser out.
