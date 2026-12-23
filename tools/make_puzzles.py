#!/usr/bin/env python3
"""Turn Stockfish-flagged mistakes (games/candidates.json) into trainer puzzles.

Runs after tools/fetch_games.py in the scheduled workflow.

A candidate becomes a puzzle only when it plays like a real puzzle: Gk had a
move that wins clearly (or mates), and it was the only good move. The puzzle
line keeps going while Gk's next move is also the only good one, up to three
of Gk's moves (mates up to mate in 3).

Writes games/auto_puzzles.json (read by the app next to my_games.json) and sets
each candidate's status to "puzzle" or "skipped" so it is checked only once.
"""
import argparse
import json
import os
import shutil
import time

import chess
import chess.engine

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CANDS = os.path.join(ROOT, "games", "candidates.json")
OUT = os.path.join(ROOT, "games", "auto_puzzles.json")
MY = os.path.join(ROOT, "my_games.json")
MATE = 10000
VAL = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 100}

MIN_WIN_CP = 150   # best move must leave Gk at least +1.5
MIN_GAP_CP = 150   # and be at least 1.5 better than the second-best move


def top2(engine, board, depth):
    info = engine.analyse(board, chess.engine.Limit(depth=depth), multipv=2)
    me = board.turn
    lines = [(i["pv"], i["score"].pov(me)) for i in info if i.get("pv")]
    return lines


def unique_best(lines, min_win=MIN_WIN_CP, min_gap=MIN_GAP_CP):
    """Return (move, score) if the best move is clearly the only good one."""
    if not lines:
        return None
    pv, s = lines[0]
    best = s.score(mate_score=MATE)
    if best < min_win:
        return None
    if len(lines) == 1:
        return pv, s
    s2 = lines[1][1]
    if s.is_mate() and s.mate() > 0:
        # a mate is unique if the second move doesn't also mate as fast
        if s2.is_mate() and 0 < s2.mate() <= s.mate():
            return None
        return pv, s
    if best - s2.score(mate_score=MATE) < min_gap:
        return None
    return pv, s


def theme(board, move, mate_n):
    if mate_n:
        return f"mateIn{mate_n}"
    me = board.turn
    if board.is_capture(move):
        victim = board.piece_at(move.to_square) or chess.Piece(chess.PAWN, not me)
        mover = board.piece_at(move.from_square)
        if not board.is_attacked_by(not me, move.to_square) or VAL[victim.piece_type] > VAL[mover.piece_type]:
            return "hangingPiece"
    after = board.copy()
    after.push(move)
    piece = after.piece_at(move.to_square)
    targets = [sq for sq in after.attacks(move.to_square)
               if (t := after.piece_at(sq)) and t.color != me
               and (t.piece_type == chess.KING or VAL[t.piece_type] > VAL[piece.piece_type]
                    or not after.is_attacked_by(not me, sq))
               and t.piece_type != chess.PAWN]
    if len(targets) >= 2:
        return "fork"
    if after.is_check():
        return "exposedKing"
    return "advantage"


def build(engine, cand, depth):
    board = chess.Board(cand["fen"])
    lines = top2(engine, board, depth)
    first = unique_best(lines)
    if not first:
        return None
    pv, score = first
    mate_n = score.mate() if score.is_mate() and score.mate() > 0 else 0
    if mate_n > 3:
        mate_n = 0  # treat long mates as "win material" puzzles, cut short below
    tag = theme(board, pv[0], mate_n)
    # quiet moves with no clear motif must win big, or they feel like guesswork
    if tag == "advantage" and not unique_best(lines, 300, 250):
        return None
    line = []
    b = board.copy()
    move = pv[0]
    for n in range(3):
        line.append(move.uci())
        b.push(move)
        if b.is_game_over() or (not mate_n and n == 2):
            break
        if mate_n and n + 1 >= mate_n:
            break
        reply = engine.play(b, chess.engine.Limit(depth=depth)).move
        b.push(reply)
        nxt = unique_best(top2(engine, b, depth))
        if not nxt:
            b.pop()
            break
        line.append(reply.uci())
        move = nxt[0][0]
    if mate_n and not b.is_checkmate():
        tag = theme(board, pv[0], 0)  # line got cut, not a full mate
    if len(line) % 2 == 0:  # must end on Gk's move
        line.pop()
    return {
        "id": "AG-" + cand["game"] + "-" + str(cand["move_no"]) + cand["color"][0],
        "fen": cand["fen"],
        "solution": line,
        "theme": tag,
        "date": (cand.get("date") or "").replace(".", "-"),
        "link": cand.get("link"),
        "played": cand["played"],
        "result": cand.get("result"),
        "added": time.strftime("%Y-%m-%d", time.gmtime()),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--engine", default=shutil.which("stockfish") or "/usr/games/stockfish")
    ap.add_argument("--depth", type=int, default=16)
    ap.add_argument("--max", type=int, default=800, help="candidates to check per run")
    args = ap.parse_args()

    data = json.load(open(CANDS))
    puzzles = json.load(open(OUT)) if os.path.exists(OUT) else []
    have = {p["fen"] for p in puzzles} | {p["fen"] for p in json.load(open(MY))}
    todo = [c for c in data["candidates"] if c.get("status") == "new"]
    todo.sort(key=lambda c: (c.get("date") or ""), reverse=True)  # newest games first
    engine = chess.engine.SimpleEngine.popen_uci(args.engine)
    made = 0
    try:
        for c in todo[: args.max]:
            p = None if c["fen"] in have else build(engine, c, args.depth)
            c["status"] = "puzzle" if p else "skipped"
            if p:
                puzzles.append(p)
                have.add(p["fen"])
                made += 1
    finally:
        engine.quit()
    puzzles.sort(key=lambda p: (p["date"], p["id"]), reverse=True)
    with open(OUT, "w") as f:
        json.dump(puzzles, f, indent=1)
    with open(CANDS, "w") as f:
        json.dump(data, f, indent=1)
    print(f"checked {min(len(todo), args.max)} candidates, made {made} puzzles ({len(puzzles)} total)")


if __name__ == "__main__":
    main()
