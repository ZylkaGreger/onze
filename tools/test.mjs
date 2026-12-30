// Onze test suite — run with:  node --test tools/test.mjs
// Checks the shipped data and the shipped rules (../game.js, the same module the page imports):
//   • squads.json: packed format, no junk names, no thin squads
//   • every day of the coming year can be played, in both modes
//   • name matching and player identity
//   • the Mystery rotation, challenge links, and that the page and the data files belong together
// No dependencies: Node's built-in test runner + assert.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import stats, { Counter, EVENTS } from '../worker/stats.js';
import { matchKey, nameKeys, todayStr, yesterdayStr, bumpStreak, liveStreak, unpackSquads, buildPuzzle, buildPlayerPuzzle,
         answerKeys, FEATURED_PLAYER, rotationPick, LEGENDS_FROM, isLegendsSunday, CLUES2_FROM,
         challengeCode, readChallenge } from '../game.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const PACKED = JSON.parse(read('data/squads.json')), D = unpackSquads(PACKED);

// every player by display name, with all their clubs and accepted names
const PLAYERS = {};
for (const s of D.seasons) for (const cid in D.rosters[s]) for (const pl of D.rosters[s][cid].p) {
  const e = PLAYERS[pl.d] || (PLAYERS[pl.d] = { clubs: new Set(), keys: new Set() });
  e.clubs.add(+cid); for (const k of pl.k) e.keys.add(k);
}
const nameOf = id => (D.clubs[id] || {}).name;
const idOf = name => { const c = D.clubs.find(c => c.name === name); return c ? c.id : null; };
const clubsOf = name => [...(PLAYERS[name]?.clubs || [])].map(nameOf);
const hasClubs = (name, ...cs) => { const s = new Set(clubsOf(name)); return cs.every(c => s.has(c)); };
const dayAfter = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

test('squads.json: size and packed format', () => {
  assert.equal(PACKED.v, 2);
  assert.ok(D.seasons.length >= 18, 'expected ≥18 seasons');
  assert.ok(D.clubs.length >= 150, 'expected ≥150 clubs');
  for (const s of D.seasons) for (const cid in D.rosters[s]) {
    assert.ok(D.clubs[cid], `${s}: club ${cid} does not exist`);
    assert.ok(D.rosters[s][cid].w > 0, `${s} ${nameOf(cid)}: no weight`);
    assert.ok(D.rosters[s][cid].p.every(Boolean), `${s} ${nameOf(cid)}: points at a missing player`);
  }
  // the page has to stay quick on a phone: 1.2 MB compressed was the old size
  assert.ok(fs.statSync(path.join(ROOT, 'data/squads.json')).size < 1.1e6, 'squads.json grew past 1.1 MB');
});

test('a suggestion with a hint in brackets counts as that player', () => {
  // "Rodri (Real Betis Balompié)" is offered in the suggestions; the bracket used to become part of the match.
  assert.equal(matchKey('Ederson (Lazio)'), 'ederson');
  const bad = Object.keys(PLAYERS).filter(d => !PLAYERS[d].keys.has(matchKey(d)));
  assert.deepEqual(bad, [], 'these names are offered but not accepted');
  assert.deepEqual(nameKeys('Marc-André ter Stegen').sort(), ['andre marc stegen ter', 'stegen', 'stegen ter']);
});

test('every day of the coming year is playable in both modes', () => {
  const clues = JSON.parse(read('data/player-clues.json'));
  for (let i = 0; i < 365; i++) {
    const d = dayAfter(todayStr(), i), p = buildPuzzle(D, d), m = buildPlayerPuzzle(clues, d);
    assert.equal(new Set(p.cells.map(c => c.cid)).size, 5, d + ': not five different clubs');
    assert.ok(p.cells.every(c => c.keys.size > 10), d + ': a squad with hardly any names');
    assert.ok(m.answer && m.clues.length >= 3, d + ': no mystery player');
  }
});

