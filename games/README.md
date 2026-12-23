# Your chess.com games

A GitHub Action (`.github/workflows/fetch-games.yml`) runs every 12 hours (about 7 AM and 7 PM Toronto time).
It downloads recent games for the username in `config.json` from chess.com's public API,
saves them in `pgn/`, and checks each of your moves with Stockfish.

Moves that lost at least `min_drop_cp` centipawns (200 = two pawns) are listed in
`candidates.json` with the position before the mistake and the engine's best line.
`tools/make_puzzles.py` then turns the ones that play like real puzzles (one clearly winning
move, or a mate in 1-3) into `auto_puzzles.json`, which the trainer loads next to `my_games.json`.
Each daily session starts with the newest of these you haven't solved yet.
Run it now from the repo's Actions tab → "Fetch chess.com games" → Run workflow.

Settings in `config.json`: `time_class` ("rapid" = 10-min games; empty for all),
`months` of history to fetch, Stockfish `depth`, and `max_games_per_run`.
