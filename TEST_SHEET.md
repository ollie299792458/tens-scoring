# Tens (Contract Whist) — Comprehensive Test Sheet

This test sheet covers **Frontend & Mobile UX (`FE-*`)**, **Spreadsheet & Apps Script Backend Interactions (`SS-*`)**, and **Live Google Sheets Post-Deploy Checks (`LIVE-*`)**.

## How to Run Automated Tests

```bash
# Run all automated suites (scoring, frontend, spreadsheet)
npm test

# Run an individual suite
node --test tests/scoring.test.mjs
node --test tests/frontend.test.mjs
node --test tests/spreadsheet.test.mjs

# Run local mobile preview backed by the real Code.gs + persistent local sheet copy
npm run preview
# Or seed from an exported .xlsx file:
npm run preview -- path/to/Tens.xlsx
# Open http://127.0.0.1:8765 at 390×844 (live Sheet Inspector at /sheet)
```

| Suite | File | Focus |
| --- | --- | --- |
| Core Scoring & Helpers | [tests/scoring.test.mjs](tests/scoring.test.mjs) | Quadratic/Linear math, generic sample seed consistency, 2–52P scaling, draft/auto-save races |
| Frontend & Live Round UX | [tests/frontend.test.mjs](tests/frontend.test.mjs) | Full DOM/event interactions across Home, Leaderboard, New Game, `1. Bid`/`2. Play`/`3. Review`, `To win`, Import, error/retry |
| Spreadsheet Interactions | [tests/spreadsheet.test.mjs](tests/spreadsheet.test.mjs) | Append-only `Games`/`Scores`, `Scores!H1` `ARRAYFORMULA` safety, `Summary` auto-sync/new-player extension, interleaved rows, guards |
| Local Sheet Preview Harness | [tests/preview.test.mjs](tests/preview.test.mjs) | JSON persistence, `.xlsx` reader, HTTP CRUD + locking, `preview-bridge.js` client shim, restarts & `--xlsx` reset |

---

## Part A — Frontend & Mobile UX Test Cases (`FE-01` – `FE-30`)

### Home & Career Leaderboard

| ID | Area | Precondition / Steps | Expected Result | Coverage |
| --- | --- | --- | --- | --- |
| **FE-01** | Home game list | Boot app with default generic seed | Lists all 4 generic sample games **newest-first** (`2026-03-01` first, `2026-01-10` last). | Automated (`frontend`, `scoring`) |
| **FE-02** | Active game hero | Have an in-progress game | Hero card shows format, scoring system, progress bar, `Round X of Y`, leader, `Continue Round X →`, and `Delete Unfinished Game`. | Automated (`frontend`) |
| **FE-03** | Leaderboard sort pills | Open Leaderboard; tap each sort pill (`Wins`, `Win %`, `Avg Score`, `Accuracy`, `Best`, `Games`) | Cards re-sort descending by selected metric with ties broken by wins then average score; active pill highlighted. | Automated (`frontend`) |
| **FE-04** | Completed-only career stats | Create an unfinished game with partial rounds | Career `Games Played`, `Wins`, `Avg Score`, `High`, `Low`, and `Total` remain unchanged; `Bid Accuracy %` reflects scored rounds. | Automated (`scoring`, `spreadsheet`) |

### New Game Setup

| ID | Area | Precondition / Steps | Expected Result | Coverage |
| --- | --- | --- | --- | --- |
| **FE-05** | Player toggle & clamping | Select 5P → add 6th (`maxCards` = `8`) → add 7th (`7`) → remove 7th → remove 6th | `maxCards` auto-clamps to `floor(52 / N)` when adding and raises back when removing players at the previous cap. | Automated (`frontend`) |
| **FE-06** | Guest players | Type `Alex, Maya, Alice` and tap `+ Add` | Adds `Alex` and `Maya`, skips duplicate `Alice`, clears input, caps total at 52 players. | Automated (`frontend`) |
| **FE-07** | Seating reorder | Tap `↑` / `↓` on players in Seating Order | Top player carries `Leads` badge; bottom player carries `Dealer` badge; order updates accurately. | Automated (`frontend`) |
| **FE-08** | Format & scoring toggles | Switch `down-up` / `up-down`, step `maxCards`, toggle `Quadratic` / `Linear` | Format summary updates live (`M-1-M`, `1-M-1`, or `1` when `maxCards = 1`). | Automated (`frontend`) |
| **FE-09** | Setup draft persistence | Fill New Game form and reload page | Date, selected players, guest input, direction, `maxCards`, and scoring system restore from `localStorage`. | Automated (`scoring`, `frontend`) |