test('the draw itself has not moved (a change here swaps every daily puzzle)', () => {
  // Pinned days. If a data rebuild adds a club this list changes too: then hold the days around the
  // deploy with FEATURED_SQUAD and update it.
  const cells = d => buildPuzzle(D, d).cells.map(c => c.club.name + ' ' + c.season);
  assert.deepEqual(cells('2026-12-31'), ['Juventus 2020/21', 'Borussia Dortmund 2018/19', 'Wigan Athletic F.C. 2007/08', 'Getafe CF 2011/12', 'Chelsea 2026/27']);
  assert.equal(buildPlayerPuzzle(JSON.parse(read('data/player-clues.json')), '2026-12-31').answer, 'Shinji Kagawa');
});

test('challenge links: round trip, two weeks, never the future', () => {
  assert.equal(challengeCode('player', '2026-12-30', 3), 'p-20261230-3');
  assert.deepEqual(readChallenge('p-20261230-3', '2026-12-30'), { mode: 'player', date: '2026-12-30', score: 3 });
  assert.deepEqual(readChallenge(challengeCode('squad', '2026-12-30', 0), '2027-01-02'), { mode: 'squad', date: '2026-12-30', score: 0 });
  assert.ok(readChallenge('s-20261230-5', '2027-01-13'), 'works for two weeks');
  assert.equal(readChallenge('s-20261230-5', '2027-01-14'), null, 'then falls back to today');
  assert.equal(readChallenge('p-20261231-3', '2026-12-30'), null, "tomorrow's puzzle must stay closed");
  for (const bad of ['', null, 'p-20261301-3', 'p-20260231-3', 'x-20261230-3', 'p-20261230-0', 'p-20261230-3<b>', 'p-20261230'])
    assert.equal(readChallenge(bad, '2026-12-30'), null, String(bad));
});

