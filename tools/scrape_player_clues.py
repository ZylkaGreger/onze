#!/usr/bin/env python3
"""PROTOTYPE: build "guess the mystery player" clue dossiers from Wikipedia.

Picks the top-N players by FIFA overall from data/squads.json, finds each one's Wikipedia
article (verified by matching the article's infobox clubs to the clubs we already know they
played), and parses the {{Infobox football biography}} career + Honours section into an
ordered clue dossier (hard -> easy), à la the Salah example:
   nationality+position -> an honour -> first senior club -> a club -> full club path.

Output: data/player-clues.json  (+ prints the dossiers so clue quality can be judged).
No difficulty levels (per request) — one ordered clue list per player.

Usage:  python3 tools/scrape_player_clues.py [N]      # default N=20
"""
import json, os, re, ssl, sys, time, unicodedata, urllib.error, urllib.parse, urllib.request
try:
    import certifi
    _CAFILE = certifi.where()
except ModuleNotFoundError:      # certifi is a convenience, not a requirement
    _CAFILE = None

HERE = os.path.dirname(__file__)
SSL_CTX = ssl.create_default_context(cafile=_CAFILE)
UA = "OnzeBot/1.0 (https://onzedaily.com; petmyr67@gmail.com) player-clue prototype"
API = "https://en.wikipedia.org/w/api.php"
N = int(sys.argv[1]) if len(sys.argv) > 1 else 20


def api(params):
    params = dict(params, format="json", formatversion="2")
    url = API + "?" + urllib.parse.urlencode(params)
    for a in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30, context=SSL_CTX) as r:
                return json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            if e.code == 429:
                time.sleep(2 * (a + 1)); continue
            raise
        except (urllib.error.URLError, TimeoutError):
            time.sleep(1.5 * (a + 1))
    return {}


def wikitext(title):
    d = api({"action": "parse", "page": title, "prop": "wikitext", "redirects": "1"})
    return d.get("parse", {}).get("wikitext", "") if "error" not in d else ""


def search(q):
    d = api({"action": "query", "list": "search", "srsearch": q, "srlimit": 6})
    return [h["title"] for h in d.get("query", {}).get("search", [])]


def ckey(name):  # club match key (≈ build-data matchClub): strip accents/affixes/punct
    n = unicodedata.normalize("NFD", name).encode("ascii", "ignore").decode().lower()
    n = re.sub(r"[.'’]", "", n); n = re.sub(r"[^a-z0-9 ]", " ", n)
    drop = set("fc cf afc sc ssc ss as ac us uc rc cd ud sv sd vfl vfb tsg fsv bsc rcd acf cfc bc "
               "spvgg ogc fco hsc aj sco osc ca stade deportivo olympique balompie de del della di du "
               "da dos das club calcio 1 1846 04 05 1899 1909 1913".split())
    return " ".join(t for t in n.split() if t and not t.isdigit() and t not in drop)


_UNDERSCORED = {"youthclubs": "youth_clubs", "youthyears": "youth_years", "managerclubs": "manager_clubs",
                "manageryears": "manager_years", "nationalteam": "national_team", "nationalyears": "national_years",
                "nationalcaps": "national_caps", "nationalgoals": "national_goals", "currentclub": "current_club",
                "clubnumber": "club_number"}


def field(f, name):
    """An infobox field under either spelling. Older articles write 'nationalteam1', newer ones
    'national_team1'; reading only the old spelling silently lost the field on most current articles."""
    if f.get(name):
        return f[name]
    m = re.match(r"([a-z]+?)(\d*)$", name)
    alt = _UNDERSCORED.get(m.group(1)) if m else None
    return f.get(alt + m.group(2), "") if alt else ""


_YOUTH_NT = re.compile(r"\bU-?\d\d\b|under-?\d\d|youth|olympic|\bB\b|amateur", re.I)


def senior_nations(f):
    """Senior national teams in order, youth sides excluded. Without this, Saka 'played for two
    national teams: England U16, then England U17'."""
    out = []
    for n in range(1, 30):
        t = re.sub(r"\s*\(.*?\)\s*", "", clean(field(f, f"nationalteam{n}"))).strip()
        if t and not _YOUTH_NT.search(t) and t not in out:
            out.append(t)
    return out


def clean(s):  # wiki value -> plain text
    s = re.sub(r"<ref[^>]*>.*?</ref>", "", s, flags=re.S)
    s = re.sub(r"<ref[^>]*/>", "", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = re.sub(r"\{\{[^{}]*\}\}", "", s)
    s = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]+)\]\]", r"\1", s)   # [[A|B]] -> B, [[A]] -> A
    s = s.replace("→", "").replace("'''", "").replace("''", "")
    return re.sub(r"\s+", " ", s).strip()