### Live Round — `1. Bid`

| ID | Area | Precondition / Steps | Expected Result | Coverage |
| --- | --- | --- | --- | --- |
| **FE-10** | Lead-first order, unbid pts & soft-green `0` | Open blank Round 1 | Top card is `Leads`, `Dealer` highlighted amber; unbid cards display current points (never bare `—`); `0` is pre-selected in soft green (`.is-preselected`) and tapping any bid confirms it. | Automated (`frontend`) |
| **FE-11** | `Change 1st lead` pill | View R1 vs R2 in `1. Bid` | Styled rounded pill `↺ Change 1st lead (Name)` appears on R1 only; tapping opens modal to rotate lead; hidden on R2+. | Automated (`frontend`) + Manual (visual) |
| **FE-12** | Sticky HUD progression | On 10-card 5P round, bid `2, 2, 2, 2`, then `2`, then change last to `6` | HUD shows `10 left to call Called 0/10` → `2 left to call Called 8/10` → `EQUAL Called 10/10` + `Total called = # tricks` → `4 OVER Called 14/10` (no duplicate `"4 over"`). | Automated (`frontend`) |
| **FE-13** | Equal-bid highlight & override | On 10-card round, bid `2, 2, 2, 2` for first 4 players; tap `2` for 5th; tap `Save anyway` | Button `2` shows dashed amber `.is-equal-warn` (**clickable, never disabled**); primary CTA disables; clean amber `Save anyway` button saves & advances to `2. Play`. Zero `"Dealer hook"` copy anywhere. | Automated (`frontend`) |
| **FE-14** | 1-card round exemption | Open 1-card round (`cards === 1`) | No equal-bid highlight or warning even when total bids = `1`. | Automated (`frontend`, `scoring`) |
| **FE-15** | `To win` 5-round fade-in | Check R14 (6 left), R15 (5 left)..R19 (1 left) of `2026-03-01` | Hidden at 6 left; shows `.fade-5` → `.fade-1` across last 5 rounds (`To win: min–max`); leader shows no badge; unbid leader defaults to bid `0` and updates live when leader bids; both Quadratic & Linear verified. | Automated (`frontend`, `scoring`) |
| **FE-16** | `To win` edge cases | Tied leaders; massive deficit (`>cards`); 52P 1-round game | Tied leaders both return `null`; impossible bid displays `To win: >cards`; works cleanly on single-round games. | Automated (`frontend`) |

### Live Round — `2. Play`

| ID | Area | Precondition / Steps | Expected Result | Coverage |
| --- | --- | --- | --- | --- |
| **FE-17** | Trick tap controls | On `2. Play`, tap `+1` (or card), `−1`, `Undo` | `playCounts`, `Tricks K/N`, progress bar, and `Called X` / `✓ Called X` / `Called X (+N)` pills update live (no `"Need X"` copy anywhere). | Automated (`frontend`) |
| **FE-18** | Trick cap (no over-counting) | Tap tricks until `Tricks N/N` | `+1` and player cards disable at `N/N` and handler ignores extra taps so total never exceeds `cards` dealt. | Automated (`frontend`) |
| **FE-19** | `Finish Round →` handoff | Tap tricks in `2. Play`, then `Finish Round →` | Transitions to `3. Review` and copies `playCounts` into `draftWons`. | Automated (`frontend`) |
| **FE-20** | Play draft persistence | Tap tricks in `2. Play` and reopen round | `playCounts` and `trickHistory` persist in `localStorage` and restore cleanly. | Automated (`scoring`, `frontend`) |

### Live Round — `3. Review` & Bidirectional Sync

