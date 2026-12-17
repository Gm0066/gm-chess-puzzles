# Your chess.com games

A GitHub Action (`.github/workflows/fetch-games.yml`) runs every morning at 7 AM Toronto time.
It downloads recent games for the username in `config.json` from chess.com's public API,
saves them in `pgn/`, and checks each of your moves with Stockfish.

Moves that lost at least `min_drop_cp` centipawns (200 = two pawns) are listed in
`candidates.json` with the position before the mistake and the engine's best line.
To turn them into trainer puzzles, ask Claude: "make puzzles from my new games".
Run it now from the repo's Actions tab → "Fetch chess.com games" → Run workflow.

Settings in `config.json`: `time_class` ("rapid" = 10-min games; empty for all),
`months` of history to fetch, Stockfish `depth`, and `max_games_per_run`.