def infobox(w):
    """Parse {{Infobox football biography}} into {field: value}, respecting nested {{}}/[[]]."""
    i = w.lower().find("{{infobox football biography")
    if i < 0:
        return {}
    d, j = 0, i
    while j < len(w):
        if w[j:j + 2] == "{{": d += 1; j += 2
        elif w[j:j + 2] == "}}":
            d -= 1; j += 2
            if d == 0: break
        else: j += 1
    body, parts, buf, d1, d2, k = w[i + 2:j - 2], [], "", 0, 0, 0
    while k < len(body):
        two = body[k:k + 2]
        if two == "{{": d1 += 1; buf += two; k += 2
        elif two == "}}": d1 -= 1; buf += two; k += 2
        elif two == "[[": d2 += 1; buf += two; k += 2
        elif two == "]]": d2 -= 1; buf += two; k += 2
        elif body[k] == "|" and d1 == 0 and d2 == 0: parts.append(buf); buf = ""; k += 1
        else: buf += body[k]; k += 1
    parts.append(buf)
    f = {}
    for p in parts:
        m = re.match(r"\s*([a-z0-9_]+)\s*=\s*(.*)", p, re.S)
        if m and m.group(2).strip():
            f[m.group(1)] = m.group(2).strip()
    return f


def senior_career(f):
    """Ordered [(years, club, loan)] from clubsN/yearsN (skip youth/national)."""
    out = []
    for n in range(1, 40):          # was 12: Acerbi has clubs14, so Lazio and Inter were silently dropped
        c = f.get(f"clubs{n}")
        if not c: continue
        loan = "→" in c or "loan" in c.lower()
        out.append((clean(f.get(f"years{n}", "")), clean(c), loan))
    return out


def birth_year(f):
    m = re.search(r"\b(19[5-9]\d|20[01]\d)\b", f.get("birth_date", ""))
    return int(m.group(1)) if m else None


def honours(w):
    """Flat list of clean honour labels (text before the ':') from the ==Honours== section."""
    m = re.search(r"==\s*Honours\s*==(.*?)(?:\n==[^=]|\Z)", w, re.S)
    if not m:
        return []
    out = []
    for line in re.findall(r"^\s*\*\s*(.+)$", m.group(1), re.M):
        c = clean(line.split(":")[0])
        if c and 3 <= len(c) <= 60 and not c.lower().startswith("note"):
            out.append(c)
    return out


def resolve_article(name, our_clubs):
    """Find the Wikipedia article whose infobox clubs best overlap the clubs we know."""
    base = re.sub(r"^[A-Z]\.\s*", "", name)            # drop "M. " initial
    cand, seen = [], set()
    for q in (f"{name} footballer", f"{base} footballer", base):
        for t in search(q):
            if t not in seen:
                seen.add(t); cand.append(t)
        time.sleep(0.25)
    want = {ckey(c) for c in our_clubs}
    best, best_score, best_w = None, 0, ""
    for t in cand[:6]:
        w = wikitext(t); time.sleep(0.25)
        if "football biography" not in w.lower():
            continue
        clubs = {ckey(c) for _, c, _ in senior_career(infobox(w))}
        score = len(want & clubs)
        if score > best_score:
            best, best_score, best_w = t, score, w
    return (best, best_w) if best_score >= 2 else (None, "")


# position code (FIFA/our data) -> readable role
def position_word(p):
    p = (p or "").upper().strip()
    if p == "GK": return "goalkeeper"
    if p in ("CB", "LCB", "RCB"): return "centre-back"
    if p in ("RB", "LB", "RWB", "LWB"): return "full-back"
    if p in ("CDM", "DM"): return "defensive midfielder"
    if p in ("CM", "LCM", "RCM", "CAM", "LM", "RM", "MF"): return "midfielder"
    if p in ("LW", "RW"): return "winger"
    if p in ("ST", "CF", "RS", "LS", "SS", "LF", "RF", "FW"): return "forward"
    return "player"

def position_from_text(t):  # from the Wikipedia infobox 'position' words (more accurate than our code)
    t = (t or "").lower()
    if "goalkeeper" in t: return "goalkeeper"
    if "winger" in t or "wing" in t: return "winger"
    if "back" in t or "defender" in t: return "defender"
    if "midfield" in t: return "midfielder"
    if "forward" in t or "striker" in t: return "forward"
    return None

