import csv, io, json, random, sys, zstandard
src, dst = sys.argv[1], sys.argv[2]
TOTAL = 1000
OPENING_SHARE = 0.20
MY_OPENINGS = ("London_System", "Caro-Kann", "Slav", "Englund")
THEMES = {"hangingPiece": .15, "capturingDefender": .10, "fork": .20,
  "mateIn1": .07, "mateIn2": .07, "mateIn3": .03, "exposedKing": .03,
  "pin": .07, "discoveredAttack": .05, "discoveredCheck": .03,
  "defensiveMove": .07, "intermezzo": .03, "trappedPiece": .05, "endgame": .05}
openings, buckets = [], {t: [] for t in THEMES}
with open(src, "rb") as fh:
    f = io.TextIOWrapper(zstandard.ZstdDecompressor().stream_reader(fh), encoding="utf-8", newline="")
    for row in csv.reader(f):
        if row[0] == "PuzzleId": continue
        pid, fen, moves, rating, _, popularity, plays, themes, url, opening = row[:10]
        if not (400 <= int(rating) <= 1300) or int(popularity) < 80 or int(plays) < 300: continue
        p = {"id": pid, "fen": fen, "moves": moves.split(), "rating": int(rating),
             "themes": themes.split(), "opening": opening, "url": url}
        if any(n in opening for n in MY_OPENINGS):
            openings.append(p); continue
        for t in THEMES:
            if t in p["themes"]:
                buckets[t].append(p); break
random.seed(7)
random.shuffle(openings)
out = openings[: int(TOTAL * OPENING_SHARE)]
for t, share in THEMES.items():
    random.shuffle(buckets[t])
    out += buckets[t][: int(TOTAL * (1 - OPENING_SHARE) * share)]
random.shuffle(out)
json.dump(out, open(dst, "w"), separators=(",", ":"))
print(len(out), "puzzles written; openings pool", len(openings), {t: len(b) for t, b in buckets.items()})