| ID | Area | Precondition / Steps | Expected Result | Coverage |
| --- | --- | --- | --- | --- |
| **FE-21** | Aligned inline Review grid, FLIP expand to `0..k` | Enter `3. Review`; tap `···` / `▴` on one player | Fixed 3-column grid keeps buttons aligned across all player cards (`92px 1fr 48px`, `overflow: hidden` + wrapping `.review-sub`, no green tick); expanding FLIP-animates prioritised buttons into `0..k` order while fading in new buttons with **no horizontal divider**. | Automated (`frontend`) |
| **FE-22** | Direct bid pre-fill (soft green) & manual edit protection | Skip `2. Play` (0 tricks) and tap `3. Review`; edit one won count; switch tabs | Prefills `draftWons` from `draftBids` with soft-green `.is-preselected` styling (same as `1. Bid` `0` pre-select); tapping a player's won button confirms only that player; manual edit is NOT overwritten; `Clear` resets both `draftWons` and `playCounts`. | Automated (`frontend`, `scoring`) |
| **FE-23** | Bidirectional Play ↔ Review sync | Open saved round; edit `set-won` / `autofill-won`; switch to `2. Play` and tap `+1`/`−1`/`Undo` | Opening saved round populates `playCounts`; editing `3. Review` updates `playCounts` & prunes `trickHistory`; editing `2. Play` when `draftWons` has values updates `draftWons` and schedules auto-save. | Automated (`frontend`, `scoring`) |
| **FE-24** | Trick mismatch & override | Enter won counts summing ≠ `cards` dealt | Primary save CTA disables, HUD shows `Tricks won (K) ≠ N dealt`, red `Save anyway` button saves & advances (or finishes game on final round). | Automated (`frontend`) |

### Standings, Scorecard & Navigation

| ID | Area | Precondition / Steps | Expected Result | Coverage |
| --- | --- | --- | --- | --- |
| **FE-25** | Morphing standings strip | Tap `▾` then `▴` on standings toggle | Flips `.is-expanded` smoothly (360ms/380ms height & FLIP + rotating chevron); **exact `N` `.standing-item` nodes** (zero duplication); shows `Lead` / `−gap`. | Automated (`frontend`) + Manual (visual) |
| **FE-26** | Round Picker modal | Tap `R1/19 · 10 Cards ▾`, jump to R5, close via backdrop | Jumps cleanly to selected round; backdrop click closes modal without blocking inner controls. | Automated (`frontend`) |
| **FE-27** | Scorecard & notes | Open Scorecard, inspect SVG chart/matrix, add note, tap R19 row | Cumulative SVG chart, player stats, lead/dealer dots, note append, and tap-row jump to edit round all work. | Automated (`frontend`) |

### Import, Persistence & Mobile Polish

