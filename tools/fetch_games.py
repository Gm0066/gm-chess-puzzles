#!/usr/bin/env python3
"""Pull Gk's recent chess.com games and flag blunders as candidate puzzles.

Runs daily from .github/workflows/fetch-games.yml (or by hand).

  python tools/fetch_games.py                 # fetch from chess.com, then analyse
  python tools/fetch_games.py --pgn file.pgn  # analyse a local PGN instead

Reads games/config.json:
  {"username": "...", "months": 2, "time_class": "rapid", "depth": 14,
   "min_drop_cp": 200, "max_games_per_run": 40}

Writes:
  games/pgn/YYYY-MM.pgn   every fetched game for that month (deduplicated)
  games/candidates.json   one entry per blunder: the position before the
                          mistake (Gk to move), the move played, the engine's
                          best line. Claude turns good ones into my_games.json
                          puzzles on request; entries carry status "new"
                          until a puzzle is made or they are skipped.

chess.com's Published-Data API needs no login: games are public.
"""
import argparse
import io
import json
import os
import shutil
import sys
import time
import urllib.request

import chess
import chess.engine
import chess.pgn

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GAMES = os.path.join(ROOT, "games")
CONFIG = os.path.join(GAMES, "config.json")
CANDS = os.path.join(GAMES, "candidates.json")
UA = "gm-chess-puzzles-fetcher/1.0 (+https://github.com/Gm0066/gm-chess-puzzles)"
MATE = 10000


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception as e:  # rate limit / network blip
            if attempt == 5:
                raise
            print(f"retry {url}: {e}", file=sys.stderr)
            time.sleep(2 ** attempt * 5)


def fetch(cfg):
    user = cfg["username"].lower()
    archives = get_json(f"https://api.chess.com/pub/player/{user}/games/archives")["archives"]
    out = []
    for url in archives[-cfg.get("months", 2):]:
        month = "-".join(url.rstrip("/").split("/")[-2:])
        games = get_json(url).get("games", [])
        tc = cfg.get("time_class")
        games = [g for g in games if g.get("pgn") and g.get("rules") == "chess"
                 and (not tc or g.get("time_class") == tc)]
        path = os.path.join(GAMES, "pgn", f"{month}.pgn")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write("\n\n".join(g["pgn"].strip() for g in games) + "\n")
        out.extend(g["pgn"] for g in games)
        print(f"{month}: {len(games)} games")
    return out


def cp(score, pov):
    return score.pov(pov).score(mate_score=MATE)


def game_id(game):
    h = game.headers
    return h.get("Link", "").rstrip("/").split("/")[-1] or f"{h.get('UTCDate')}-{h.get('UTCTime')}"


def read_games(text):
    f = io.StringIO(text)
    while (g := chess.pgn.read_game(f)) is not None:
        yield g


def analyse(game, user, engine, depth, min_drop, known):
    h = game.headers
    if h.get("White", "").lower() == user:
        me = chess.WHITE
    elif h.get("Black", "").lower() == user:
        me = chess.BLACK
    else:
        return []
    link = h.get("Link", "")
    gid = game_id(game)
    if gid in known:
        return []
    result = h.get("Result")
    won = (result == "1-0") == (me == chess.WHITE) if result in ("1-0", "0-1") else None
    found = []
    board = game.board()
    limit = chess.engine.Limit(depth=depth)
    for node in game.mainline():
        move = node.move
        if board.turn == me:
            before = engine.analyse(board, limit)
            best_cp = cp(before["score"], me)
            best_pv = before.get("pv", [])
            if best_pv and best_pv[0] != move:
                after_board = board.copy()
                after_board.push(move)
                after = engine.analyse(after_board, limit)
                played_cp = cp(after["score"], me)
                drop = best_cp - played_cp
                # skip positions already totally won/lost
                if drop >= min_drop and -600 < best_cp and played_cp < 600:
                    tmp = board.copy()
                    line = []
                    for m in best_pv[:6]:
                        line.append(tmp.san(m))
                        tmp.push(m)
                    found.append({
                        "game": gid,
                        "link": link,
                        "date": h.get("UTCDate") or h.get("Date"),
                        "color": "white" if me == chess.WHITE else "black",
                        "opponent": h.get("Black") if me == chess.WHITE else h.get("White"),
                        "result": "win" if won else ("loss" if won is False else "draw"),
                        "move_no": board.fullmove_number,
                        "fen": board.fen(),
                        "played": board.san(move),
                        "best": line[0],
                        "best_uci": [m.uci() for m in best_pv[:6]],
                        "best_line_san": line,
                        "eval_before_cp": best_cp,
                        "eval_after_cp": played_cp,
                        "drop_cp": drop,
                        "status": "new",
                    })
        board.push(move)
    known.add(gid)
    return found


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pgn", help="analyse a local PGN file instead of fetching")
    ap.add_argument("--engine", default=shutil.which("stockfish") or "/usr/games/stockfish")
    args = ap.parse_args()

    cfg = json.load(open(CONFIG))
    if not cfg.get("username"):
        print("games/config.json has no username yet; nothing to do")
        return
    user = cfg["username"].lower()

    if args.pgn:
        games = list(read_games(open(args.pgn).read()))
    else:
        games = [g for p in fetch(cfg) for g in read_games(p)]

    data = json.load(open(CANDS)) if os.path.exists(CANDS) else {"analysed_games": [], "candidates": []}
    known = set(data["analysed_games"])
    engine = chess.engine.SimpleEngine.popen_uci(args.engine)
    try:
        new = []
        # newest first; cap per run so the first run doesn't take hours
        todo = [g for g in reversed(games) if game_id(g) not in known][: cfg.get("max_games_per_run", 40)]
        for g in todo:
            new += analyse(g, user, engine, cfg.get("depth", 14), cfg.get("min_drop_cp", 200), known)
    finally:
        engine.quit()
    data["analysed_games"] = sorted(known)
    data["candidates"] += new
    data["updated"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    with open(CANDS, "w") as f:
        json.dump(data, f, indent=1)
    print(f"{len(new)} new candidate positions; {len(known)} games analysed in total")


if __name__ == "__main__":
    main()
