import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const INDEX_HTML_PATH = path.resolve(import.meta.dirname, '..', 'apps-script', 'Index.html');

// ---------------------------------------------------------------------------
// Lightweight DOM + Event Harness for apps-script/Index.html
// ---------------------------------------------------------------------------

function createFrontendHarness() {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch, 'Index.html must contain <script>');

  const storage = new Map();
  const listeners = new Map();
  const root = { innerHTML: '', className: '' };
  const elementsById = new Map();

  const instrumented = scriptMatch[1].replace(
    '// Boot\n  refreshAppData();',
    'globalThis.__app = { state, Api, render, refreshAppData, openGame, startNewGameScreen, selectRound, submitNewGame, getTodayIso, getRoundDirectionArrow, formatRoundDropdownLabel, computePriorTotals, computeCallToWinRange, prefillWonsIfEmpty, syncPlayCountsFromWons, syncSinglePlayCountFromWon, parseImportedGameJson, analyzeImportedGame, createSeedDatabase, buildAppDataFromMockDb, saveRoundDraftLocal, loadRoundDraftLocal, saveNewGameDraftLocal, loadNewGameDraftLocal, saveImportDraftLocal, loadImportDraftLocal, saveSessionLocal, loadSessionLocal, scheduleAutoSave, flushAutoSave };'
  );

  let scrollCalls = [];
  const queryMap = new Map();
  const windowListeners = new Map();
  const document = {
    visibilityState: 'visible',
    getElementById: (id) => (id === 'root' ? root : (elementsById.get(id) || null)),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    querySelector: (sel) => queryMap.get(sel) || null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, setAttribute: () => {}, select: () => {}, setSelectionRange: () => {} }),
    body: { appendChild: () => {}, removeChild: () => {} }
  };

  const windowObj = {
    scrollY: 0,
    scrollTo: (x, y) => { scrollCalls.push([x, y]); windowObj.scrollY = y; },
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    }
  };

  const sandbox = {
    window: windowObj,
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
      get length() { return storage.size; },
      key: (i) => Array.from(storage.keys())[i] ?? null
    },
    document,
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    setTimeout: (fn) => { if (typeof fn === 'function') return 1; return 0; },
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
    console
  };
  sandbox.window.localStorage = sandbox.localStorage;
  sandbox.window.document = document;
  vm.runInNewContext(instrumented, sandbox);

  function click(action, attrs = {}) {
    const target = {
      classList: { contains: () => false },
      getAttribute: (k) => (k === 'data-action' ? action : (attrs[k] !== undefined ? String(attrs[k]) : null)),
      closest: () => target
    };
    const evt = { target, preventDefault: () => {} };
    (listeners.get('click') || []).forEach((fn) => fn(evt));
  }

  function input(id, value, attrs = {}) {
    const el = {
      id,
      value,
      hasAttribute: (k) => k in attrs,
      getAttribute: (k) => (k in attrs ? String(attrs[k]) : null)
    };
    elementsById.set(id, el);
    (listeners.get('input') || []).forEach((fn) => fn({ target: el }));
  }

  function fireVisibility(vis) {
    document.visibilityState = vis;
    (listeners.get('visibilitychange') || []).forEach((fn) => fn({}));
  }

  function fireScroll() {
    (windowListeners.get('scroll') || []).forEach((fn) => fn({}));
  }

  async function flushMicrotasks() {
    for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
  }

  return { app: sandbox.__app, root, storage, elementsById, queryMap, scrollCalls, windowObj, click, input, fireVisibility, fireScroll, flushMicrotasks, html };
}

// ---------------------------------------------------------------------------
// FE-01..FE-04: Home, Leaderboard & Delete Modal
// ---------------------------------------------------------------------------