| ID | Area | Precondition / Steps | Expected Result | Coverage |
| --- | --- | --- | --- | --- |
| **FE-28** | Paper Sheet Import | Paste prose-wrapped JSON (`pairs`, fuzzy/CJK `明`, legacy `firstDealer`), test invalid JSON, edit warning round, submit | Extracts JSON cleanly, clamps oversized format, reports `equals cards dealt` & won-sum warnings, supports inline edit, imports via `importGame`. | Automated (`frontend`, `scoring`) |
| **FE-29** | Auto-save, retry & restore | Background edit → `visibilitychange: hidden`; simulate RPC failure → click `Unsaved · Retry`; reload page | Flushes on hide; failed save retains local draft & shows `Unsaved · Retry`; retry clears draft; reload restores active game/round/phase. | Automated (`frontend`, `scoring`) |
| **FE-30** | Mobile `390×844` layout | Check Home, New Game, Live Round scrolled `300px`/`500px` | `0` console errors, `0` horizontal overflow, `header.top-bar` pinned `0..60px`, `.sticky-hud` pinned `60..96.5px` with zero overlap, no native beveled buttons. | Manual (Playwright / Phone) |
| **FE-31** | New Game `Leads` selector | Tap `Leads` pill on any seat row, reorder seats, remove an earlier player, reload | Selected player stays highlighted (`✓ Leads`), `firstLeadIndex` persists in `localStorage`, tracks player on reorder/removal, and passes through to `createGame`. | Automated (`frontend`) |
| **FE-32** | Spinners on Sheets actions | Trigger `Start Game`, `Save Bids`, `Save Round`, `Save anyway`, `Change 1st lead`, `Add note`, `Import`, `Delete` | Each synchronous Sheets button disables and displays an inline CSS spinner while in flight; `Change 1st lead` modal stays open with `Updating…` until complete. | Automated (`frontend`) |
| **FE-33** | Round dropdown & direction arrow | Inspect `10-1-10`, `1-7-1`, and `1` rounds in dropdown & Round Picker modal | Shows `↓/↑ cards to LeadName` (e.g. `↓ 10 to Alice`, `↓ 8 to Carol`), blank arrow at peak/trough turning points, muted `3/19` count, and distinct 2×2 grid icon. | Automated (`frontend`) |
| **FE-34** | Bidding summary line in HUD | Call bids one by one in `1. Bid` | Existing `.sticky-hud` grows by one line showing each caller & bid in bidding order (`Alice 3  Bob 2 …`). | Automated (`frontend`) |
| **FE-35** | Last-trick blue highlight & card pop | Tap `+1` / `−1` / `Undo` in `2. Play` | Most recent trick winner's card turns blue (`.is-last-trick`), updates on `Undo`, and plays a brief pop animation (`.is-pop`) on press; zero height jump when selecting bids. | Automated (`frontend`) |
| **FE-36** | Home bar safe-area clearance | Inspect `.sticky-footer`, `.bottom-nav`, and `.app-shell` CSS | Extra bottom padding clears Android/iOS gesture bar (`calc(22px + var(--safe-bottom))` / `calc(18px + var(--safe-bottom))`). | Automated (`frontend`) |
| **FE-37** | Stale draft date refresh | Save a New Game draft with an old date (`2020-01-01`), then open New Game | `dateStr` bumps to local today (`YYYY-MM-DD`). | Automated (`frontend`) |
| **FE-38** | Standings collapse on scroll or tab change | Expand standings; tap `set-bid`; scroll while visible; scroll out of view (`bottom <= 60`); switch phase tab | Keeps expanded on clicks and while visible; collapses in-place on scroll out-of-view with anchor-based compensation (no jump under native scroll anchoring); collapses on phase/round/view change. | Automated (`frontend`) |
| **FE-39** | End Game Early flow | Open in-progress Scorecard with ≥1 complete round; tap `End Game Early` → confirm | Shows confirmation modal with spinner, trims incomplete rounds via `endGameEarly`, and transitions to completion view. | Automated (`frontend`) |
| **FE-40** | Read-only lock UI | Open completed or another user's game | Forces Scorecard, hides `Play` / `End Game Early` / `Delete`, disables row editing; shows `🔒 Scored by <email> — read-only` only for another user's in-progress game (no banner on completed games). | Automated (`frontend`) |

---

## Part B — Spreadsheet & Backend Interaction Test Cases (`SS-01` – `SS-22`)

