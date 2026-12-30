// How many players open, start, finish and share each mode, per UTC day. That is all it knows: it
// stores a day, an event name and a number, never an address, a browser or an id.
//
//   POST /play   body = one event name from EVENTS, sent by track() in index.html
//   GET  /week   the last 28 days as { "2026-12-30": { "visit-new": 3, … } }, read by the Pi's weekly
//                summary. Public on purpose: totals only, so nobody has to look after a token.
const MODES = ['squad', 'player'], STEPS = ['open', 'first-guess', 'won', 'lost', 'share'];
export const EVENTS = new Set(['visit-new', 'visit-back', 'challenge-open', 'next-squad', 'next-player',
  ...MODES.flatMap(m => STEPS.map(s => m + '-' + s))]);
const SITE = 'https://onzedaily.com';
const DAY_CAP = 20000;                       // per event and day: a script gone wild cannot spoil the numbers for good
const KEEP_DAYS = 400;
const dayStr = back => new Date(Date.now() - back * 864e5).toISOString().slice(0, 10);
const reply = (status, body = null, headers = {}) => new Response(body, { status, headers: { 'cache-control': 'no-store', ...headers } });

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url), counter = () => env.COUNTER.get(env.COUNTER.idFromName('all'));
    try {
      if (req.method === 'POST' && pathname === '/play') {
        if (req.headers.get('origin') !== SITE) return reply(403);
        if (+(req.headers.get('content-length') || 0) > 40) return reply(413);
        const name = (await req.text()).slice(0, 41);
        if (!EVENTS.has(name)) return reply(400);
        await counter().fetch('https://counter/' + name, { method: 'POST' });
        return reply(204);
      }
      if (req.method === 'GET' && pathname === '/week') return reply(200, await (await counter().fetch('https://counter/')).text(), { 'content-type': 'application/json' });
      return reply(404);
    } catch (e) { return reply(500); }
  },
};

export class Counter {
  constructor(state) {
    this.sql = state.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS plays (day TEXT, name TEXT, n INTEGER, PRIMARY KEY (day, name))');
  }
  async fetch(req) {
    if (req.method === 'POST') {
      this.sql.exec('INSERT INTO plays VALUES (?, ?, 1) ON CONFLICT (day, name) DO UPDATE SET n = n + 1 WHERE n < ?', dayStr(0), new URL(req.url).pathname.slice(1), DAY_CAP);
      this.sql.exec('DELETE FROM plays WHERE day < ?', dayStr(KEEP_DAYS));
      return new Response(null, { status: 204 });
    }
    const days = {};
    for (const r of this.sql.exec('SELECT day, name, n FROM plays WHERE day >= ? ORDER BY day', dayStr(27))) (days[r.day] ??= {})[r.name] = r.n;
    return new Response(JSON.stringify(days));
  }
}