test('FE-01..FE-03: Home lists 12 games newest-first & Leaderboard sorts all 6 pills', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  h.app.state.appData = h.app.buildAppDataFromMockDb(db);
  h.app.state.loading = false;
  h.app.state.view = 'home';
  h.app.render();

  assert.match(h.root.innerHTML, /Recent Games \(12\)/);
  assert.ok(h.root.innerHTML.indexOf('2026-12-28') < h.root.innerHTML.indexOf('2026-12-26'));
  assert.ok(h.root.innerHTML.indexOf('2026-12-26') < h.root.innerHTML.indexOf('2018-07-29'));

  h.click('go-leaderboard');
  for (const key of ['wins', 'winRate', 'avgScore', 'bidAccuracy', 'highScore', 'gamesPlayed']) {
    h.click('lb-sort', { 'data-key': key });
    assert.equal(h.app.state.leaderboardSort, key);
    assert.match(h.root.innerHTML, new RegExp(`sort-pill active[^>]*data-key="${key}"`));
  }
});

// ---------------------------------------------------------------------------
// FE-05..FE-09: New Game Setup, Clamping, Guests, Reordering & Drafts
// ---------------------------------------------------------------------------

test('FE-05..FE-09: New Game player clamping, guest add, seat reorder & toggles', () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  h.app.state.appData = h.app.buildAppDataFromMockDb(db);
  h.app.state.loading = false;
  h.click('go-new-game');

  ['Oliver', '思斯', 'Jeremy', 'Hilary', 'Michael'].forEach((n) => h.click('toggle-player', { 'data-name': n }));
  assert.equal(h.app.state.newGame.players.length, 5);
  assert.equal(h.app.state.newGame.maxCards, 10);

  // Adding 6th and 7th auto-clamps maxCards to 8 then 7
  h.click('toggle-player', { 'data-name': 'Octavia' });
  assert.equal(h.app.state.newGame.maxCards, 8);
  h.click('toggle-player', { 'data-name': 'Luke' });
  assert.equal(h.app.state.newGame.maxCards, 7);

  // Removing back to 5 raises maxCards back up
  h.click('toggle-player', { 'data-name': 'Luke' });
  h.click('toggle-player', { 'data-name': 'Octavia' });
  assert.equal(h.app.state.newGame.maxCards, 10);

  // Comma-separated guest add skips duplicates
  h.input('guest-player-input', 'Alex, Maya, Oliver');
  h.click('add-guest');
  assert.deepEqual(Array.from(h.app.state.newGame.players), ['Oliver', '思斯', 'Jeremy', 'Hilary', 'Michael', 'Alex', 'Maya']);
  assert.equal(h.app.state.newGame.maxCards, 7);

  // Seat reorder & format/scoring toggles
  h.click('move-player', { 'data-idx': 1, 'data-dir': -1 });
  assert.equal(h.app.state.newGame.players[0], '思斯');
  h.click('set-format-dir', { 'data-dir': 'up-down' });
  h.click('set-scoring-system', { 'data-val': 'Linear' });
  assert.equal(h.app.state.newGame.direction, 'up-down');
  assert.equal(h.app.state.newGame.scoringSystem, 'Linear');
  assert.match(h.root.innerHTML, /1-7-1/);
  assert.match(h.root.innerHTML, /Linear/);
});

// ---------------------------------------------------------------------------
// FE-10..FE-16: Live Round 1. Bid, Equal-Bid Override, To win Edge Cases
// ---------------------------------------------------------------------------