DEMONYM = {
    "Argentina": "Argentine", "Brazil": "Brazilian", "Portugal": "Portuguese", "Spain": "Spanish",
    "France": "French", "Germany": "German", "Italy": "Italian", "Netherlands": "Dutch",
    "Belgium": "Belgian", "England": "English", "Wales": "Welsh", "Scotland": "Scottish",
    "Croatia": "Croatian", "Sweden": "Swedish", "Norway": "Norwegian", "Denmark": "Danish",
    "Poland": "Polish", "Uruguay": "Uruguayan", "Colombia": "Colombian", "Egypt": "Egyptian",
    "Senegal": "Senegalese", "Ivory Coast": "Ivorian", "Morocco": "Moroccan", "Nigeria": "Nigerian",
    "Serbia": "Serbian", "Switzerland": "Swiss", "Austria": "Austrian", "Slovenia": "Slovenian",
    "Slovakia": "Slovak", "Czech Republic": "Czech", "Greece": "Greek", "Turkey": "Turkish",
    "Japan": "Japanese", "South Korea": "South Korean", "Mexico": "Mexican", "United States": "American",
    "Cameroon": "Cameroonian", "Ghana": "Ghanaian", "Algeria": "Algerian", "Ukraine": "Ukrainian",
}
# clue-worthy honours, most distinctive first
INDIV_AWARDS = ["Ballon d'Or", "The Best FIFA Men's Player", "FIFA World Player of the Year",
                "European Golden Shoe", "Premier League Golden Boot", "Pichichi", "Capocannoniere",
                "PFA Players' Player of the Year", "UEFA Men's Player of the Year",
                "UEFA Champions League top scorer", "Premier League Player of the Season"]
TEAM_TROPHIES = ["FIFA World Cup", "UEFA Champions League", "UEFA European Championship", "Copa América",
                 "Premier League", "La Liga", "Serie A", "Bundesliga", "Ligue 1", "UEFA Europa League"]

def is_reserve(name):  # B / C / II / III reserve sides
    return bool(re.search(r"\b(?:[BC]|I{2,3}|IV)$", name)) or "reserve" in name.lower() or name.endswith(" Castilla")

def pick_honour(bullets):
    # EXACT label match only — a substring would count "Ballon d'Or nominee" / "...Dream Team" /
    # "Gerd Müller Trophy (Ballon d'Or Striker...)" as winning the Ballon d'Or. It must be the award.
    low = [b.strip().lower() for b in bullets]
    for a in INDIV_AWARDS:
        if a.lower() in low:
            return f"Won {a}." if a.lower().startswith("the ") else f"Won the {a}."
    for t in TEAM_TROPHIES:
        if t.lower() in low:
            return f"Has won the {t}."
    return None

def permanent_clubs(career):
    """Senior, non-loan, non-reserve clubs in order, consecutive repeats collapsed."""
    out = []
    for _, c, loan in career:
        if loan or is_reserve(c) or (out and c == out[-1]): continue
        out.append(c)
    return out


def club_path(career):
    """Every senior spell in order as [(club, on_loan)], loans INCLUDED.

    The path used to skip loans, so it could contradict the other clues: Nicolas Jackson "has won
    the Bundesliga" with no German club in his path (the title came on loan at Bayern), Courtois
    won La Liga at an Atlético that never appeared. A loan that became a permanent move
    (Inter (loan) -> Inter) is one spell, not two."""
    out = []
    for _, c, loan in career:
        name = re.sub(r"\s*\((?:on )?loan\)\s*", " ", c, flags=re.I).strip()
        if not name or is_reserve(name):
            continue
        if out and out[-1][0] == name:
            if out[-1][1] and not loan:
                out[-1] = (name, False)
            continue
        out.append((name, loan))
    return out


def shape_clue(career):
    """'A one-club man.' / 'Well-travelled — N senior clubs.' / None. A one-club man never went
    out on loan, and N counts every club the path will show, so the two clues agree."""
    seniors, path = permanent_clubs(career), club_path(career)
    if len(seniors) == 1 and not any(loan for _, loan in path):
        return "A one-club man."
    if len(seniors) >= 6:
        return f"Well-travelled — {len({c for c, _ in path})} senior clubs."
    return None


def began_clue(career):
    """Where senior football started — the FIRST spell of the path, loan or not (Arteta began on
    loan at Paris Saint-Germain, not at Rangers). None for a one-club man: it would name his club."""
    path = club_path(career)
    if len(path) < 2:
        return None
    club, loan = path[0]
    return f"Began his senior career {'on loan ' if loan else ''}at {club}."


