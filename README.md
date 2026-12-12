# GM Puzzles

A daily 10-minute chess puzzle trainer: one-minute blunder-check warm-up, seven minutes of puzzles weighted toward the themes that decide my games, then two minutes of review.

Live at https://gm0066.github.io/gm-chess-puzzles/ (on iPhone: Safari, Share, Add to Home Screen).

- Puzzles: 1,000 from the [Lichess puzzle database](https://database.lichess.org/#puzzles) (CC0), filtered with `tools/filter.py`, plus 10 positions from my own games (`my_games.json`).
- Rules: [chess.js](https://github.com/jhlywa/chess.js) 1.4.0 (BSD-2, see `chess.js.LICENSE.txt`).
- Progress is saved in the browser (localStorage). Optional sync across devices: sign in with an emailed code in Settings; progress is merged into one copy stored in Supabase (`sync.js`, `sync-config.js`, table from `tools/supabase-setup.sql`, client [supabase-js](https://github.com/supabase/supabase-js) 2.120.0, MIT, see `vendor-supabase.LICENSE.txt`). Settings also exports a backup file.