| ID | Area | Precondition / Steps | Expected Result | Coverage |
| --- | --- | --- | --- | --- |
| **SS-01** | Append-only sequential creates | Create 3 games (`20261229`, `-2`, `-3`) on existing sheet | Each appends strictly at `getLastRow() + 1` of `Games` & `Scores`; existing rows `2..N` never shift. | Automated (`spreadsheet`) |
| **SS-02** | Plain Text `game_id` & CJK | Create/import games including `明` & duplicate dates | `Games!A` and `Scores!A` store strings formatted `@` (`20261229`, `20261229-2`, `20261229-3`); CJK names preserved exactly. | Automated (`spreadsheet`) |
| **SS-03** | `Scores!H` always untouched | Run `createGame`, `importGame`, `saveRound` | Every write targets `A:G` (or `E:F`) only; `Scores!H` cells remain completely empty `''` for `ARRAYFORMULA`. | Automated (`spreadsheet`) |
| **SS-04** | `Scores!H1` preservation | Existing full-column `ARRAYFORMULA` (including custom variant) | `ensureScoresScoreFormula_` never overwrites an existing `ARRAYFORMULA` in `Scores!H1`. | Automated (`spreadsheet`) |
| **SS-05** | `Scores!H1` repair | Blank `H1` or non-`ARRAYFORMULA` string in `H1` | Repairs `H1` to `SCORES_HEADER_FORMULA` with `#316A41` bg, white bold text. | Automated (`spreadsheet`) |
| **SS-06** | White plain data style | Append new rows below styled header | Appended `Games` (`A:G`) and `Scores` (`A:G`) rows use `#FFFFFF` bg, `#000000` normal font. | Automated (`spreadsheet`) |
| **SS-07** | `Summary` no-op (existing players) | `createGame`, `importGame`, `deleteGame` with existing players only | `Summary` grid and merges are **100% unchanged** (formula-driven auto-sync). | Automated (`spreadsheet`) |
| **SS-08** | `Summary` 1 new player | Create game containing brand-new player `Alex` | Inserts `Alex` in Leaderboard (row 17), shifts Game Log down 1 row, adds col `T` header + `SUMIFS` formulas (`#,##0`), extends Row 2 & Game Log banner merges to `T`, updates `G`/`H` Winner/Max & Leaderboard `C:J` formulas (`Complete`-only, open-ended). | Automated (`spreadsheet`, `scoring`) |
| **SS-09** | `Summary` multiple new players | Create game containing `Maya` and `Sam` together | Inserts both in Leaderboard, shifts Game Log down 2 rows, adds cols `T` & `U`, extends merges & formulas consistently with no off-by-one shift. | Automated (`spreadsheet`) |
| **SS-10** | Missing `Summary` fallback | Workbook has only `Games` and `Scores` | `getAppData`, `createGame`, `saveRound`, `deleteGame` all succeed cleanly without throwing. | Automated (`spreadsheet`) |
| **SS-11** | Duplicate/existing LB sync | Player exists in Game Log header but missing from Leaderboard | `ensurePlayersInSummary_` backfills the missing player into Leaderboard without duplicating Game Log col. | Automated (`spreadsheet`) |
| **SS-12** | Newest-first reads | `Games` stored oldest → newest | `getAppData()` returns `games` and `activeGames` newest-first. | Automated (`spreadsheet`, `scoring`) |
| **SS-13** | Completed-only LB vs Accuracy | In-progress game with 2 completed rounds | `gamesPlayed`/`wins`/`avg`/`high`/`low`/`total` ignore in-progress game; `bidAccuracy` includes its 2 scored rounds. | Automated (`spreadsheet`) |
| **SS-14** | `Draw!` & `N/A` winners | Tied final scores; all-zero unplayed game | Tied game returns `'Draw!'` (0 wins awarded); all-zero game returns `'N/A'`. | Automated (`spreadsheet`) |
| **SS-15** | Formula error resilience | Put `Err:539`, `#REF!`, `#N/A`, `#VALUE!` in `Scores!H` | `getAppData()` and `getGame()` fall back to `computeRoundScore` with finite numbers everywhere. | Automated (`spreadsheet`) |
| **SS-16** | `saveRound` partial & out-of-order | Save R10 bids only, then R1 bids+wons, then R10 wons | Writes only cols `E:F` of matching round rows; `H` stays blank; blank bids/wons stay `''`. | Automated (`spreadsheet`) |
| **SS-17** | Non-contiguous `Scores` rows | Interleave rows of two games in `Scores` | `saveRound`, `updateFirstLead`, and `deleteGame` modify/delete only the target game's rows; the other game remains intact. | Automated (`spreadsheet`) |
| **SS-18** | `updateFirstLead`, `addGameNote`, `deleteGame` | Rotate lead (incl. legacy `updateFirstDealer`), append notes, delete unfinished game | Col `G` rotates cleanly; notes append `- ` prefixed (no double `- - `); contiguous & fragmented `Scores` rows deleted bottom-to-top. | Automated (`spreadsheet`) |
| **SS-19** | Date & player validation | Invalid dates (`2026-02-30`, `2026/12/28`, `''`), `<2`/`>52`/duplicate players | Throws clear validation error without mutating sheets. | Automated (`spreadsheet`) |
| **SS-20** | Format & round guards | Oversized `maxCards` (clamped) vs `format: '9-1-9'` for 6P (rejected); `importGame` with extra rounds; empty note | `maxCards` clamps to `floor(52/N)`; oversized `format`, extra rounds, and empty notes throw clear errors without mutating sheets. | Automated (`spreadsheet`) |
| **SS-21** | Delete guards | Delete `Summary`, `Games`, `Scores`, completed game, or missing `gameId` | All rejected with descriptive errors; sheets untouched. | Automated (`spreadsheet`) |
| **SS-22** | Player count scaling | Create 2P (`10-1-10`), 6P (`8-1-8`), 27P (`1`), 52P (`1`) games | Exact row counts appended (`2×19`, `6×15`, `27×1`, `52×1`) with accurate `format`, `cards`, and `lead` flags. | Automated (`spreadsheet`, `scoring`) |
| **SS-23** | Spreadsheet timezone date format | Store UTC instant representing local midnight in `Asia/Shanghai` | `formatDateValue_` uses `Utilities.formatDate(val, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd')` to avoid off-by-one-day headers. | Automated (`spreadsheet`) |
| **SS-24** | `endGameEarly` trim & finalize | Complete R1–R2 of 3-round game (partial R3); also test interleaved rows; call `endGameEarly` | Deletes only target game's incomplete round rows bottom-to-top (preserving interleaved games), sets `Games!F` = completed count, appends `- Ended early after R... of ...` to `Games!G`; rejects 0 completed rounds and completed games. | Automated (`spreadsheet`) |
| **SS-25** | Multi-account `created_by` locks | Create/import game as Alice; read/mutate as Bob, anonymous, Alice; end early | Auto-creates `Games!H` `created_by` header for both `createGame` and `importGame`; blocks Bob/anonymous from editing/deleting Alice's game; keeps legacy blank `created_by` editable; locks completed games even for creator. | Automated (`spreadsheet`) |