def path_clue(career):
    """The giveaway, always last: 'Club path: A → B (loan) → C.'"""
    seniors, path = permanent_clubs(career), club_path(career)
    if len(path) >= 2:
        return "Club path: " + " → ".join(c + (" (loan)" if loan else "") for c, loan in path) + "."
    if len(seniors) == 1:
        # One-club men (Totti, Saka, Maldini) had no giveaway at all and were filtered out of the
        # pool. Their club IS the giveaway, so it is held back to the end like any club path.
        return f"Club path: {seniors[0]} — his whole career."
    return None


def make_clues(nat, role, by, career, bullets, nat2=None):
    """A pool of attribute clues (game.js shuffles them per day and always pins the club-path LAST,
    so generation order only matters for keeping 'Club path:' as the final giveaway). Each clue is a
    single fact that narrows the field without being a one-player giveaway on its own."""
    clues = []
    seniors = permanent_clubs(career)
    # position + era (broad; NO nationality here — 'Belgian midfielder' would give it away)
    c1 = f"A {role}"
    if by: c1 += f", born in the {by // 10 * 10}s"
    clues.append(c1 + ".")
    # first senior club (specific, often non-obvious)
    began = began_clue(career)
    if began: clues.append(began)
    # Nationality. nationalteam1 is often a state that no longer exists — East Germany,
    # Yugoslavia, the USSR, Czechoslovakia — which had no demonym here, so those players simply
    # got no nationality clue at all. Fall back to the later team, and when a player represented
    # two different countries say so: it is rare, it is true, and it is a good clue on its own.
    demo = DEMONYM.get(nat) or DEMONYM.get(nat2)
    if demo:
        clues.append(f"He's {demo}.")
    if nat and nat2 and nat != nat2:
        clues.append(f"Played for two national teams: {nat}, then {nat2}.")
    # career shape: one-club loyalty or a well-travelled journeyman
    shape = shape_clue(career)
    if shape: clues.append(shape)
    # a mid-career club (a partial path hint, before the full reveal)
    if len(seniors) >= 3:
        mid = seniors[len(seniors) // 2]
        if mid != seniors[0]:
            clues.append(f"Also had a spell at {mid}.")
    # a major honour
    hon = pick_honour(bullets)
    if hon: clues.append(hon)
    # the giveaway: full senior club path, loans included (game.js keeps this last)
    path = path_clue(career)
    if path: clues.append(path)
    return clues


def load_squads(root):
    """data/squads.json in the shape the scrapers use: {season: {club id: [player name, ...]}}.
    The packed format is described at unpackSquads() in game.js."""
    f = json.load(open(os.path.join(root, "data", "squads.json"), encoding="utf-8"))
    names = [p if isinstance(p, str) else p[0] for p in f["players"]]
    squads = {s: {int(c): [names[i] for i in r[1:]] for c, r in f["rosters"][s].items()} for s in f["seasons"]}
    info = json.load(open(os.path.join(root, "tools", "player-info.json"), encoding="utf-8"))
    return squads, [c[0] for c in f["clubs"]], info


def main():
    squads, cln, info = load_squads(os.path.join(HERE, ".."))
    clubs_of = {}
    for clubs in squads.values():
        for cid, players in clubs.items():
            for d in players:
                clubs_of.setdefault(d, set()).add(cln[cid])
    ranked = sorted((d for d in info if (info[d].get("o") or 0) >= 82 and d in clubs_of),
                    key=lambda d: -info[d]["o"])
    out, used = [], 0
    for disp in ranked:
        if used >= N:
            break
        title, w = resolve_article(disp, clubs_of[disp])
        if not title:
            print(f"  ⚠ no confident article for {disp} (o={info[disp]['o']}) — skipped")
            continue
        f = infobox(w); bullets = honours(w)
        ns = senior_nations(f)
        nat = ns[0] if ns else (info[disp].get("nat") or "")
        role = position_from_text(clean(f.get("position", ""))) or position_word(info[disp].get("pos") or "")
        clues = make_clues(nat, role, birth_year(f), senior_career(f), bullets, ns[1] if len(ns) > 1 else None)
        out.append({"answer": title, "ourName": disp, "overall": info[disp]["o"], "clues": clues})
        used += 1
        print(f"\n● {title}  (our: {disp}, ovr {info[disp]['o']})")
        for n, c in enumerate(clues, 1):
            print(f"   {n}. {c}")
        time.sleep(0.3)
    json.dump(out, open(os.path.join(HERE, "..", "data", "player-clues.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    print(f"\nwrote {len(out)} dossiers -> data/player-clues.json")


if __name__ == "__main__":
    main()