test('FE-10..FE-16: 1. Bid HUD, equal-bid soft warning/override, 1-card exemption & To win edge cases', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  const g28 = JSON.parse(JSON.stringify(db.games.find((g) => g.gameId === '20261228')));
  // Blank R1 (10 cards) so we can test full bidding progression
  g28.rounds[0].bids = [null, null, null, null, null];
  g28.rounds[0].wons = [null, null, null, null, null];
  g28.rounds[0].scores = [0, 0, 0, 0, 0];
  h.app.state.currentGame = g28;
  h.app.state.loading = false;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'round';
  h.app.selectRound(0, 'bid', true);
  h.app.render();

  // R1 shows Change 1st lead pill & current points (no bare "—")
  assert.match(h.root.innerHTML, /Change 1st lead/);
  assert.doesNotMatch(h.root.innerHTML, /preview-badge[^>]*>—</);
  assert.match(h.root.innerHTML, /10 left to call/);
  assert.doesNotMatch(h.root.innerHTML, /Dealer hook/i);

  // Enter 2, 2, 2, 2 -> last bidder's "2" gets dashed amber warning, still clickable
  [0, 1, 2, 3].forEach((p) => h.click('set-bid', { 'data-p': p, 'data-v': 2 }));
  assert.match(h.root.innerHTML, /2 left to call/);
  assert.match(h.root.innerHTML, /is-equal-warn" data-action="set-bid" data-p="4" data-v="2"/);

  // Tap equalizing 2 -> EQUAL + inline warning + clean Save anyway override button
  h.click('set-bid', { 'data-p': 4, 'data-v': 2 });
  assert.match(h.root.innerHTML, />EQUAL</);
  assert.match(h.root.innerHTML, /Total called = # tricks/);
  assert.match(h.root.innerHTML, /data-action="save-bids-force">Save anyway</);

  // Override saves & advances to 2. Play
  h.app.Api.call = () => Promise.resolve({ ok: true, game: g28 });
  h.click('save-bids-force');
  await h.flushMicrotasks();
  assert.equal(h.app.state.phase, 'play');

  // R2 has NO Change 1st lead button
  h.app.selectRound(1, 'bid', true);
  h.app.render();
  assert.doesNotMatch(h.root.innerHTML, /Change 1st lead/);

  // 1-card round (R10, idx 9) exempt from equal-bid warning
  g28.rounds[9].bids = [0, 0, 0, 0, null];
  h.app.selectRound(9, 'bid', true);
  h.app.render();
  assert.doesNotMatch(h.root.innerHTML, /is-equal-warn/);

  // To win edge cases: tied leaders & impossible deficit (>cards)
  const tiedGame = JSON.parse(JSON.stringify(g28));
  assert.equal(h.app.computeCallToWinRange(tiedGame, 18, 0, [null, null, null, null, null], [100, 100, 50, 20, 10]), null);
  assert.equal(h.app.computeCallToWinRange(tiedGame, 18, 1, [null, null, null, null, null], [100, 100, 50, 20, 10]), null);
  const impossible = h.app.computeCallToWinRange(tiedGame, 18, 4, [5, null, null, null, null], [200, 100, 50, 20, 0]);
  assert.equal(impossible.minBid, null);
  assert.equal(impossible.maxBid, null);
  assert.equal(impossible.label, 'To win: >10');
});

// ---------------------------------------------------------------------------
// FE-17..FE-24: 2. Play <-> 3. Score Bidirectional Sync & Overrides
// ---------------------------------------------------------------------------

test('FE-17..FE-24: 2. Play trick cap, Undo, pretty 3. Review cards & bidirectional sync', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  const g = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20261228')));
  g.rounds[0].bids = [2, 2, 1, 2, 1];
  g.rounds[0].wons = [null, null, null, null, null];
  g.rounds[0].scores = [0, 0, 0, 0, 0];
  h.app.state.currentGame = g;
  h.app.state.loading = false;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'round';
  h.app.selectRound(0, 'play', true);
  h.app.render();

  assert.match(h.root.innerHTML, /3\. Review/);
  assert.match(h.root.innerHTML, /Called 2/);
  assert.doesNotMatch(h.root.innerHTML, />Need\s/);

  // Tap +1 on p0 twice, p1 once, undo -> [2, 0, 0, 0, 0]
  h.click('play-add', { 'data-p': 0 });
  h.click('play-add', { 'data-p': 0 });
  h.click('play-add', { 'data-p': 1 });
  assert.match(h.root.innerHTML, /Tricks 3\/10/);
  h.click('play-undo');
  assert.deepEqual(Array.from(h.app.state.playCounts), [2, 0, 0, 0, 0]);
  assert.match(h.root.innerHTML, /✓ Called 2/);

  // Reaching 10/10 disables +1 and player cards and blocks over-counting
  for (let i = 0; i < 8; i++) h.click('play-add', { 'data-p': 2 });
  assert.match(h.root.innerHTML, /Tricks 10\/10/);
  assert.match(h.root.innerHTML, /play-add-btn" data-action="play-add" data-p="2" disabled/);
  assert.match(h.root.innerHTML, /play-card-main" data-action="play-add" data-p="2" disabled/);
  h.click('play-add', { 'data-p': 2 }); // blocked by handler guard
  assert.deepEqual(Array.from(h.app.state.playCounts), [2, 0, 8, 0, 0]);

  // Finish Round -> copies playCounts to draftWons with Pre-filled from Play banner & compact review cards
  h.click('finish-play-round');
  assert.equal(h.app.state.phase, 'won');
  assert.deepEqual(Array.from(h.app.state.draftWons), [2, 0, 8, 0, 0]);
  assert.match(h.root.innerHTML, /Pre-filled from Play/);
  assert.equal((h.root.innerHTML.match(/class="review-card(?:\s|")/g) || []).length, 5);
  assert.equal((h.root.innerHTML.match(/class="num-grid"/g) || []).length, 0);
  assert.match(h.root.innerHTML, /Save &amp; Next Round Bidding →/);

  // Tap Edit on p2 -> expands ONLY p2's num-grid, then edit won -> updates playCounts & shows mismatch
  h.click('toggle-review-edit', { 'data-p': 2 });
  assert.equal((h.root.innerHTML.match(/class="num-grid"/g) || []).length, 1);
  assert.match(h.root.innerHTML, /review-edit-btn active" data-action="toggle-review-edit" data-p="2">Done</);
  h.click('set-won', { 'data-p': 2, 'data-v': 1 });
  assert.equal(h.app.state.playCounts[2], 1);
  assert.match(h.root.innerHTML, /Tricks won \(3\) ≠ 10 dealt/);
  assert.match(h.root.innerHTML, /data-action="save-round-force">Save anyway</);

  // Switch back to 2. Play & tap +1 -> updates draftWons too!
  h.click('set-phase', { 'data-phase': 'play' });
  assert.equal(h.app.state.reviewEditPlayer, null);
  h.click('play-add', { 'data-p': 1 });
  assert.equal(h.app.state.playCounts[1], 1);
  assert.equal(h.app.state.draftWons[1], 1);

  // Clear resets both draftWons and playCounts
  h.click('set-phase', { 'data-phase': 'won' });
  h.click('clear-wons');
  assert.deepEqual(Array.from(h.app.state.draftWons), [null, null, null, null, null]);
  assert.deepEqual(Array.from(h.app.state.playCounts), [0, 0, 0, 0, 0]);
});

// ---------------------------------------------------------------------------
// FE-25..FE-29: Standings Morph, Round Picker, Scorecard, Error/Retry & Restore
// ---------------------------------------------------------------------------

test('FE-25..FE-29: standings no-duplication, round picker, scorecard, retry & session restore', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  h.app.state.appData = h.app.buildAppDataFromMockDb(db);
  const g = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20261228')));
  g.inProgress = true;
  g.canEdit = true;
  g.lockReason = null;
  h.app.state.currentGame = g;
  h.app.state.loading = false;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'round';
  h.app.selectRound(0, 'bid', true);
  h.app.render();

  // Standings toggle: exactly 5 .standing-item nodes both collapsed & expanded
  assert.equal((h.root.innerHTML.match(/class="standing-item/g) || []).length, 5);
  h.click('toggle-standings');
  assert.equal(h.app.state.standingsExpanded, true);
  assert.match(h.root.innerHTML, /standings-wrap is-expanded/);
  assert.equal((h.root.innerHTML.match(/class="standing-item/g) || []).length, 5);
  assert.match(h.root.innerHTML, /Lead/);
  h.click('toggle-standings');
  assert.equal(h.app.state.standingsExpanded, false);

  // Round picker modal & jump
  h.click('open-round-picker');
  assert.equal(h.app.state.roundPickerOpen, true);
  h.click('jump-round', { 'data-ri': 4 });
  assert.equal(h.app.state.currentRoundIndex, 4);
  assert.equal(h.app.state.roundPickerOpen, false);

  // Scorecard view renders chart, stats, matrix
  h.click('show-scorecard');
  assert.equal(h.app.state.gameSubView, 'scorecard');
  assert.match(h.root.innerHTML, /<svg/);
  assert.match(h.root.innerHTML, /Round-by-Round Scorecard/);

  // Offline RPC failure sets error state + retains local draft; retry clears it
  h.click('edit-round', { 'data-ri': 0 });
  h.app.Api.call = () => Promise.reject(new Error('Network down'));
  h.click('set-bid', { 'data-p': 0, 'data-v': 4 });
  h.fireVisibility('hidden');
  await h.flushMicrotasks();
  assert.equal(h.app.state.syncStatus, 'error');
  assert.match(h.root.innerHTML, /Unsaved · Retry/);
  assert.ok(h.app.loadRoundDraftLocal('20261228', 0));

  const fixed = JSON.parse(JSON.stringify(g));
  fixed.rounds[0].bids[0] = 4;
  h.app.Api.call = () => Promise.resolve({ ok: true, game: fixed });
  h.click('retry-sync');
  await h.flushMicrotasks();
  assert.equal(h.app.state.syncStatus, 'saved');
  assert.equal(h.app.loadRoundDraftLocal('20261228', 0), null);

  // Session saved & restorable
  const session = h.app.loadSessionLocal();
  assert.equal(session.view, 'game');
  assert.equal(session.tabName, '20261228');
});

test('FE-28: Paper Sheet Import parses pairs, prose JSON, clamps format & flags warnings', () => {
  const h = createFrontendHarness();
  const known = ['Oliver', '思斯', 'Michael', 'Hilary', 'Jeremy', 'Orbay'];

  // Invalid JSON throws clean message
  assert.throws(() => h.app.parseImportedGameJson('no json here', known), /No JSON object found/);

  // Prose-wrapped JSON with pairs + oversized format clamped to 52/6 = 8
  const raw = 'Here is the sheet:\n```json\n' + JSON.stringify({
    date: '2026-12-28',
    format: '10-1-10',
    players: ['oliver', '思斯', 'Michael', 'Hilary', 'Jeremy', 'Orbay'],
    firstDealer: 'Orbay',
    rounds: [
      { cards: 8, pairs: [[1, 1], [1, 1], [2, 2], [2, 2], [1, 1], [1, 1]] }, // bids sum to 8 (equals cards dealt)
      { cards: 7, pairs: [[1, 1], [1, 0], [1, 1], [1, 1], [1, 1], [1, 1]] }  // wons sum to 6 != 7
    ]
  }) + '\n```\nHope this helps!';

  const draft = h.app.parseImportedGameJson(raw, known);
  assert.equal(draft.format, '8-1-8');
  assert.equal(draft.firstLeadIndex, 0);
  assert.equal(draft.players[1], '思斯');
  const analysis = h.app.analyzeImportedGame(draft);
  assert.equal(analysis.warnings.length, 2);
  assert.match(analysis.warnings[0].text, /equals cards dealt/);
  assert.match(analysis.warnings[1].text, /sum to 5/);
});

// ---------------------------------------------------------------------------
// Feedback Polish: New Game Leads, Spinners, Blue Last Trick, Dropdown & Calls Summary
// ---------------------------------------------------------------------------

test('FE-31..FE-35: New Game lead picker, direction arrow dropdown, calls line, blue last trick & spinners', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  h.app.state.appData = h.app.buildAppDataFromMockDb(db);
  h.app.state.loading = false;

  // 1. New Game Setup: set-first-lead persists & follows player across move-player
  h.click('go-new-game');
  ['Oliver', '思斯', 'Jeremy', 'Hilary', 'Michael'].forEach((n) => h.click('toggle-player', { 'data-name': n }));
  h.click('set-first-lead', { 'data-idx': 2 }); // Jeremy
  assert.equal(h.app.state.newGame.firstLeadIndex, 2);
  assert.equal(h.app.loadNewGameDraftLocal().firstLeadIndex, 2);
  assert.match(h.root.innerHTML, /lead-select-btn active[^>]*data-idx="2"[^>]*>✓ Leads</);

  h.click('move-player', { 'data-idx': 2, 'data-dir': -1 }); // move Jeremy up to idx 1
  assert.equal(h.app.state.newGame.players[1], 'Jeremy');
  assert.equal(h.app.state.newGame.firstLeadIndex, 1);

  // Removing player before lead shifts index cleanly
  h.click('toggle-player', { 'data-name': 'Oliver' });
  assert.equal(h.app.state.newGame.players[0], 'Jeremy');
  assert.equal(h.app.state.newGame.firstLeadIndex, 0);

  // 2. Round direction arrows & dropdown label ("8 ↓ to Jeremy") + grid icon
  const g28 = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20261228')));
  assert.equal(h.app.getRoundDirectionArrow(g28, 0), '↓');  // 10 -> 9
  assert.equal(h.app.getRoundDirectionArrow(g28, 2), '↓');  // 8 -> 7
  assert.equal(h.app.getRoundDirectionArrow(g28, 9), '');   // 1 pivot
  assert.equal(h.app.getRoundDirectionArrow(g28, 10), '↑'); // 2 -> 3
  assert.equal(h.app.getRoundDirectionArrow(g28, 18), '↑'); // 10 (from 9)
  assert.equal(h.app.formatRoundDropdownLabel(g28, 0), '↓ 10 to 思斯');
  assert.equal(h.app.formatRoundDropdownLabel(g28, 2), '↓ 8 to Oliver');

  const g26 = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20261226'))); // 1-7-1
  assert.equal(h.app.getRoundDirectionArrow(g26, 0), '↑');  // 1 -> 2
  assert.equal(h.app.getRoundDirectionArrow(g26, 6), '');   // 7 peak pivot
  assert.equal(h.app.getRoundDirectionArrow(g26, 7), '↓');  // 6 -> 5

  // 3. Bidding summary line adds each player's call in .sticky-hud
  g28.rounds[0].bids = [null, null, null, null, null];
  g28.rounds[0].wons = [null, null, null, null, null];
  g28.rounds[0].scores = [0, 0, 0, 0, 0];
  h.app.state.currentGame = g28;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'round';
  h.app.selectRound(0, 'bid', true);
  h.app.render();

  assert.match(h.root.innerHTML, /↓ 10 to 思斯/);
  assert.match(h.root.innerHTML, /<svg width="14" height="14"/);
  assert.doesNotMatch(h.root.innerHTML, /hud-calls-line/);

  h.click('set-bid', { 'data-p': 0, 'data-v': 3 });
  assert.match(h.root.innerHTML, /hud-calls-line.*思斯.*3/);
  h.click('set-bid', { 'data-p': 1, 'data-v': 2 });
  assert.match(h.root.innerHTML, /hud-calls-line.*思斯.*3.*Michael.*2/);

  // 4. 2. Play blue last-trick highlight + Undo moves highlight + press pop class
  h.app.selectRound(0, 'play', true);
  h.app.render();
  assert.doesNotMatch(h.root.innerHTML, /is-last-trick/);

  h.click('play-add', { 'data-p': 0 });
  assert.match(h.root.innerHTML, /is-last-trick is-pop/);
  h.click('play-add', { 'data-p': 2 });
  // Only one player should have is-last-trick
  assert.equal((h.root.innerHTML.match(/is-last-trick/g) || []).length, 1);
  assert.equal(h.app.state.trickHistory[h.app.state.trickHistory.length - 1], 2);

  h.click('play-undo');
  assert.equal(h.app.state.trickHistory[h.app.state.trickHistory.length - 1], 0);
  assert.equal((h.root.innerHTML.match(/is-last-trick/g) || []).length, 1);

  // 5. Spinners rendered on synchronous Sheets actions while RPC is in flight
  let resolveRpc;
  h.app.Api.call = () => new Promise((r) => { resolveRpc = r; });

  // submit-new-game spinner
  h.app.state.view = 'newGame';
  h.app.submitNewGame();
  assert.match(h.root.innerHTML, /spinner.*Creating game…/);
  resolveRpc({ gameId: 'T1', tabName: 'T1', game: g28 });
  await h.flushMicrotasks();

  // apply-first-lead spinner keeps modal open while updating
  h.app.state.currentGame = g28;
  h.app.state.view = 'game';
  h.app.state.dealerPickerOpen = true;
  h.click('apply-first-lead', { 'data-idx': 1 });
  assert.equal(h.app.state.dealerPickerOpen, true);
  assert.match(h.root.innerHTML, /spinner.*Updating…/);
  resolveRpc({ ok: true, game: g28 });
  await h.flushMicrotasks();
  assert.equal(h.app.state.dealerPickerOpen, false);

  // add-note spinner
  h.app.state.gameSubView = 'scorecard';
  h.input('note-input', 'Great hand');
  h.click('add-note');
  assert.match(h.root.innerHTML, /data-action="add-note" disabled>.*spinner/);
  resolveRpc({ ok: true, game: g28 });
  await h.flushMicrotasks();
});

// ---------------------------------------------------------------------------
// FE-36..FE-40: Safe Area, Stale Date, Standings Auto-Collapse, End Early & Locks
// ---------------------------------------------------------------------------

test('FE-36..FE-40: safe-area padding, stale date bump, auto-collapse scroll, end early & lock UI', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  h.app.state.appData = h.app.buildAppDataFromMockDb(db);
  h.app.state.loading = false;

  // FE-36: Safe-area bottom padding on sticky footer & nav
  assert.match(h.html, /padding:\s*10px 14px calc\(22px \+ var\(--safe-bottom\)\)/);
  assert.match(h.html, /padding-bottom:\s*calc\(116px \+ var\(--safe-bottom\)\)/);
  assert.match(h.html, /padding:\s*6px 12px calc\(18px \+ var\(--safe-bottom\)\)/);
  assert.match(h.html, /padding-bottom:\s*calc\(96px \+ var\(--safe-bottom\)\)/);

  // FE-37: Stale New Game draft date bumped to today
  h.storage.set('tens_new_game_draft_v1', JSON.stringify({
    dateStr: '2020-01-01',
    players: ['Oliver', '思斯'],
    guestInput: '',
    firstLeadIndex: 0,
    direction: 'down-up',
    maxCards: 10,
    scoringSystem: 'Quadratic'
  }));
  h.app.startNewGameScreen();
  assert.equal(h.app.state.newGame.dateStr, h.app.getTodayIso());

  // FE-38: Standings collapse on scroll out-of-view (in-place, anchor-compensated) & on tab change
  const wip = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20261228')));
  wip.rounds[18].bids = [null, null, null, null, null];
  wip.rounds[18].wons = [null, null, null, null, null];
  wip.rounds[18].scores = [0, 0, 0, 0, 0];
  wip.completedRounds = 18;
  wip.inProgress = true;
  wip.canEdit = true;
  wip.lockReason = null;
  h.app.state.currentGame = wip;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'round';
  h.app.selectRound(18, 'bid', true);
  h.app.state.standingsExpanded = true;
  h.app.render();

  const removedClasses = [];
  const btnAttrs = {};
  let wrapBottom = 120;
  let useNativeAnchoring = false;
  h.queryMap.set('.standings-wrap', {
    classList: { remove: (c) => removedClasses.push(c) },
    getBoundingClientRect: () => ({ height: h.app.state.standingsExpanded ? 220 : 40, bottom: wrapBottom })
  });
  h.queryMap.set('.standings-toggle-btn', {
    setAttribute: (k, v) => { btnAttrs[k] = v; }
  });
  h.queryMap.set('.round-bar', {
    getBoundingClientRect: () => ({
      top: useNativeAnchoring ? 100 : (h.app.state.standingsExpanded ? 100 : -80)
    })
  });

  // 1. Clicking set-bid while expanded does NOT collapse standings
  h.click('set-bid', { 'data-p': 0, 'data-v': 2 });
  assert.equal(h.app.state.standingsExpanded, true);

  // 2. Scrolling while standings are still in view (bottom > 60) does NOT collapse or scrollTo
  h.scrollCalls.length = 0;
  h.windowObj.scrollY = 40;
  wrapBottom = 120;
  h.fireScroll();
  assert.equal(h.app.state.standingsExpanded, true);
  assert.equal(h.scrollCalls.length, 0);

  // 3. Scrolling out of view (bottom <= 60) collapses in-place & compensates anchor shift
  h.windowObj.scrollY = 420;
  wrapBottom = -10;
  useNativeAnchoring = false;
  h.fireScroll();
  assert.equal(h.app.state.standingsExpanded, false);
  assert.deepEqual(removedClasses, ['is-expanded']);
  assert.equal(btnAttrs['aria-expanded'], 'false');
  assert.equal(btnAttrs['aria-label'], 'Expand standings');
  assert.equal(h.windowObj.scrollY, 240); // 420 + (-80 - 100)

  // 4. When native CSS scroll anchoring keeps anchor top fixed (shift === 0), do NOT call window.scrollTo
  h.app.state.standingsExpanded = true;
  h.scrollCalls.length = 0;
  h.windowObj.scrollY = 420;
  useNativeAnchoring = true;
  h.fireScroll();
  assert.equal(h.app.state.standingsExpanded, false);
  assert.equal(h.scrollCalls.length, 0);

  // 5. Switching phase tabs collapses expanded standings
  h.app.state.standingsExpanded = true;
  h.click('set-phase', { 'data-phase': 'play' });
  assert.equal(h.app.state.standingsExpanded, false);

  // FE-39: End Game Early button & modal flow
  h.click('show-scorecard');
  assert.match(h.root.innerHTML, /End Game Early \(after R18\)/);
  h.click('prompt-end-early', { 'data-tab': wip.tabName });
  assert.match(h.root.innerHTML, /End game early\?/);
  let resolveEnd;
  let endEarlyCalled = false;
  h.app.Api.call = (method) => {
    if (method === 'endGameEarly') {
      endEarlyCalled = true;
      return new Promise((r) => { resolveEnd = r; });
    }
    return Promise.resolve({ ok: true, game: wip });
  };
  h.click('confirm-end-early');
  assert.equal(endEarlyCalled, true);
  assert.match(h.root.innerHTML, /spinner.*Ending…/);
  const finished = JSON.parse(JSON.stringify(wip));
  finished.rounds = finished.rounds.slice(0, 18);
  finished.totalRounds = 18;
  finished.inProgress = false;
  finished.canEdit = false;
  finished.lockReason = 'completed';
  resolveEnd({ ok: true, game: finished, appData: h.app.state.appData });
  await h.flushMicrotasks();
  assert.equal(h.app.state.view, 'complete');

  // FE-40: Read-only lock UI for completed & other-user games
  const lockedOther = JSON.parse(JSON.stringify(wip));
  lockedOther.createdBy = 'alice@example.com';
  lockedOther.canEdit = false;
  lockedOther.lockReason = 'other_user';
  h.app.Api.call = () => Promise.resolve(lockedOther);
  await h.app.openGame(lockedOther.tabName, 'round');
  assert.equal(h.app.state.gameSubView, 'scorecard');
  assert.match(h.root.innerHTML, /🔒 Scored by alice@example\.com — read-only/);
  assert.doesNotMatch(h.root.innerHTML, /data-action="show-round"/);
  assert.doesNotMatch(h.root.innerHTML, /End Game Early/);
  assert.doesNotMatch(h.root.innerHTML, /Delete Unfinished Game/);
  assert.doesNotMatch(h.root.innerHTML, /data-action="edit-round"/);

  // Completed game stays read-only without showing a lock banner
  h.app.Api.call = () => Promise.resolve(finished);
  await h.app.openGame(finished.tabName, 'round');
  assert.equal(h.app.state.gameSubView, 'scorecard');
  assert.doesNotMatch(h.root.innerHTML, /Completed — read-only/);
  assert.doesNotMatch(h.root.innerHTML, /lock-banner/);
  assert.doesNotMatch(h.root.innerHTML, /data-action="show-round"/);
  assert.doesNotMatch(h.root.innerHTML, /End Game Early/);
  assert.doesNotMatch(h.root.innerHTML, /Delete Unfinished Game/);
  assert.doesNotMatch(h.root.innerHTML, /data-action="edit-round"/);
});