test('the page only asks for files that exist, and NFL links land on the game', () => {
  const html = read('index.html');
  for (const [, f] of html.matchAll(/getJson\('([^']+)'\)/g)) assert.ok(fs.existsSync(path.join(ROOT, 'data', f)), 'data/' + f);
  for (const [, f] of html.matchAll(/(?:src|href)="(assets\/[^"]+)"/g)) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
  assert.match(read('nfl/index.html'), /http-equiv="refresh" content="0; url=\/"/);
});

test('club ids are array-index aligned & leagues present', () => {
  D.clubs.forEach((c, i) => assert.equal(c.id, i, `club ${c.name} id≠index`));
  const leagues = new Set(D.clubs.map(c => c.league));
  for (const lg of ['Premier League', 'La Liga', 'Bundesliga', 'Serie A', 'Ligue 1'])
    assert.ok(leagues.has(lg), `league missing: ${lg}`);
});

test('no junk player names', () => {
  const bad = [];
  for (const name in PLAYERS) if (/[[\]{}:/]/.test(name) || name.length < 2) bad.push(name);
  assert.deepEqual(bad, [], `junk names: ${bad.slice(0, 10).join(', ')}`);
});

test('no thin squads (≥ meta.minSquad players each)', () => {
  const min = (D.meta && D.meta.minSquad) || 11;
  const thin = [];
  for (const s of D.seasons) for (const cid in D.rosters[s])
    if (D.rosters[s][cid].p.length < min) thin.push(`${nameOf(+cid)} ${s}=${D.rosters[s][cid].p.length}`);
  assert.deepEqual(thin, [], `thin squads: ${thin.slice(0, 10).join(', ')}`);
});

test('daily seed is UTC-based (same puzzle worldwide)', () => {
  assert.equal(todayStr(), new Date().toISOString().slice(0, 10), 'todayStr() must be the UTC date');
});

test('matching: accents, suffixes, surnames', () => {
  assert.equal(matchKey('Ibrahimović'), matchKey('Ibrahimovic'), 'accent-insensitive');
  assert.equal(matchKey('Neymar Jr'), matchKey('Neymar'), 'suffix Jr stripped');
  assert.equal(matchKey('Nico Williams'), matchKey('Williams Nico'), 'word-order independent');
});

test('matching: particle surnames are typable (ter Stegen, van Dijk…)', () => {
  const typable = (typed, disp) => PLAYERS[disp] && PLAYERS[disp].keys.has(matchKey(typed));
  for (const [typed, disp] of [['ter Stegen', 'Marc-André ter Stegen'], ['van Dijk', 'Virgil van Dijk'],
    ['de Bruyne', 'Kevin De Bruyne'], ['van der Sar', 'Edwin van der Sar']]) {
    if (PLAYERS[disp]) assert.ok(typable(typed, disp), `typing "${typed}" should match ${disp}`);
  }
});

test('identity: Zlatan unified (PSG + Man Utd)', () => {
  assert.ok(PLAYERS['Zlatan Ibrahimović'], 'Zlatan missing');
  assert.ok(hasClubs('Zlatan Ibrahimović', 'Paris Saint-Germain', 'Manchester United'),
    `Zlatan clubs: ${clubsOf('Zlatan Ibrahimović')}`);
});

test('identity: De Gea unified, matchable as "de Gea"', () => {
  assert.ok(hasClubs('David de Gea', 'Atlético Madrid', 'Manchester United'),
    `de Gea clubs: ${clubsOf('David de Gea')}`);
  assert.ok(!PLAYERS['De Gea'], '"De Gea" should have merged into "David de Gea"');
  assert.ok(PLAYERS['David de Gea'].keys.has(matchKey('de Gea')), 'typing "de Gea" should match');
});

test('identity: Abde matchable by forename, namesakes separate', () => {
  assert.ok(PLAYERS['Abde Ezzalzouli'], 'Abde Ezzalzouli missing');
  assert.ok(PLAYERS['Abde Ezzalzouli'].keys.has(matchKey('Abde')), 'typing "Abde" should match');
  assert.ok(hasClubs('Abde Ezzalzouli', 'Real Betis Balompié'), 'Abde should have Betis');
  // distinct namesakes must NOT be folded in
  assert.ok(PLAYERS['Abde Raihani'] && PLAYERS['Abde Rebbach'], 'Abde namesakes should stay separate');
});

test('identity: Vinícius Júnior is one player, typable as "Vini Jr" in every Real Madrid squad', () => {
  // He was split over "Vinícius Júnior", "Vinícius Jr." and the 2025/26-only "Vini Jr.". Suggestions
  // offered "Vini Jr." and the guess was then rejected for every other season (users, 2026-12-01).
  for (const alt of ['Vinícius Jr.', 'Vini Jr.']) assert.ok(!PLAYERS[alt], `"${alt}" should have merged into "Vinícius Júnior"`);
  const rm = idOf('Real Madrid');
  const seasons = D.seasons.filter(s => D.rosters[s][rm]?.p.some(p => p.d === 'Vinícius Júnior'));
  assert.ok(seasons.length >= 8, `Vinícius in only ${seasons.length} Real Madrid squads`);
  for (const s of seasons) {
    const entries = D.rosters[s][rm].p.filter(p => /^Vin[ií]cius J|^Vini J/.test(p.d));
    assert.equal(entries.length, 1, `${s}: Vinícius listed ${entries.length} times`);
    for (const typed of ['Vini Jr', 'Vini Jr.', 'Vini', 'Vinicius Jr', 'Vinícius Júnior'])
      assert.ok(entries[0].k.includes(matchKey(typed)), `${s}: "${typed}" not accepted`);
  }
});

test('identity: Neymar is one player (no separate "Neymar Jr" at PSG)', () => {
  assert.ok(!PLAYERS['Neymar Jr'], '"Neymar Jr" should have merged into "Neymar"');
  assert.ok(hasClubs('Neymar', 'FC Barcelona', 'Paris Saint-Germain'), `Neymar clubs: ${clubsOf('Neymar')}`);
  const psg = idOf('Paris Saint-Germain');
  for (const s of D.seasons) {
    const n = (D.rosters[s][psg]?.p || []).filter(p => /^Neymar/.test(p.d)).length;
    assert.ok(n <= 1, `${s} PSG lists Neymar ${n} times`);
  }
  assert.ok(PLAYERS['Neymar'].keys.has(matchKey('Neymar Jr')), 'typing "Neymar Jr" should match');
});

test('identity: suffix twins are one player (Hamed Traorè, Cristian Cásseres, Simão Mate)', () => {
  for (const [one, twin] of [['Hamed Traorè', 'Hamed Junior Traorè'], ['Cristian Cásseres', 'Cristian Cásseres Jr.'], ['Simão Mate', 'Simão Mate Junior']]) {
    assert.ok(PLAYERS[one], one + ' missing');
    assert.ok(!PLAYERS[twin], `"${twin}" should have merged into "${one}"`);
  }
  assert.ok(PLAYERS['Pedro'] && PLAYERS['Pedro Neto'], 'Pedro and Pedro Neto are two people');
});

test('identity: Soldado has Valencia + Real Madrid', () => {
  assert.ok(hasClubs('Roberto Soldado', 'Valencia CF', 'Real Madrid'),
    `Soldado clubs: ${clubsOf('Roberto Soldado')}`);
});

test('identity: no false mononym merges (Ronaldo / Pedro stay distinct)', () => {
  // Cristiano must not absorb the Brazilian Ronaldo's clubs
  assert.ok(!hasClubs('Cristiano Ronaldo', 'AC Milan'), 'Cristiano wrongly has AC Milan');
  assert.ok(PLAYERS['Ronaldo'] && [...PLAYERS['Ronaldo'].clubs].length >= 1, 'Brazilian Ronaldo missing');
  assert.ok(PLAYERS['Pedro'], 'mononym Pedro should stay its own player');
});

test('identity: same-name players split by sofifa id (no phantom links)', () => {
  // "Gabriel" is ~6 different real players — none played AC Milan + Arsenal + Napoli
  assert.ok(!hasClubs('Gabriel', 'AC Milan', 'Arsenal', 'Napoli'), 'phantom "Gabriel" spans Milan+Arsenal+Napoli');
  // the two Luis Suárez are distinct: the Uruguayan never played Marseille
  assert.ok(!hasClubs('Luis Suárez', 'Olympique de Marseille'), 'Uruguayan Suárez wrongly at Marseille');
  assert.ok(hasClubs('Luis Suárez', 'FC Barcelona', 'Atlético Madrid'), 'Uruguayan Suárez should have Barça + Atlético');
});

test('daily streak: consecutive days build, a gap resets, display goes stale', () => {
  const s = bumpStreak(null);
  assert.equal(s.cur, 1); assert.equal(s.best, 1); assert.equal(s.last, todayStr());
  assert.equal(bumpStreak(s).cur, 1, 'same day must not double-count');
  const grew = bumpStreak({ last: yesterdayStr(), cur: 4, best: 4 });
  assert.equal(grew.cur, 5); assert.equal(grew.best, 5);
  const reset = bumpStreak({ last: '2000-01-01', cur: 9, best: 9 });
  assert.equal(reset.cur, 1); assert.equal(reset.best, 9, 'best is preserved across a broken streak');
  assert.equal(liveStreak({ last: todayStr(), cur: 3 }), 3, 'alive today');
  assert.equal(liveStreak({ last: yesterdayStr(), cur: 3 }), 3, 'still alive the next day');
  assert.equal(liveStreak({ last: '2000-01-01', cur: 3 }), 0, 'stale streak shows 0');
});

test('mystery-player mode: deterministic daily pick + lenient answer matching', () => {
  const CLUES = [
    { answer: 'Mohamed Salah', clues: ['An Egyptian winger.', 'Club path: Basel → Chelsea → Roma → Liverpool.'] },
    { answer: 'Kevin De Bruyne', clues: ['A Belgian midfielder.', 'Genk → Chelsea → Manchester City.'] },
    { answer: 'Rodri (footballer, born 1996)', clues: ['A Spanish midfielder.', 'Villarreal → Atlético → Man City.'] },
  ];
  const p1 = buildPlayerPuzzle(CLUES), p2 = buildPlayerPuzzle(CLUES);
  assert.equal(p1.answer, p2.answer, 'same day must give the same player');
  assert.deepEqual(p1.clues, p2.clues, 'same day must give the same clue ORDER (seeded shuffle)');
  assert.ok(CLUES.some(c => c.answer.replace(/\s*\(.*\)$/, '') === p1.answer), 'answer comes from the pool');
  assert.ok(p1.clues.length >= 1 && p1.sig, 'puzzle has clues + a sig');
  // clue order is mixed daily, but the giveaway club path must stay LAST, and no clue lost
  const src = CLUES.find(c => c.answer.replace(/\s*\(.*\)$/, '') === p1.answer);
  assert.equal(p1.clues.length, src.clues.length, 'shuffle must not drop or duplicate clues');
  assert.deepEqual([...p1.clues].sort(), [...src.clues].sort(), 'shuffle preserves the clue set');
  const pathIdx = p1.clues.findIndex(c => /^Club path:/i.test(c));
  if (pathIdx >= 0) assert.equal(pathIdx, p1.clues.length - 1, 'club path must be the final clue');
  // editorial override: every featured date must resolve to a real dossier in the SHIPPED pool, and force that pick
  const REAL_CLUES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/player-clues.json'), 'utf8'));
  for(const [date, spec] of Object.entries(FEATURED_PLAYER)){
    const name = spec.name;
    assert.ok(REAL_CLUES.some(c => (c.answer||c.a) === name), `featured "${name}" (${date}) must exist in the shipped pool`);
    const forced = buildPlayerPuzzle(REAL_CLUES, date);
    assert.equal(forced.answer, name.replace(/\s*\(.*\)$/, ''), `${date} must force ${name} as the mystery player`);
    const fpath = forced.clues.findIndex(c => /^Club path:/i.test(c));
    if (fpath >= 0) assert.equal(fpath, forced.clues.length - 1, 'forced pick keeps club path last');
    if (spec.opener){                                               // one-off opener is pinned first, only that day
      assert.equal(forced.clues[0], spec.opener, `${date} opener must be the first clue`);
      assert.ok(!buildPlayerPuzzle(REAL_CLUES, '2026-07-18').clues.includes(spec.opener), 'opener must not leak to other days');
    }
    // (no "other days differ" check: with the rotation, every pool player legitimately appears on
    // their own cycle day — the featured mechanism pins a date, it doesn't ban the player elsewhere)
  }
  // no-repeat rotation. Since Legends Sunday the pool runs as two groups, legends on Sundays and
  // everyone else on the other days, so the guarantee is per group: nobody comes back within
  // eight months (39 legends make a 39-week cycle; the weekday cycle is over a year).
  const seen = new Map();
  for(let i = 0; i < 250; i++){
    const d = new Date(Date.UTC(2026, 7, 1) + i * 864e5).toISOString().slice(0, 10);
    if (FEATURED_PLAYER[d]) continue;                          // featured days interrupt the cycle by design
    const a = buildPlayerPuzzle(REAL_CLUES, d).answer;
    assert.ok(!seen.has(a), `player "${a}" repeats on ${d} (already on ${seen.get(a)})`);
    seen.set(a, d);
  }
  assert.equal(buildPlayerPuzzle([]).answer, '', 'empty clue set degrades gracefully');
  // wiki disambiguation suffix stripped, and surname / full / accent-insensitive guesses all match
  const k = answerKeys('Rodri (footballer, born 1996)'.replace(/\s*\(.*\)$/, ''));
  assert.ok(k.has(matchKey('Rodri')), 'surname "Rodri" matches');
  const ks = answerKeys('Mohamed Salah');
  assert.ok(ks.has(matchKey('Salah')) && ks.has(matchKey('mohamed salah')), 'surname and full name match');
  assert.ok(!answerKeys('Kevin De Bruyne').has(matchKey('Messi')), 'a wrong guess does not match');
});

test('growing the Mystery pool never reshuffles the past or repeats a player', () => {
  // A size-dependent shuffle meant appending one player swapped today's answer mid-day and broke
  // the no-repeat promise. A batch joins on its `added` date without touching earlier days, and
  // afterwards every player recurs exactly one pool-length apart — across two growth steps.
  const day = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const base = Array.from({ length: 40 }, (_, i) => ({ answer: 'P' + i }));
  const one = base.concat(Array.from({ length: 7 }, (_, i) => ({ answer: 'N' + i, added: '2026-07-10' })));
  const two = one.concat(Array.from({ length: 5 }, (_, i) => ({ answer: 'M' + i, added: '2026-09-02' })));
  for(let d = '2026-06-18'; d < '2026-07-10'; d = day(d, 1))
    assert.equal(rotationPick(two, d).answer, rotationPick(base, d).answer, `${d} changed by a later batch`);
  for(let d = '2026-07-10'; d < '2026-09-02'; d = day(d, 1))
    assert.equal(rotationPick(two, d).answer, rotationPick(one, d).answer, `${d} changed by the second batch`);
  const last = new Map();
  for(let i = 0; i < 400; i++){
    const d = day('2026-09-02', i), a = rotationPick(two, d).answer;
    if(last.has(a)) assert.equal(i - last.get(a), two.length, `${a} came back after ${i - last.get(a)} days, not ${two.length}`);
    last.set(a, i);
  }
  assert.equal(last.size, two.length, 'every player, original and added, appears');
});

test('Legends Sunday: legends on Sundays only, history untouched, no repeats in either group', () => {
  const day = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  assert.equal(new Date(LEGENDS_FROM + 'T00:00:00Z').getUTCDay(), 0, 'LEGENDS_FROM must be a Sunday');
  const mk = (n, pre, legend) => Array.from({ length: n }, (_, i) => ({ answer: pre + i, legend }));
  const flagged = mk(60, 'L', true).concat(mk(140, 'W', false), mk(9, 'NL', true).map(c => ({ ...c, added: day(LEGENDS_FROM, 30) })),
                                           mk(20, 'NW', false).map(c => ({ ...c, added: day(LEGENDS_FROM, 30) })));
  const plain = flagged.map(({ legend, ...c }) => c);
  // before the split nothing changes
  for(let d = '2026-06-18'; d < LEGENDS_FROM; d = day(d, 1))
    assert.equal(rotationPick(flagged, d).answer, rotationPick(plain, d).answer, `${d} changed`);
  // from the split: Sundays are legends, other days never; nobody repeats within their group's cycle
  const seen = { sun: new Map(), week: new Map() };
  for(let i = 0; i < 700; i++){
    const d = day(LEGENDS_FROM, i), c = rotationPick(flagged, d), sunday = i % 7 === 0;
    assert.equal(isLegendsSunday(d), sunday);
    assert.equal(!!c.legend, sunday, `${d}: ${c.answer} on a ${sunday ? 'Sunday' : 'weekday'}`);
    const g = sunday ? seen.sun : seen.week, size = flagged.filter(x => !!x.legend === sunday).length;
    if(g.has(c.answer)) assert.ok(g.size >= size, `${c.answer} repeated on ${d} before all ${size} of its group were shown`);
    g.set(c.answer, d);
  }
  assert.ok(seen.sun.has('NL0') && seen.week.has('NW0'), 'a batch added after the split reaches both groups');
});

test('second-generation clues take over on their date and keep the puzzle fair', () => {
  const REAL_CLUES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/player-clues.json'), 'utf8'));
  const pool = REAL_CLUES.filter(c => c.clues2);
  assert.ok(pool.length === REAL_CLUES.length, `every pool entry needs clues2 (${pool.length}/${REAL_CLUES.length})`);
  for(const c of pool){
    assert.ok(c.clues2.length >= 3 && c.clues2.length <= 7, `${c.answer}: ${c.clues2.length} clues`);
    assert.ok(/^Club path:/.test(c.clues2[c.clues2.length - 1]), `${c.answer}: club path must stay the giveaway`);
    assert.equal(new Set(c.clues2).size, c.clues2.length, `${c.answer}: duplicate clue`);
    // the path shows loans, marked once, and never lists the same club twice in a row
    const stops = c.clues2[c.clues2.length - 1].replace(/^Club path:\s*/, '').replace(/\.$/, '').split(' → ');
    stops.forEach((st, i) => {
      assert.ok(!/\(loan\).*\(loan\)/.test(st), `${c.answer}: "${st}" marked as a loan twice`);
      if(i) assert.notEqual(st.replace(' (loan)', ''), stops[i - 1].replace(' (loan)', ''), `${c.answer}: ${st} twice in a row`);
    });
    if(c.clues2.includes('A one-club man.'))
      assert.ok(/— his whole career\.$/.test(c.clues2[c.clues2.length - 1]), `${c.answer}: a one-club man with a multi-club path`);
    assert.ok(!c.clues2.some(x => /\bundefined\b|\bnull\b|\[\[|\{\{/.test(x)), `${c.answer}: unclean clue ${c.clues2}`);
  }
  // Loans belong in the path. It used to skip them, so Nicolas Jackson "won the Bundesliga" with
  // no German club in his path (the title came on loan at Bayern Munich).
  assert.ok(pool.filter(c => /\(loan\)/.test(c.clues2[c.clues2.length - 1])).length > 100, 'club paths must include loan spells');
  const jackson = pool.find(c => c.answer.startsWith('Nicolas Jackson'));
  if(jackson) assert.match(jackson.clues2[jackson.clues2.length - 1], /Bayern Munich \(loan\)/);
  const before = new Date(Date.parse(CLUES2_FROM) - 864e5).toISOString().slice(0, 10);
  const p0 = buildPlayerPuzzle(REAL_CLUES, before), src0 = REAL_CLUES.find(c => c.answer.replace(/\s*\(.*\)$/, '') === p0.answer);
  assert.deepEqual([...p0.clues].sort(), [...src0.clues].sort(), 'before the switch the old clues are used');
  const p1 = buildPlayerPuzzle(REAL_CLUES, CLUES2_FROM), src1 = REAL_CLUES.find(c => c.answer.replace(/\s*\(.*\)$/, '') === p1.answer);
  assert.deepEqual([...p1.clues].sort(), [...src1.clues2].sort(), 'from the switch clues2 is used');
});

test('the play counter: counts known events from our page, refuses everything else', async () => {
  // the real worker code on a real SQLite; only Cloudflare's wrapper around it is replaced
  const db = new DatabaseSync(':memory:');
  const sql = { exec: (q, ...a) => { const st = db.prepare(q); return /^SELECT/.test(q) ? st.all(...a) : st.run(...a); } };
  const one = new Counter({ storage: { sql } });
  const env = { COUNTER: { idFromName: n => n, get: () => ({ fetch: (u, o) => one.fetch(new Request(u, o)) }) } };
  const post = (body, origin = 'https://onzedaily.com', p = '/play') =>
    stats.fetch(new Request('https://api.onzedaily.com' + p, { method: 'POST', body, headers: { origin } }), env).then(r => r.status);
  assert.deepEqual([await post('squad-open'), await post('squad-open'), await post('player-won')], [204, 204, 204]);
  assert.equal(await post('squad-open', 'https://example.com'), 403);
  assert.equal(await post('made-up'), 400);
  assert.equal(await post('x'.repeat(5000)), 400);
  assert.equal(await post('squad-open', undefined, '/other'), 404);
  const week = await (await stats.fetch(new Request('https://api.onzedaily.com/week'), env)).json();
  assert.deepEqual(week, { [todayStr()]: { 'squad-open': 2, 'player-won': 1 } });
});

test('every event the page can send is one the counter knows', () => {
  const html = read('index.html'), sent = new Set();
  for (const [, n] of html.matchAll(/track\('([a-z-]+)'\)/g)) sent.add(n);
  for (const m of ['squad', 'player']) { for (const [, s] of html.matchAll(/STATE\.mode \+ '-([a-z-]+)'/g)) sent.add(m + '-' + s); }
  for (const n of ['squad-open', 'player-open', 'squad-won', 'squad-lost', 'player-won', 'player-lost', 'next-squad', 'next-player', 'visit-new', 'visit-back']) sent.add(n);
  assert.deepEqual([...sent].filter(n => !EVENTS.has(n)), []);
  assert.ok(sent.has('squad-share') && sent.has('squad-first-guess') && sent.has('challenge-open'));
});
