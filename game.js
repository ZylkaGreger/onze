// game.js — shared, DOM-free game logic for Onze.
//
// Imported by index.html (browser, <script type="module">) AND by tools/ (tests, health check and
// the data build, plain Node ESM), so every environment runs the same rules.
//
// Everything here is pure: all data is passed in. DATA is what unpackSquads() returns for
// data/squads.json; CLUES is data/player-clues.json as it is.

// --- name normalisation / match keys ---------------------------------------
export function norm(s){return (s||'').normalize('NFD').replace(/[̀-ͯ]/g,'')
  .toLowerCase().replace(/[.'’]/g,'').replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim();}
const NAME_SUFFIX=new Set(['jr','junior','sr','snr','ii','iii','iv']);
// "(Lazio)" in "Ederson (Lazio)" only tells namesakes apart in the suggestions; it is not the name
const DISAMBIG=/\s*\([^)]*\)\s*$/;
// the words of a name, without a suffix (Neymar Jr == Neymar), but never down to a lone initial (L. Júnior)
function nameWords(s){
  const all=norm((s||'').replace(DISAMBIG,'')).split(' ').filter(Boolean), p=all.slice();
  while(p.length>1&&NAME_SUFFIX.has(p[p.length-1]))p.pop();
  return p.length===1&&p[0].length<2?all:p;
}
// match key: the words sorted, so word order doesn't matter
export function matchKey(s){return nameWords(s).sort().join(' ');}

// --- deterministic daily PRNG + UTC date ------------------------------------
export function hashStr(s){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return h>>>0;}
export function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
// Daily puzzle is keyed to UTC so every player worldwide gets the SAME puzzle each day
// (otherwise friends in different time zones see different boards and shares don't match).
export function todayStr(){const d=new Date();return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0')+'-'+String(d.getUTCDate()).padStart(2,'0');}
export function yesterdayStr(){const d=new Date(Date.now()-864e5);return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0')+'-'+String(d.getUTCDate()).padStart(2,'0');}
// Daily streak (game-wide, UTC), the retention/brag loop. s = {last, cur, best}.
// bumpStreak: call once when the day's puzzle is completed — consecutive day +1, a missed day resets to 1.
// liveStreak: the streak to display (0 once a day has been missed).
export function bumpStreak(s){
  const t = todayStr(); s = s || { last: '', cur: 0, best: 0 };
  if(s.last === t) return s;                                  // already counted today
  s.cur = (s.last === yesterdayStr()) ? (s.cur || 0) + 1 : 1;
  s.best = Math.max(s.best || 0, s.cur); s.last = t;
  return s;
}
export function liveStreak(s){ return (s && (s.last === todayStr() || s.last === yesterdayStr())) ? (s.cur || 0) : 0; }

// --- squads.json: the packed format ------------------------------------------
// The file lists each player once and squads point at them by index; that, plus deriving the match
// keys here instead of shipping them, makes it a third of its former size.
//   { v:2, seasons:[…], clubs:[[name, league]…], players:[name | [name, extraKey…]…],
//     rosters:{ season:{ clubId:[weight, playerIndex…] } } }
const PARTICLES = new Set('de del della di du da dos das van von der den ter le la'.split(' '));
// The keys every player gets from the name alone: full name (word order free), surname, and the
// particle surname ("ter Stegen", "de Gea"). Extra keys in the file are what no rule can derive:
// a fuller name from another source, a rare forename, a nickname.
export function nameKeys(name){
  const p = nameWords(name);
  const set = new Set([p.slice().sort().join(' ')]);
  if(p.length > 1){
    set.add(p[p.length-1]);
    let j = p.length - 1; while(j - 1 >= 0 && PARTICLES.has(p[j-1])) j--;
    if(j < p.length - 1) set.add(p.slice(j).sort().join(' '));
  }
  return [...set].filter(k => k.length >= 2);
}
// d = display name, k = match keys. Keys are worked out on first use: a day needs five squads'
// worth, not all 21,000 players'.
class Player {
  constructor(raw){ this.d = Array.isArray(raw) ? raw[0] : raw; this._x = Array.isArray(raw) ? raw.slice(1) : []; }
  get k(){ return this._k || (this._k = [...new Set([...nameKeys(this.d), ...this._x])]); }
}
export function unpackSquads(f){
  const players = f.players.map(r => new Player(r));
  const rosters = {};
  for(const s of f.seasons){
    rosters[s] = {};
    for(const cid in f.rosters[s]){ const [w, ...ix] = f.rosters[s][cid]; rosters[s][cid] = { w, p: ix.map(i => players[i]) }; }
  }
  return { seasons: f.seasons, clubs: f.clubs.map(([name, league], id) => ({ id, name, league })), players, rosters };
}

// --- the daily five squads ----------------------------------------------------
// A weighted draw without replacement over every club-season. FAME_BIAS raises the club-fame weight
// to a power and so sets how many hard-to-name ("deep cut") clubs land in the daily five. Target ≈
// ONE deep cut per board: 1.0 = ~1.7 a board, 1.3 = ~1, 1.8 = mostly all giants (too soft).
const FAME_BIAS = 1.3;
export function buildPuzzle(DATA, forceDate){
  const date = forceDate || todayStr();
  // The seed keeps the words of the league and difficulty menus that once existed. Changing it
  // would change every day's puzzle.
  const rnd = mulberry32(hashStr(date + '|WORLD|medium'));
  const pool = [];
  for(const season of DATA.seasons){
    const r = DATA.rosters[season];
    for(const cid in r) pool.push({ season, cid: +cid, club: DATA.clubs[cid], players: r[cid].p, w: Math.pow(r[cid].w, FAME_BIAS) });
  }
  // pinned cells first: one club-season, or a whole day (`cells`)
  const chosen = [], usedClub = new Set(); let guard = 0;
  const pin = FEATURED_SQUAD[date];
  for(const [club, season] of (pin ? (pin.cells || [[pin.club, pin.season]]) : [])){
    const hit = pool.find(p => p.club && p.club.name === club && (!season || p.season === season));
    if(hit && !usedClub.has(hit.cid)){ usedClub.add(hit.cid); chosen.push(hit); }
  }
  while(chosen.length < 5 && pool.length && guard++ < 5000){
    let tot = 0; for(const p of pool) tot += usedClub.has(p.cid) ? 0 : p.w;
    if(tot <= 0) break;
    let x = rnd() * tot, pick = null;
    for(const p of pool){ if(usedClub.has(p.cid)) continue; x -= p.w; if(x <= 0){ pick = p; break; } }
    if(!pick) break;
    usedClub.add(pick.cid); chosen.push(pick);
  }
  for(const c of chosen){ c.keys = new Set(); for(const pl of c.players) for(const k of pl.k) c.keys.add(k); }
  return { date, cells: chosen };
}

// --- shared results that open as a challenge ------------------------------------
// ?c=p-20261230-3  →  Mystery player of 30 Dec 2026, solved with 3 clues.
// ?c=s-20261230-x  →  Squads of that day, not solved.
// A link works for two weeks. A future date is refused, or a link would open tomorrow's puzzle.
const CH_MODE = { s: 'squad', p: 'player' }, CH_DAYS = 14;
export function challengeCode(mode, date, score){
  const m = Object.keys(CH_MODE).find(k => CH_MODE[k] === mode);
  return m + '-' + date.replace(/-/g, '') + '-' + (score || 'x');
}
export function readChallenge(code, today = todayStr()){
  const m = /^([sp])-(\d{4})(\d{2})(\d{2})-([1-9]|x)$/.exec(code || '');
  if(!m) return null;
  const date = m[2] + '-' + m[3] + '-' + m[4], t = Date.parse(date + 'T00:00:00Z');
  if(Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== date) return null;
  const age = Math.round((Date.parse(today + 'T00:00:00Z') - t) / 864e5);
  if(age < 0 || age > CH_DAYS) return null;
  return { mode: CH_MODE[m[1]], date, score: m[5] === 'x' ? 0 : +m[5] };
}

// Pin one squad cell to a specific club-season on a given day. Same idea as FEATURED_PLAYER:
// the daily draw is weighted by club fame, so a smaller club (Bochum's weight is 38 against a
// giant's several hundred) would otherwise essentially never come up. The pinned cell takes one
// of the five slots; the other four are drawn normally, so the day still feels dealt rather than
// arranged.
export const FEATURED_SQUAD = {
  '2026-08-28': { club: 'VfL Bochum', season: '2006/07' },   // Bochum day — pairs with Wosz in Mystery
  // A data rebuild changes the draw for EVERY day (club ids are alphabetical, so one new club
  // shifts the rest). The 2026/27 rebuild could go live on either of these days, so both are held
  // to the puzzle they already showed — nobody mid-game sees their board swapped.
  '2026-10-31': { cells: [["Inter", "2025/26"], ["SV Werder Bremen", "2016/17"], ["Atlético Madrid", "2019/20"], ["Real Madrid", "2025/26"], ["Manchester City", "2022/23"]] },
  '2026-11-01': { cells: [["Manchester City", "2020/21"], ["Liverpool", "2020/21"], ["Real Madrid", "2016/17"], ["FC Barcelona", "2013/14"], ["Napoli", "2017/18"]] },
};

// Force a specific Mystery player on a given UTC date, no matter the seeded pick. The name must exist
// in the pool. Optional `opener` is pinned as the FIRST clue that day only, not in the dossier.
export const FEATURED_PLAYER = {
  '2026-07-19': { name: 'Lionel Messi', opener: 'HE IS THE GOAT 🐐' },
  '2026-07-26': { name: 'Scott McTominay' },   // pin the day the no-repeat cycle shipped — no mid-day player flip
  '2026-08-28': { name: 'Dariusz Wosz' },      // Bochum day — pairs with the pinned Bochum 2006/07 squad
};

// Mystery player: one player a day, clues revealed one at a time (no difficulty tiers). CLUES is the
// data/player-clues.json array [{answer, clues:[…]}]. Deterministic daily pick.
// The clue ORDER is shuffled per day (seeded by the date, so everyone gets the same order) to keep
// the reveal from feeling formulaic — except the club path, which stays LAST: it's the giveaway,
// and the difficulty curve collapses if it can appear early.
// forceDate: another day's puzzle (a challenge link, the tests).
// Fixed epoch for the no-repeat rotation (any past UTC date works; never change it once live).
const PLAYER_EPOCH = Date.parse('2026-06-18T00:00:00Z');

// No-repeat rotation instead of an independent daily draw (which repeated players within weeks —
// birthday paradox): shuffle the pool once with a fixed seed and step through it, one player a day.
//
// The pool is allowed to GROW without disturbing that. A plain shuffle depends on pool size, so
// appending one player reshuffled every future day, swapped today's answer mid-day and broke the
// no-repeat promise. Instead each appended entry carries `added: 'YYYY-MM-DD'`, the day its batch
// joins the rotation:
//   - every day before a batch's date replays the rotation that was in force (history untouched);
//   - on that date, the players not yet shown in the cycle in progress and the whole new batch are
//     shuffled together, so newcomers appear at once and nobody repeats within the cycle;
//   - that merged order then IS the rotation, cycle after cycle, so every player's gap stays
//     exactly the pool size — as it was before the pool ever grew.
// Append new entries to the END of player-clues.json and never reorder the file. Give a batch a
// date AFTER its deploy: a date already in the past changes today's answer.
const shuffledIdx = (n, seed) => {
  const idx = Array.from({ length: n }, (_, i) => i), prng = mulberry32(hashStr(seed));
  for(let i = n - 1; i > 0; i--){ const j = Math.floor(prng() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  return idx;
};
const dayIndex = date => Math.round((Date.parse(date + 'T00:00:00Z') - PLAYER_EPOCH) / 864e5);
const mod = (a, n) => ((a % n) + n) % n;
// One fixed rotation over a clock (a count of the days it serves). fold() merges a batch in at
// clock position `at`: the cycle in progress keeps what it has already shown, the rest and the batch
// are shuffled once, and that order is the rotation from then on.
function fold(rot, at, batch, seed){
  if(!batch.length) return rot;
  if(!rot.seq.length) return { seq: shuffledIdx(batch.length, seed).map(i => batch[i]), start: at };
  const start = rot.start + Math.floor((at - rot.start) / rot.seq.length) * rot.seq.length;
  const shown = at - start, rest = rot.seq.slice(shown).concat(batch);
  return { seq: rot.seq.slice(0, shown).concat(shuffledIdx(rest.length, seed).map(i => rest[i])), start };
}
const at = (rot, clock) => rot.seq[mod(clock - rot.start, rot.seq.length)];

// LEGENDS SUNDAY. From this Sunday on, Sundays draw only from players marked `legend` (born 1983 or
// earlier, or retired by 2021) and the other six days only from everyone else, as two separate
// rotations. At the split each keeps the players not yet shown in the cycle in progress first, so
// nobody shown before it comes back until their whole group has been. Must be a Sunday.
export const LEGENDS_FROM = '2026-11-08';
const legendsDay = () => dayIndex(LEGENDS_FROM);
export const isLegendsSunday = date =>
  date >= LEGENDS_FROM && mod(dayIndex(date) - legendsDay(), 7) === 0;

export function rotationPick(CLUES, date){
  const base = CLUES.filter(c => !c.added);
  const batches = [...new Set(CLUES.filter(c => c.added).map(c => c.added))].sort();
  const inBatch = b => CLUES.filter(c => c.added === b);
  const day = dayIndex(date), L = legendsDay();
  const split = CLUES.some(c => c.legend) && day >= L;
  let rot = { seq: shuffledIdx(base.length, 'onze|player|cycle|v1').map(i => base[i]), start: 0 };
  for(const b of batches){
    const cut = dayIndex(b);
    if(cut > day || (split && cut >= L)) break;
    rot = fold(rot, cut, inBatch(b), 'onze|player|cycle|' + b);
  }
  if(!split) return at(rot, day);

  const cycle = rot.start + Math.floor((L - rot.start) / rot.seq.length) * rot.seq.length;
  const shown = rot.seq.slice(0, L - cycle), unshown = rot.seq.slice(L - cycle);
  const group = (keep, seed) => {
    const u = unshown.filter(keep);
    return { seq: shuffledIdx(u.length, seed).map(i => u[i]).concat(shown.filter(keep)), start: 0 };
  };
  let sun = group(c => c.legend, 'onze|player|legends'), week = group(c => !c.legend, 'onze|player|weekdays');
  const sunClock = d => Math.floor((d - L + 6) / 7);          // Sundays in [L, d)
  const weekClock = d => (d - L) - sunClock(d);                // the other days in [L, d)
  for(const b of batches){
    const cut = dayIndex(b);
    if(cut < L) continue;
    if(cut > day) break;
    sun = fold(sun, sunClock(cut), inBatch(b).filter(c => c.legend), 'onze|player|legends|' + b);
    week = fold(week, weekClock(cut), inBatch(b).filter(c => !c.legend), 'onze|player|weekdays|' + b);
  }
  return mod(day - L, 7) === 0 ? at(sun, sunClock(day)) : at(week, weekClock(day));
}

// The second generation of clues (later managed, youth academy, league goals, birthplace, shirt
// number) lives in `clues2` and takes over from this date, so no puzzle changes while in play.
export const CLUES2_FROM = '2026-11-02';

export function buildPlayerPuzzle(CLUES, forceDate){
  const date = forceDate || todayStr();
  if(!CLUES || !CLUES.length) return {date, answer:'', clues:[], sig:''};
  const rnd = mulberry32(hashStr(date + '|player'));
  const want = FEATURED_PLAYER[date];
  const pick = want && CLUES.find(c => (c.answer || c.a || '') === want.name);
  const p = pick || rotationPick(CLUES, date);
  const answer = (p.answer || p.a || '').replace(/\s*\(.*\)$/, '');   // strip wiki disambiguation suffix
  const raw = (date >= CLUES2_FROM && p.clues2) || p.clues || p.c || [];
  const path = raw.filter(c => /^Club path:/i.test(c));
  const rest = raw.filter(c => !/^Club path:/i.test(c));
  for(let i = rest.length - 1; i > 0; i--){                          // seeded Fisher–Yates
    const j = Math.floor(rnd() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  const opener = (pick && want.opener) ? [want.opener] : [];        // featured-day flourish, pinned first
  const label = !pick && isLegendsSunday(date) && p.legend ? 'Legends Sunday' : '';
  return { date, answer, clues: [...opener, ...rest, ...path], sig: 'player|' + answer, label };
}
// acceptable guesses for a mystery answer: full name, surname, particle-surname phrase, surname-only.
// All routed through matchKey (token-sorted) so word order and accents don't matter.
export function answerKeys(name){
  const k = new Set([matchKey(name)]);
  const t = norm(name).split(' ').filter(Boolean);
  if(t.length > 1){ k.add(matchKey(t[t.length-1])); k.add(matchKey(t.slice(-2).join(' '))); k.add(matchKey(t.slice(1).join(' '))); }
  return k;
}
