# Tens (Contract Whist) — Mobile Scorekeeper

<p align="center">
  <img src="assets/favicon.png" width="72" alt="Tens icon" />
</p>

A mobile-first **Google Apps Script Web App** backed directly by your normalized Tens Google Sheet (`Summary`, `Games`, `Scores`, and auto-created `Timings`).

No external hosting, servers, or Google Cloud OAuth setup required — it runs inside your Google Sheet and works cleanly on your phone.

## Screenshots

| Home | 1. Bid | 2. Play |
| :---: | :---: | :---: |
| <img src="assets/screenshots/home.png" width="240" alt="Home screen" /> | <img src="assets/screenshots/bid.png" width="240" alt="Bidding screen" /> | <img src="assets/screenshots/play.png" width="240" alt="Live trick tracking screen" /> |

| 3. Review | Live Spectator View | Scorecard & Chart |
| :---: | :---: | :---: |
| <img src="assets/screenshots/review.png" width="240" alt="Round review screen" /> | <img src="assets/screenshots/live.png" width="240" alt="Read-only live spectator view" /> | <img src="assets/screenshots/scorecard.png" width="240" alt="Scorecard matrix and cumulative chart" /> |

## Features

- **Normalized append-only Google Sheet backend (`Summary`, `Games`, `Scores`, `Timings`)**:
  - `Games` stores game metadata (`game_id | date | scoring_system | format | player_count | rounds | notes | created_by | live_tricks`).
  - `Scores` stores one row per player per round (`game_id | round_index | cards | player | bid | won | lead | score`), using an open-ended `ARRAYFORMULA` in `Scores!H1` that automatically computes Quadratic and Linear scores.
  - `Timings` (auto-created on first game) logs per-round milestones (`game_started | bids_saved | round_saved | game_finished`) so elapsed time, average round time, and per-round durations appear in the Live view, Scorecard, and Game Complete screen.
  - `Summary` is 100% formula-driven and updates automatically as games are created, completed, or deleted.
  - Automatically extends `Summary` when brand-new guest players (including Unicode/CJK names like `明`) join a game.
  - Only ever writes to **Bid** (`E`) and **Won** (`F`) cells during play — never overwrites the `Scores!H` score formula.
- **2 to 52 Players & Dynamic Round Scaling**:
  - Automatically caps max cards per round to `min(10, floor(52 / playerCount))`:
    - 2–5P → up to 10 cards (19 rounds)
    - 6P → 8 cards (15 rounds)
    - 7P → 7 cards (13 rounds)
    - 8P → 6 cards (11 rounds)
    - 9–10P → 5 cards (9 rounds)
    - 11–13P → 4 cards (7 rounds)
    - 14–17P → 3 cards (5 rounds)
    - 18–26P → 2 cards (3 rounds)
    - 27–52P → 1 card (1 round, format `1`)
  - Choose direction (`M-1-M` or `1-M-1`), max cards stepper, and scoring system (`Quadratic` or `Linear`) right in New Game Setup.
- **Fast, thumb-friendly phone UX**:
  - Zero keyboard popups for score entry — uniform **40×40px** buttons across all three phases.
  - Guided **1. Bid → 2. Play → 3. Review** flow starting at `LEADS` and ending at `DEALER`, with soft-green pre-selections, live **Over/Under** HUD, and trick-by-trick `+1`/`-1`/Undo tracking with a blue-to-green progress bar and last-trick highlight.
  - **Live Read-Only Spectator View**: in-progress games created by another account open in a merged read-only Live view with mid-round trick counts (`Games!I`), previous-round results before the next bids are entered, blue leader highlights, and **12s background auto-refresh** (plus manual `Live ↻`).
  - Inline equal-bid warning (dealer-only, exempt on 1-card rounds) with a soft override, plus **To win** call-range guidance across the final 5 rounds.
  - Career Leaderboard with **Bid Accuracy %** sorting alongside Wins, Win %, Avg Score, Best, and Games.
  - Inline SVG cumulative score chart, **sorted Player Stats**, completed-only Round-by-Round Scorecard matrix with running cumulative totals (`→`), per-round durations, a **`?` cell explainer popover**, and game notes.
  - Multi-account ownership locking (`created_by`), **End Game Early** (infers format from completed rounds), and delete unfinished games (with confirmation).
  - Optimistic background round saves + debounced auto-save + `localStorage` draft & session persistence across refreshes.
  - **Import Paper Sheet (via Gemini Web App)**: zero-API-key workflow supporting 2–52 players, variable formats (`10-1-10`, `1-7-1`, etc.), and `Quadratic` / `Linear` scoring.

## Setup (5 Minutes)

1. Open your **Tens Scores** Google Sheet (with tabs `Summary`, `Games`, and `Scores`) in a browser.
2. Click **Extensions → Apps Script**.
3. Replace the contents of `Code.gs` with [apps-script/Code.gs](apps-script/Code.gs).
4. Replace the contents of `Index.html` with [apps-script/Index.html](apps-script/Index.html) (or create **+ → HTML** named `Index`).
5. *(Optional)* In **Project Settings**, check **Show "appsscript.json" manifest file in editor** and set its contents from [apps-script/appsscript.json](apps-script/appsscript.json) (sets timezone to `Europe/London` and V8 runtime).
6. Click **Deploy → New deployment** (or **Manage deployments → Edit → New version** when updating an existing deployment):
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Only myself**
7. Authorize if prompted, then open the **Web app URL** on your phone and add it to your Home Screen.

## Local Preview & Testing

Run the **Local Sheet Preview** (runs the real [apps-script/Code.gs](apps-script/Code.gs) backend against a persistent local `.local-sheet.json` copy of your workbook, with multi-account switching, network simulation, live Sheet Inspector at `/sheet`, CSV downloads, and one-click Reset):

```bash
# Auto-loads gitignored local-sheet.xlsx (or any *.xlsx in the repo root) if present,
# otherwise falls back to the 4-game generic sample seed (persisted to .local-sheet.json)
npm run preview

# Or explicitly pass an exported .xlsx file (add --reset to replace an existing .local-sheet.json)
npm run preview -- path/to/Tens.xlsx --reset

# Open http://127.0.0.1:8765 (and http://127.0.0.1:8765/sheet for the live Sheet Inspector)
```

*(You can still open `apps-script/Index.html` statically with `python3 -m http.server`, which falls back to its built-in `localStorage` mock.)*

Run the automated test suite (all generic fixtures — no personal scores committed):

```bash
npm test
```
