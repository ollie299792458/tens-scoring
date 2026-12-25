# Tens (Contract Whist) — Mobile Scorekeeper

A mobile-first **Google Apps Script Web App** backed directly by your existing Tens Google Sheet (`Summary`, `Template`, and per-game `YYYYMMDD` tabs).

No external hosting, servers, or Google Cloud OAuth setup required — it runs inside your Google Sheet and works cleanly on your phone.

## Features

- **100% compatible with your existing sheet**:
  - Duplicates `Template` into a new `YYYYMMDD` tab (auto-appending `-2`, `-3`, ... for multiple games on the same day).
  - Supports 3–5 players (adapts `B3` Winner formula and dealer rotation wrap automatically when playing with 3 or 4 players).
  - Registers new games at the top of `Summary` (Row 6) with exact `INDIRECT` / `DATE` / `MAX` formulas, preserves alternating row colors, and rewrites all Career Leaderboard formula ranges.
  - Automatically adds brand-new guest players (including Unicode/CJK names like `思斯`) to both `Summary` Game Log columns and the Career Leaderboard.
  - Only ever writes to **Bid** and **Won** cells — never overwrites your Score, Dealer, or Check formulas.
- **Fast, thumb-friendly phone UX**:
  - Zero keyboard popups for score entry — big number-pad buttons (`0..cards`).
  - Guided **1. Bidding → 2. Tricks Won** flow in clockwise bidding order (`LEADS` → `DEALER`).
  - Live **Dealer Hook** enforcement (disables the forbidden bid on rounds 2–10; properly exempt on the 1-card round).
  - Bid-target highlight dot + 1-tap auto-fill for the last player's tricks won + instant score previews.
  - Inline SVG cumulative score chart, full 19-round scorecard matrix, per-player stats, and game notes.
  - Offline/flaky-network draft protection via `localStorage` with a `Saved / Saving… / Unsaved · Retry` indicator.
  - Delete unfinished games (with confirmation) to cleanly remove both the tab and its `Summary` row; completed games are protected from deletion.

## Setup (5 Minutes)

1. Open your **Tens Scores** Google Sheet in a browser.
2. Click **Extensions → Apps Script**.
3. Replace the contents of `Code.gs` with [apps-script/Code.gs](apps-script/Code.gs).
4. Click **+ → HTML**, name the file `Index` (so it becomes `Index.html`), and paste the contents of [apps-script/Index.html](apps-script/Index.html).
5. *(Optional)* In **Project Settings**, check **Show "appsscript.json" manifest file in editor** and set its contents from [apps-script/appsscript.json](apps-script/appsscript.json) (sets timezone to `Europe/London` and V8 runtime).
6. Click **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Only myself**
7. Click **Deploy**, authorize the script when prompted (*Review permissions → Advanced → Go to ... (unsafe)* — standard for your own private script), and copy the **Web app URL**.

### Add to Your Phone's Home Screen

- **iPhone (Safari):** Open the Web app URL → tap **Share** → **Add to Home Screen**.
- **Android (Chrome):** Open the Web app URL → tap **⋮** → **Add to Home screen**.

> **Tip for multiple Google accounts on iOS:** If Google Apps Script redirects with a permissions error when signed into multiple accounts, open the URL in a dedicated Safari profile where your sheet-owning account is the primary Google login (or set `Who has access` only to yourself inside that profile).

### Optional `clasp` Workflow

If you prefer pushing updates from the command line instead of copy-pasting:

```bash
npm install -g @google/clasp
clasp login
clasp create --parentId <YOUR_SHEET_ID> --rootDir apps-script
clasp push
```

## Local Preview & Testing

Open a local preview (automatically runs a `localStorage`-backed mock preloaded with your 6 historical games — this preview banner never renders inside Google Apps Script):

```bash
python3 -m http.server 8080 --directory apps-script
# then open http://localhost:8080/Index.html
```

Run the automated test suite (verifies every cell of `20261225`, totals for all 6 historical games, Dealer Hook exemption, `Index.html` JS syntax, and `Code.gs` `Summary`/`Template` integration via an in-memory mock):

```bash
npm test
```
