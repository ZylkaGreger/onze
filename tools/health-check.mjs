// Onze live health check: is onzedaily.com up, and can today's and tomorrow's puzzles be played?
// Run: node tools/health-check.mjs   (exit 0 = healthy, exit 1 = problem)
// Draws the puzzles with the same code the page runs (../game.js).

import { todayStr, unpackSquads, buildPuzzle, buildPlayerPuzzle } from '../game.js';

const SITE = process.env.ONZE_URL || 'https://onzedaily.com';
const fails = [];
const ok = (cond, msg) => { if (!cond) fails.push(msg); };
const get = async (p) => { const r = await fetch(SITE + p + '?cb=' + Date.now()); if (!r.ok) throw new Error('status ' + r.status); return r; };

const today = todayStr(), tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
try { ok((await (await get('/')).text()).includes('id="guess"'), 'the page loads but is not the game'); }
catch (e) { fails.push('site not reachable: ' + e.message); }
try {
  const D = unpackSquads(await (await get('/data/squads.json')).json());
  for (const d of [today, tomorrow]) { const n = buildPuzzle(D, d).cells.length; ok(n === 5, `Squads ${d}: only ${n}/5 clubs`); }
} catch (e) { fails.push('squads.json: ' + e.message); }
try {
  const C = await (await get('/data/player-clues.json')).json();
  for (const d of [today, tomorrow]) { const p = buildPlayerPuzzle(C, d); ok(p.answer && p.clues.length >= 3, `Mystery ${d}: no player`); }
} catch (e) { fails.push('player-clues.json: ' + e.message); }

if (fails.length) { console.error(`❌ Onze health check FAILED (${today})\n` + fails.map(f => '   • ' + f).join('\n')); process.exitCode = 1; }
else console.log(`✅ Onze healthy (${today}): site up, Squads and Mystery playable today and tomorrow.`);