### Local Sheet Preview Harness (`PRV-01` – `PRV-05`)

| ID | Area | Precondition / Steps | Expected Result | Coverage |
| --- | --- | --- | --- | --- |
| **PRV-01** | JSON persistence | Save & reload `createSeedWorkbook()` | Preserves 4 generic sample games, `ARRAYFORMULA`, `@` text formats, merges, and CJK (`明`). | Automated (`preview`) |
| **PRV-02** | `.xlsx` loader | Parse synthetic deflated `.xlsx` fixture | Decodes shared strings, inline strings, serial dates (`46387` → `2026-12-31`), CJK, `ARRAYFORMULA`; adds `created_by` header and clears cached col `H` values. | Automated (`preview`) |
| **PRV-03** | HTTP CRUD & Inspector | Call all `/api/*`, `/sheet`, `/api/_csv/*`, `/api/_reset` | Runs real `Code.gs` end-to-end with `X-Preview-User` locking, `404` unknown method, `400` bad JSON, CSV export, and clean reset. | Automated (`preview`) |
| **PRV-04** | `preview-bridge.js` shim | Execute bridge in VM with mocked `fetch` & DOM | Immutable chained handlers, `X-Preview-User` forwarding, `800ms` slow delay, offline rejection without `fetch`, and Harness Bar reset preserving prefs. | Automated (`preview`) |
| **PRV-05** | Restart & `--xlsx` reset | Create game, restart server, then `POST /api/_reset` | Edits survive server restart via `.local-sheet.json`; reset restores original `.xlsx` games. | Automated (`preview`) |

---

## Part C — Live Google Sheets & Phone Deployment Checklist (`LIVE-01` – `LIVE-08`)

Run once after pasting [apps-script/Code.gs](apps-script/Code.gs) and [apps-script/Index.html](apps-script/Index.html) into Google Apps Script and deploying a new Web App version:

- [ ] **LIVE-01**: Confirm `Scores!H1` still contains the full-column `ARRAYFORMULA` (no `#REF!` / `#N/A` overwrite).
- [ ] **LIVE-02**: Create a test game from your phone — verify it appears at the **bottom** of `Games` and `Scores` with Plain Text `game_id`, blank `Scores!H`, and auto-appears at the **top** of `Summary` Game Log with Status `Not Started`.
- [ ] **LIVE-03**: Enter bids + tricks on Round 1 (`1. Bid` → `2. Play` → `3. Score`) — verify `Summary` Status changes to `In Progress`, `Scores!H` calculates scores automatically, and Career Leaderboard stats (`Games Played` / `Wins` / `Avg`) do **not** include the unfinished game.
- [ ] **LIVE-04**: Refresh your phone browser mid-round — confirm the app restores the active game, round, phase, and unsaved draft seamlessly.
- [ ] **LIVE-05**: Delete the test game from Home — verify rows disappear from `Games` & `Scores`, `Scores!H1` remains intact, and `Summary` Game Log automatically drops the row.
- [ ] **LIVE-06**: Verify sticky top bar and `UNDER`/`OVER`/`EQUAL` HUD stay pinned cleanly with zero overlap while scrolling on Android Chrome / iOS Safari.
- [ ] **LIVE-07**: Verify `Change 1st lead`, `Save anyway`, `Show prompt ▾`, and `▾` standings morph animation look sharp (no native gray browser borders).
- [ ] **LIVE-08**: Check Leaderboard `Bid Accuracy %` matches `Summary!J6:J16`.
