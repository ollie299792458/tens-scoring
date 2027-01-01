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
    'globalThis.__app = { state, Api, render, refreshAppData, pollLiveUpdates, formatDuration, getStageTimerSpec, tickStageTimers, openGame, startNewGameScreen, selectRound, submitNewGame, getTodayIso, getRoundDirectionArrow, formatRoundDropdownLabel, getReviewLayoutMetrics, getReviewNumberWindow, computePriorTotals, computeCallToWinRange, prefillWonsIfEmpty, syncPlayCountsFromWons, syncSinglePlayCountFromWon, parseImportedGameJson, analyzeImportedGame, createSeedDatabase, buildAppDataFromMockDb, saveRoundDraftLocal, loadRoundDraftLocal, saveNewGameDraftLocal, loadNewGameDraftLocal, saveImportDraftLocal, loadImportDraftLocal, saveSessionLocal, loadSessionLocal, scheduleAutoSave, flushAutoSave };'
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

test('FE-01..FE-03: Home lists 4 sample games newest-first & Leaderboard sorts all 6 pills', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  h.app.state.appData = h.app.buildAppDataFromMockDb(db);
  h.app.state.loading = false;
  h.app.state.view = 'home';
  h.app.render();

  assert.match(h.root.innerHTML, /Recent Games \(4\)/);
  assert.ok(h.root.innerHTML.indexOf('2026-03-01') < h.root.innerHTML.indexOf('2026-02-15'));
  assert.ok(h.root.innerHTML.indexOf('2026-02-15') < h.root.innerHTML.indexOf('2026-01-10'));
  // Home has exactly one New Game button and no top-right .top-cta (both idle & with active game)
  assert.doesNotMatch(h.root.innerHTML, /class="top-cta"/);
  assert.equal((h.root.innerHTML.match(/data-action="go-new-game"/g) || []).length, 1);

  h.app.state.appData.activeGames = [{
    gameId: 'WIP1',
    tabName: 'WIP1',
    format: '10-1-10',
    displayFormat: '',
    scoringSystem: 'Quadratic',
    players: ['Alice', '明'],
    completedRounds: 0,
    totalRounds: 19,
    nextRoundIndex: 0,
    leader: 'N/A',
    winningScore: 0,
    canEdit: true
  }];
  h.app.render();
  assert.doesNotMatch(h.root.innerHTML, /class="top-cta"/);
  assert.equal((h.root.innerHTML.match(/data-action="go-new-game"/g) || []).length, 1);
  // 0 completed rounds -> does NOT show 10-1-10 · Quadratic in hero eyebrow
  assert.doesNotMatch(h.root.innerHTML, /Game in Progress · 10-1-10 · Quadratic/);
  assert.match(h.root.innerHTML, /Game in Progress · Quadratic/);

  // 3 completed rounds (10, 9, 8) -> shows inferred 10-8 · Quadratic
  h.app.state.appData.activeGames[0].displayFormat = '10-8';
  h.app.state.appData.activeGames[0].completedRounds = 3;
  h.app.render();
  assert.match(h.root.innerHTML, /Game in Progress · 10-8 · Quadratic/);
  h.app.state.appData.activeGames = [];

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

  ['Alice', '明', 'Dave', 'Carol', 'Bob'].forEach((n) => h.click('toggle-player', { 'data-name': n }));
  assert.equal(h.app.state.newGame.players.length, 5);
  assert.equal(h.app.state.newGame.maxCards, 10);

  // Adding 6th and 7th auto-clamps maxCards to 8 then 7
  h.click('toggle-player', { 'data-name': 'Frank' });
  assert.equal(h.app.state.newGame.maxCards, 8);
  h.click('toggle-player', { 'data-name': 'Grace' });
  assert.equal(h.app.state.newGame.maxCards, 7);

  // Removing back to 5 raises maxCards back up
  h.click('toggle-player', { 'data-name': 'Grace' });
  h.click('toggle-player', { 'data-name': 'Frank' });
  assert.equal(h.app.state.newGame.maxCards, 10);

  // Comma-separated guest add skips duplicates
  h.input('guest-player-input', 'Alex, Maya, Alice');
  h.click('add-guest');
  assert.deepEqual(Array.from(h.app.state.newGame.players), ['Alice', '明', 'Dave', 'Carol', 'Bob', 'Alex', 'Maya']);
  assert.equal(h.app.state.newGame.maxCards, 7);

  // Seat reorder & format/scoring toggles
  h.click('move-player', { 'data-idx': 1, 'data-dir': -1 });
  assert.equal(h.app.state.newGame.players[0], '明');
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
  const g28 = JSON.parse(JSON.stringify(db.games.find((g) => g.gameId === '20260301')));
  // Blank R1 (10 cards) so we can test full bidding progression
  g28.rounds[0].bids = [null, null, null, null, null];
  g28.rounds[0].wons = [null, null, null, null, null];
  g28.rounds[0].scores = [0, 0, 0, 0, 0];
  g28.inProgress = true;
  g28.canEdit = true;
  g28.lockReason = null;
  h.app.state.currentGame = g28;
  h.app.state.loading = false;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'round';
  h.app.selectRound(0, 'bid', true);
  h.app.render();

  // R1 shows Change 1st lead pill, current points (no bare "—"), and soft-green pre-selected 0s
  assert.match(h.root.innerHTML, /Change 1st lead/);
  assert.doesNotMatch(h.root.innerHTML, /preview-badge[^>]*>—</);
  assert.match(h.root.innerHTML, /10 left to call/);
  assert.doesNotMatch(h.root.innerHTML, /Dealer hook/i);
  assert.equal((h.root.innerHTML.match(/num-btn selected is-preselected" data-action="set-bid" data-p="\d+" data-v="0"/g) || []).length, 5);
  assert.deepEqual(Array.from(h.app.state.draftBids), [0, 0, 0, 0, 0]);
  assert.doesNotMatch(h.root.innerHTML, /hud-calls-line/);
  // Primary CTA enabled right away for an all-zero round
  assert.doesNotMatch(h.root.innerHTML, /data-action="save-bids" disabled/);

  // Enter 2, 2, 2, 2 -> removes is-preselected for those 4; dealer's (p4) "2" gets dashed amber warning
  [0, 1, 2, 3].forEach((p) => h.click('set-bid', { 'data-p': p, 'data-v': 2 }));
  assert.equal((h.root.innerHTML.match(/num-btn selected is-preselected"/g) || []).length, 1);
  assert.match(h.root.innerHTML, /2 left to call/);
  assert.match(h.root.innerHTML, /is-equal-warn" data-action="set-bid" data-p="4" data-v="2"/);
  assert.match(h.root.innerHTML, /hud-calls-line/);

  // Out-of-order bidding: leave a non-dealer (p0) unconfirmed while dealer (p4) & others bid -> warning stays ONLY on dealer (p4)
  h.storage.clear();
  g28.rounds[0].bids = [null, null, null, null, null];
  h.app.selectRound(0, 'bid', true);
  [1, 2, 3, 4].forEach((p) => h.click('set-bid', { 'data-p': p, 'data-v': 2 }));
  assert.doesNotMatch(h.root.innerHTML, /is-equal-warn" data-action="set-bid" data-p="0"/);
  assert.match(h.root.innerHTML, /is-equal-warn" data-action="set-bid" data-p="4" data-v="4"/);

  // Restore 2,2,2,2,0 then tap dealer's equalizing 2 -> EQUAL + inline warning + clean Save anyway override button
  h.storage.clear();
  g28.rounds[0].bids = [null, null, null, null, null];
  h.app.selectRound(0, 'bid', true);
  [0, 1, 2, 3].forEach((p) => h.click('set-bid', { 'data-p': p, 'data-v': 2 }));
  h.click('set-bid', { 'data-p': 4, 'data-v': 2 });
  assert.match(h.root.innerHTML, />EQUAL</);
  assert.match(h.root.innerHTML, /Total called = # tricks/);
  assert.match(h.root.innerHTML, /data-action="save-bids-force">Save anyway</);

  // Override advances IMMEDIATELY to 2. Play in background while saveRound is still in flight
  let resolveBidSave;
  h.app.Api.call = (method) => {
    if (method === 'saveRound') return new Promise((r) => { resolveBidSave = r; });
    return Promise.resolve({ ok: true });
  };
  h.click('save-bids-force');
  assert.equal(h.app.state.phase, 'play'); // synchronous — no wait!
  assert.equal(h.app.state.syncStatus, 'saving');
  assert.deepEqual(Array.from(h.app.state.currentGame.rounds[0].bids), [2, 2, 2, 2, 2]);
  await h.flushMicrotasks();
  resolveBidSave({ ok: true, game: JSON.parse(JSON.stringify(h.app.state.currentGame)) });
  await h.flushMicrotasks();
  assert.equal(h.app.state.syncStatus, 'saved');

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
  assert.equal(impossible.label, 'To win: 10+');
});

// ---------------------------------------------------------------------------
// FE-17..FE-24: 2. Play <-> 3. Score Bidirectional Sync & Overrides
// ---------------------------------------------------------------------------

test('FE-17..FE-24: 2. Play trick cap, Undo, pretty 3. Review cards & bidirectional sync', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  const g = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20260301')));
  g.rounds[0].bids = [2, 2, 1, 2, 1];
  g.rounds[0].wons = [null, null, null, null, null];
  g.rounds[0].scores = [0, 0, 0, 0, 0];
  g.inProgress = true;
  g.canEdit = true;
  g.lockReason = null;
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
  assert.match(h.root.innerHTML, /pill-green">Called 2</);
  assert.doesNotMatch(h.root.innerHTML, /✓ Called/);

  // Reaching 10/10 disables +1 and player cards and blocks over-counting
  for (let i = 0; i < 8; i++) h.click('play-add', { 'data-p': 2 });
  assert.match(h.root.innerHTML, /Tricks 10\/10/);
  assert.match(h.root.innerHTML, /play-add-btn" data-action="play-add" data-p="2" disabled/);
  assert.match(h.root.innerHTML, /play-card-main" data-action="play-add" data-p="2" disabled/);
  h.click('play-add', { 'data-p': 2 }); // blocked by handler guard
  assert.deepEqual(Array.from(h.app.state.playCounts), [2, 0, 8, 0, 0]);

  // Uniform 40x40 square buttons & count boxes across all 3 tabs + aligned Review grids
  assert.match(h.html, /\.num-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fill,\s*40px\)[^}]*gap:\s*4px/);
  assert.match(h.html, /\.play-count-box\s*\{[^}]*width:\s*40px;[^}]*height:\s*40px;/);
  assert.match(h.html, /\.play-step-btn\s*\{[^}]*width:\s*40px;[^}]*height:\s*40px;/);
  assert.match(h.html, /\.play-add-btn\s*\{[^}]*width:\s*40px;[^}]*height:\s*40px;/);
  assert.match(h.html, /\.review-btn-grid\s*\{[^}]*justify-content:\s*start/);
  assert.doesNotMatch(h.html, /\.review-btn-grid\s*\{[^}]*grid-template-columns:\s*repeat\(6/);
  assert.match(h.html, /\.review-overflow-grid\s*\{[^}]*justify-content:\s*start/);
  assert.match(h.html, /\.review-card-row\s*\{[^}]*grid-template-columns:\s*104px 1fr 48px/);
  assert.match(h.html, /\.review-card-left\s*\{[^}]*overflow:\s*hidden/);
  assert.match(h.html, /\.review-sub\s*\{[^}]*flex-wrap:\s*nowrap/);
  assert.doesNotMatch(h.html, /\.review-expanded-grid/);

  // Responsive layout metrics: true 40x40 square buttons, 4px gap, exact grid-aligned offsets
  const norm = (x) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(norm(h.app.getReviewLayoutMetrics(360)), { row1Cols: 4, fullRowCols: 7, btnWidth: 40, gap: 4, row1Start: 90, leftExtra: 2, rightExtra: 1 });
  assert.deepEqual(norm(h.app.getReviewLayoutMetrics(375)), { row1Cols: 4, fullRowCols: 7, btnWidth: 40, gap: 4, row1Start: 90, leftExtra: 2, rightExtra: 1 });
  assert.deepEqual(norm(h.app.getReviewLayoutMetrics(390)), { row1Cols: 5, fullRowCols: 8, btnWidth: 40, gap: 4, row1Start: 90, leftExtra: 2, rightExtra: 1 });
  assert.deepEqual(norm(h.app.getReviewLayoutMetrics(412)), { row1Cols: 5, fullRowCols: 8, btnWidth: 40, gap: 4, row1Start: 90, leftExtra: 2, rightExtra: 1 });
  assert.deepEqual(norm(h.app.getReviewLayoutMetrics(520)), { row1Cols: 6, fullRowCols: 10, btnWidth: 40, gap: 4, row1Start: 112, leftExtra: 2, rightExtra: 2 });

  // Finish Round -> copies playCounts to draftWons with aligned review button grids
  h.click('finish-play-round');
  assert.equal(h.app.state.phase, 'won');
  assert.equal(h.app.state.wonPrefillSource, 'play');
  assert.deepEqual(Array.from(h.app.state.draftWons), [2, 0, 8, 0, 0]);
  assert.doesNotMatch(h.root.innerHTML, /Pre-filled from Play/);
  assert.doesNotMatch(h.root.innerHTML, /✓ Called/); // green tick removed from Review cards
  assert.equal((h.root.innerHTML.match(/class="review-card(?:\s|")/g) || []).length, 5);
  assert.equal((h.root.innerHTML.match(/class="review-btn-grid"/g) || []).length, 5);
  assert.doesNotMatch(h.root.innerHTML, /toggle-review-edit/);
  assert.equal((h.root.innerHTML.match(/data-action="toggle-review-expand"/g) || []).length, 5);
  assert.doesNotMatch(h.root.innerHTML, /is-preselected/); // from Play, not preselected bids
  assert.match(h.root.innerHTML, /Save &amp; Next Round Bidding →/);

  // Window helper edge cases: row1Cols = 6 (default desktop/520) and row1Cols = 4 (phone/390)
  assert.deepEqual(norm(h.app.getReviewNumberWindow(5, 2, false, 6)), { values: [0, 1, 2, 3, 4, 5], isTruncated: false, canCollapse: false });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(10, 0, false, 6)), { values: [0, 1, 2, 3, 4], isTruncated: true, canCollapse: false });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(10, 2, false, 6)), { values: [0, 1, 2, 3, 4], isTruncated: true, canCollapse: false });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(10, 5, false, 6)), { values: [3, 4, 5, 6, 7], isTruncated: true, canCollapse: false });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(10, 9, false, 6)), { values: [6, 7, 8, 9, 10], isTruncated: true, canCollapse: false });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(10, 10, false, 6)), { values: [6, 7, 8, 9, 10], isTruncated: true, canCollapse: false });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(10, 5, true, 6)), { values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], isTruncated: false, canCollapse: true });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(3, 1, false, 4)), { values: [0, 1, 2, 3], isTruncated: false, canCollapse: false });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(5, 0, false, 4)), { values: [0, 1, 2], isTruncated: true, canCollapse: false });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(5, 3, false, 4)), { values: [2, 3, 4], isTruncated: true, canCollapse: false });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(5, 5, false, 4)), { values: [3, 4, 5], isTruncated: true, canCollapse: false });
  assert.deepEqual(norm(h.app.getReviewNumberWindow(8, 4, true, 4)), { values: [0, 1, 2, 3, 4, 5, 6, 7, 8], isTruncated: false, canCollapse: true });

  // Expand p2 at default 520px viewport -> renders [0..4] [▴] on Row 1 (same spot as ···), then [5..10] on Row 2 inside middle column
  h.click('toggle-review-expand', { 'data-p': 2 });
  assert.equal((h.root.innerHTML.match(/class="review-btn-grid"/g) || []).length, 5);
  assert.equal((h.root.innerHTML.match(/class="review-overflow-grid"/g) || []).length, 0);
  assert.equal(h.app.state.reviewExpandedPlayers[2], true);
  assert.match(h.root.innerHTML, /data-action="toggle-review-expand" data-p="2" aria-label="Show fewer numbers">▴</);
  const p2ZeroIdx = h.root.innerHTML.indexOf('data-action="set-won" data-p="2" data-v="0"');
  const p2FourIdx = h.root.innerHTML.indexOf('data-action="set-won" data-p="2" data-v="4"');
  const p2ExpandIdx = h.root.innerHTML.indexOf('data-action="toggle-review-expand" data-p="2"');
  const p2FiveIdx = h.root.innerHTML.indexOf('data-action="set-won" data-p="2" data-v="5"');
  const p2TenIdx = h.root.innerHTML.indexOf('data-action="set-won" data-p="2" data-v="10"');
  assert.ok(p2ZeroIdx < p2FourIdx && p2FourIdx < p2ExpandIdx && p2ExpandIdx < p2FiveIdx && p2FiveIdx < p2TenIdx);
  h.click('set-won', { 'data-p': 2, 'data-v': 1 });
  assert.equal(h.app.state.playCounts[2], 1);
  assert.match(h.root.innerHTML, /Tricks won \(3\) ≠ 10 dealt/);
  assert.match(h.root.innerHTML, /data-action="save-round-force">Save anyway</);

  // Phone viewport (390px): row1Cols=5, fullRowCols=8, btnWidth=40
  h.windowObj.innerWidth = 390;
  // 10-card round expanded: [0,1,2,3,▴] in review-btn-grid (repeat(5,40px)) and [4..10] in review-overflow-grid (repeat(7,40px))
  h.app.render();
  const card10Match = h.root.innerHTML.match(/data-review-p="2"[\s\S]*?<\/div><\/div><\/div>/);
  assert.ok(card10Match);
  assert.match(h.root.innerHTML, /class="review-btn-grid" style="grid-template-columns:repeat\(5,40px\)"/);
  assert.match(h.root.innerHTML, /class="review-overflow-grid" style="grid-template-columns:repeat\(7,40px\);padding-left:46px"/);
  const p2Overflow10 = h.root.innerHTML.slice(
    h.root.innerHTML.indexOf('class="review-overflow-grid" style="grid-template-columns:repeat(7,40px);padding-left:46px"'),
    h.root.innerHTML.indexOf('data-review-p="3"') > -1 ? h.root.innerHTML.indexOf('data-review-p="3"') : undefined
  );
  assert.match(p2Overflow10, /data-p="2" data-v="4"/);
  assert.match(p2Overflow10, /data-p="2" data-v="10"/);
  assert.doesNotMatch(p2Overflow10, /data-p="2" data-v="3"/);

  // 8-card round expanded at 390px: [0,1,2,3,▴] and [4..8] (5 buttons <= 5) stay inside review-btn-grid with NO overflow grid
  const savedCards = g.rounds[0].cards;
  g.rounds[0].cards = 8;
  h.app.render();
  assert.equal((h.root.innerHTML.match(/class="review-overflow-grid"/g) || []).length, 0);
  const p2Card8 = h.root.innerHTML.slice(
    h.root.innerHTML.indexOf('data-review-p="2"'),
    h.root.innerHTML.indexOf('review-card-right', h.root.innerHTML.indexOf('data-review-p="2"'))
  );
  assert.equal((p2Card8.match(/data-action="set-won" data-p="2"/g) || []).length, 9);
  const c8_0 = p2Card8.indexOf('data-v="0"');
  const c8_3 = p2Card8.indexOf('data-v="3"');
  const c8_T = p2Card8.indexOf('aria-label="Show fewer numbers">▴');
  const c8_4 = p2Card8.indexOf('data-v="4"');
  const c8_8 = p2Card8.indexOf('data-v="8"');
  assert.ok(c8_0 < c8_3 && c8_3 < c8_T && c8_T < c8_4 && c8_4 < c8_8);

  // 5-card round at 390px: collapsed shows 4 numbers + ···; expanded keeps [0,1,2,3,▴,4,5] inside review-btn-grid with NO overflow grid
  g.rounds[0].cards = 5;
  h.app.state.reviewExpandedPlayers = {};
  h.app.render();
  assert.equal((h.root.innerHTML.match(/class="review-overflow-grid"/g) || []).length, 0);
  const p0CardCollapsed = h.root.innerHTML.slice(
    h.root.innerHTML.indexOf('data-review-p="0"'),
    h.root.innerHTML.indexOf('review-card-right', h.root.innerHTML.indexOf('data-review-p="0"'))
  );
  assert.equal((p0CardCollapsed.match(/data-action="set-won" data-p="0"/g) || []).length, 4);
  assert.match(p0CardCollapsed, /aria-label="Show all numbers">···</);
  h.click('toggle-review-expand', { 'data-p': 0 });
  assert.equal((h.root.innerHTML.match(/class="review-overflow-grid"/g) || []).length, 0);
  const p0CardExpanded = h.root.innerHTML.slice(
    h.root.innerHTML.indexOf('data-review-p="0"'),
    h.root.innerHTML.indexOf('review-card-right', h.root.innerHTML.indexOf('data-review-p="0"'))
  );
  assert.equal((p0CardExpanded.match(/data-action="set-won" data-p="0"/g) || []).length, 6);
  const e0 = p0CardExpanded.indexOf('data-v="0"');
  const e3 = p0CardExpanded.indexOf('data-v="3"');
  const eT = p0CardExpanded.indexOf('aria-label="Show fewer numbers">▴');
  const e4 = p0CardExpanded.indexOf('data-v="4"');
  const e5 = p0CardExpanded.indexOf('data-v="5"');
  assert.ok(e0 < e3 && e3 < eT && eT < e4 && e4 < e5);

  // Restore 10-card round & default 520px viewport for subsequent checks
  g.rounds[0].cards = savedCards;
  h.windowObj.innerWidth = 520;
  h.app.state.reviewExpandedPlayers = { 2: true };
  h.app.render();

  h.click('toggle-review-expand', { 'data-p': 2 });
  assert.equal((h.root.innerHTML.match(/class="review-btn-grid"/g) || []).length, 5);
  assert.match(h.root.innerHTML, /data-action="toggle-review-expand" data-p="2" aria-label="Show all numbers">···</);

  // Switch back to 2. Play & tap +1 -> updates draftWons too and clears expanded state
  h.click('set-phase', { 'data-phase': 'play' });
  assert.deepEqual(Object.keys(h.app.state.reviewExpandedPlayers), []);
  h.click('play-add', { 'data-p': 1 });
  assert.equal(h.app.state.playCounts[1], 1);
  assert.equal(h.app.state.draftWons[1], 1);

  // Clear resets both draftWons and playCounts; going straight to 3. Review prefills from bids with soft-green is-preselected
  h.click('set-phase', { 'data-phase': 'won' });
  h.click('clear-wons');
  assert.deepEqual(Array.from(h.app.state.draftWons), [null, null, null, null, null]);
  assert.deepEqual(Array.from(h.app.state.playCounts), [0, 0, 0, 0, 0]);
  h.click('set-phase', { 'data-phase': 'bid' });
  h.click('set-phase', { 'data-phase': 'won' });
  assert.equal(h.app.state.wonPrefillSource, 'bids');
  assert.doesNotMatch(h.root.innerHTML, /Pre-filled from bids/);
  assert.equal((h.root.innerHTML.match(/num-btn selected is-preselected is-bid-target" data-action="set-won"/g) || []).length, 5);
  h.click('set-won', { 'data-p': 0, 'data-v': 2 });
  assert.equal((h.root.innerHTML.match(/num-btn selected is-preselected is-bid-target" data-action="set-won"/g) || []).length, 4);
});

// ---------------------------------------------------------------------------
// FE-25..FE-29: Standings Morph, Round Picker, Scorecard, Error/Retry & Restore
// ---------------------------------------------------------------------------

test('FE-25..FE-29: standings no-duplication, round picker, scorecard, retry & session restore', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  h.app.state.appData = h.app.buildAppDataFromMockDb(db);
  const g = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20260301')));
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
  assert.ok(h.app.loadRoundDraftLocal('20260301', 0));

  const fixed = JSON.parse(JSON.stringify(g));
  fixed.rounds[0].bids[0] = 4;
  h.app.Api.call = () => Promise.resolve({ ok: true, game: fixed });
  h.click('retry-sync');
  await h.flushMicrotasks();
  assert.equal(h.app.state.syncStatus, 'saved');
  assert.equal(h.app.loadRoundDraftLocal('20260301', 0), null);

  // Session saved & restorable
  const session = h.app.loadSessionLocal();
  assert.equal(session.view, 'game');
  assert.equal(session.tabName, '20260301');
});

test('FE-28: Paper Sheet Import parses pairs, prose JSON, clamps format & flags warnings', () => {
  const h = createFrontendHarness();
  const known = ['Alice', '明', 'Bob', 'Carol', 'Dave', 'Eve'];

  // Invalid JSON throws clean message
  assert.throws(() => h.app.parseImportedGameJson('no json here', known), /No JSON object found/);

  // Prose-wrapped JSON with pairs + oversized format clamped to 52/6 = 8
  const raw = 'Here is the sheet:\n```json\n' + JSON.stringify({
    date: '2026-03-01',
    format: '10-1-10',
    players: ['alice', '明', 'Bob', 'Carol', 'Dave', 'Eve'],
    firstDealer: 'Eve',
    rounds: [
      { cards: 8, pairs: [[1, 1], [1, 1], [2, 2], [2, 2], [1, 1], [1, 1]] }, // bids sum to 8 (equals cards dealt)
      { cards: 7, pairs: [[1, 1], [1, 0], [1, 1], [1, 1], [1, 1], [1, 1]] }  // wons sum to 6 != 7
    ]
  }) + '\n```\nHope this helps!';

  const draft = h.app.parseImportedGameJson(raw, known);
  assert.equal(draft.format, '8-1-8');
  assert.equal(draft.firstLeadIndex, 0);
  assert.equal(draft.players[1], '明');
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
  ['Alice', '明', 'Dave', 'Carol', 'Bob'].forEach((n) => h.click('toggle-player', { 'data-name': n }));
  h.click('set-first-lead', { 'data-idx': 2 }); // Dave
  assert.equal(h.app.state.newGame.firstLeadIndex, 2);
  assert.equal(h.app.loadNewGameDraftLocal().firstLeadIndex, 2);
  assert.match(h.root.innerHTML, /lead-select-btn active[^>]*data-idx="2"[^>]*>✓ Leads</);

  h.click('move-player', { 'data-idx': 2, 'data-dir': -1 }); // move Dave up to idx 1
  assert.equal(h.app.state.newGame.players[1], 'Dave');
  assert.equal(h.app.state.newGame.firstLeadIndex, 1);

  // Removing player before lead shifts index cleanly
  h.click('toggle-player', { 'data-name': 'Alice' });
  assert.equal(h.app.state.newGame.players[0], 'Dave');
  assert.equal(h.app.state.newGame.firstLeadIndex, 0);

  // 2. Round direction arrows & dropdown label ("8 ↓ to Dave") + grid icon
  const g28 = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20260301')));
  assert.equal(h.app.getRoundDirectionArrow(g28, 0), '↓');  // 10 -> 9
  assert.equal(h.app.getRoundDirectionArrow(g28, 2), '↓');  // 8 -> 7
  assert.equal(h.app.getRoundDirectionArrow(g28, 9), '');   // 1 pivot
  assert.equal(h.app.getRoundDirectionArrow(g28, 10), '↑'); // 2 -> 3
  assert.equal(h.app.getRoundDirectionArrow(g28, 18), '↑'); // 10 (from 9)
  assert.equal(h.app.formatRoundDropdownLabel(g28, 0), '↓ 10 to Alice');
  assert.equal(h.app.formatRoundDropdownLabel(g28, 2), '↓ 8 to Carol');

  const g26 = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20260215'))); // 1-7-1
  assert.equal(h.app.getRoundDirectionArrow(g26, 0), '↑');  // 1 -> 2
  assert.equal(h.app.getRoundDirectionArrow(g26, 6), '');   // 7 peak pivot
  assert.equal(h.app.getRoundDirectionArrow(g26, 7), '↓');  // 6 -> 5

  // 3. Bidding summary line adds each player's call in .sticky-hud
  g28.rounds[0].bids = [null, null, null, null, null];
  g28.rounds[0].wons = [null, null, null, null, null];
  g28.rounds[0].scores = [0, 0, 0, 0, 0];
  g28.inProgress = true;
  g28.canEdit = true;
  g28.lockReason = null;
  h.app.state.currentGame = g28;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'round';
  h.app.selectRound(0, 'bid', true);
  h.app.render();

  assert.match(h.root.innerHTML, /↓ 10 to Alice/);
  assert.match(h.root.innerHTML, /<svg width="14" height="14"/);
  assert.doesNotMatch(h.root.innerHTML, /hud-calls-line/);

  h.click('set-bid', { 'data-p': 0, 'data-v': 3 });
  assert.match(h.root.innerHTML, /hud-calls-line.*Alice.*3/);
  h.click('set-bid', { 'data-p': 1, 'data-v': 2 });
  assert.match(h.root.innerHTML, /hud-calls-line.*Alice.*3.*Bob.*2/);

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
    players: ['Alice', '明'],
    guestInput: '',
    firstLeadIndex: 0,
    direction: 'down-up',
    maxCards: 10,
    scoringSystem: 'Quadratic'
  }));
  h.app.startNewGameScreen();
  assert.equal(h.app.state.newGame.dateStr, h.app.getTodayIso());

  // FE-38: Standings collapse on scroll out-of-view (in-place, anchor-compensated) & on tab change
  const wip = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20260301')));
  wip.rounds[18].bids = [null, null, null, null, null];
  wip.rounds[18].wons = [null, null, null, null, null];
  wip.rounds[18].scores = [0, 0, 0, 0, 0];
  wip.rounds[18].isComplete = false;
  wip.rounds[18].allBidsPresent = false;
  wip.rounds[18].allWonsPresent = false;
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

  // FE-40: Read-only live view for other-user in-progress games & read-only scorecard for completed games
  const lockedOther = JSON.parse(JSON.stringify(wip));
  lockedOther.createdBy = 'alice@example.com';
  lockedOther.canEdit = false;
  lockedOther.lockReason = 'other_user';
  h.app.Api.call = () => Promise.resolve(lockedOther);
  await h.app.openGame(lockedOther.tabName, 'round');
  assert.equal(h.app.state.gameSubView, 'round');
  assert.match(h.root.innerHTML, /🔒 Scored by alice@example\.com — read-only/);
  assert.match(h.root.innerHTML, /class="live-player-card/);
  assert.match(h.root.innerHTML, /data-action="live-refresh"/);
  assert.match(h.root.innerHTML, /data-action="show-scorecard"[^>]*>Scorecard</);
  assert.doesNotMatch(h.root.innerHTML, /data-action="set-bid"/);
  assert.doesNotMatch(h.root.innerHTML, /data-action="set-won"/);
  assert.doesNotMatch(h.root.innerHTML, /data-action="play-add"/);
  assert.doesNotMatch(h.root.innerHTML, /data-action="save-round"/);

  // Toggling to Scorecard shows Live toggle, hides incomplete rounds, sorts Player Stats descending
  h.click('show-scorecard');
  assert.equal(h.app.state.gameSubView, 'scorecard');
  assert.match(h.root.innerHTML, /data-action="show-round"[^>]*>Live</);
  assert.doesNotMatch(h.root.innerHTML, /End Game Early/);
  assert.doesNotMatch(h.root.innerHTML, /Delete Unfinished Game/);
  assert.doesNotMatch(h.root.innerHTML, /data-action="edit-round"/);
  assert.doesNotMatch(h.root.innerHTML, />R19</);
  const statTitles = [...h.root.innerHTML.matchAll(/class="stat-box-title">(\d+)\.\s*[^<]+·\s*(-?\d+)/g)];
  assert.equal(statTitles.length, lockedOther.players.length);
  for (let i = 1; i < statTitles.length; i++) {
    assert.ok(Number(statTitles[i - 1][2]) >= Number(statTitles[i][2]));
  }
  h.click('show-round');
  assert.equal(h.app.state.gameSubView, 'round');
  assert.match(h.root.innerHTML, /class="live-player-card/);

  // Completed game stays read-only on Scorecard without showing a lock banner or Live toggle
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

test('FE-41: save-round advances optimistically in background without clobbering next round & surfaces errors', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  const g = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20260301')));
  g.rounds[0].bids = [2, 2, 2, 2, 1];
  g.rounds[0].wons = [null, null, null, null, null];
  g.rounds[1].bids = [null, null, null, null, null];
  g.rounds[1].wons = [null, null, null, null, null];
  g.inProgress = true;
  g.canEdit = true;
  g.lockReason = null;
  h.app.state.currentGame = g;
  h.app.state.loading = false;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'round';
  h.app.selectRound(0, 'won', true);
  h.app.state.draftWons = [2, 2, 2, 2, 2];
  h.app.render();

  const resolvers = [];
  const rejectors = [];
  h.app.Api.call = (method) => {
    if (method === 'saveRound') {
      return new Promise((resolve, reject) => {
        resolvers.push(resolve);
        rejectors.push(reject);
      });
    }
    return Promise.resolve({ ok: true });
  };

  const staleSnapshot = JSON.parse(JSON.stringify(g));
  staleSnapshot.rounds[1].bids = [null, null, null, null, null];

  // Tap Save & Next Round Bidding -> advances synchronously to R2 before RPC finishes
  h.click('save-round');
  assert.equal(h.app.state.currentRoundIndex, 1);
  assert.equal(h.app.state.phase, 'bid');
  assert.equal(h.app.state.syncStatus, 'saving');
  assert.match(h.root.innerHTML, /Saving…/);

  // Immediately bid on R2 while R1 save is still in flight
  h.click('set-bid', { 'data-p': 0, 'data-v': 3 });
  assert.equal(h.app.state.draftBids[0], 3);

  // R1 resolves with stale R2 data -> MUST NOT clobber R2's in-progress draft
  await h.flushMicrotasks();
  resolvers[0]({ ok: true, game: staleSnapshot });
  await h.flushMicrotasks();
  assert.equal(h.app.state.draftBids[0], 3);

  // Flush R2 save and simulate failure -> surfaces error & Unsaved · Retry even after moving on
  h.app.state.syncStatus = 'dirty';
  const r2Failed = h.app.flushAutoSave(true);
  await h.flushMicrotasks();
  const lastReject = rejectors[rejectors.length - 1];
  if (lastReject) lastReject(new Error('Network down'));
  await r2Failed;
  assert.equal(h.app.state.syncStatus, 'error');
  assert.match(h.root.innerHTML, /Unsaved · Retry/);
});

test('FE-42: blue-to-green progress bar, sorted Player Stats, completed-only scorecard & live background polling', async () => {
  const h = createFrontendHarness();
  assert.match(h.html, /\.play-progress-fill\s*\{[^}]*background:\s*#3b7ddd/);
  assert.match(h.html, /\.play-progress-fill\.done\s*\{[^}]*background:\s*var\(--green-700\)/);

  const db = h.app.createSeedDatabase();
  const liveGame = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20260301')));
  liveGame.inProgress = true;
  liveGame.canEdit = false;
  liveGame.lockReason = 'other_user';
  liveGame.createdBy = 'alice@example.com';
  liveGame.nextRoundIndex = 0;
  liveGame.rounds.forEach((r) => {
    r.isComplete = false;
    r.bids = liveGame.players.map(() => null);
    r.wons = liveGame.players.map(() => null);
    r.scores = liveGame.players.map(() => 0);
  });
  liveGame.totals = {
    scores: liveGame.players.map(() => 0),
    bids: liveGame.players.map(() => 0),
    wons: liveGame.players.map(() => 0)
  };

  // 0 completed rounds scorecard message
  h.app.Api.call = () => Promise.resolve(liveGame);
  await h.app.openGame(liveGame.tabName, 'scorecard');
  assert.match(h.root.innerHTML, /No completed rounds yet\./);

  // Switch to Live view & test background polling auto-advances when following nextRoundIndex
  h.click('show-round');
  assert.equal(h.app.state.currentRoundIndex, 0);

  // Mid-round liveTricks renders Tricks count, blue progress bar, play-count-box & last-trick highlight
  const midRound = JSON.parse(JSON.stringify(liveGame));
  midRound.rounds[0].bids = [2, 1, 2, 1, 2];
  midRound.liveTricks = { roundIndex: 0, counts: [2, 0, 1, 1, 0], lastTrickPlayer: 2 };
  h.app.state.currentGame = midRound;
  h.app.render();
  assert.match(h.root.innerHTML, /Tricks 4\/10/);
  assert.match(h.root.innerHTML, /class="play-progress-fill" style="width:40%"/);
  assert.equal((h.root.innerHTML.match(/class="play-count-box"/g) || []).length, 5);
  assert.match(h.root.innerHTML, /class="live-player-card is-last-trick"/);
  assert.match(h.root.innerHTML, /class="live-player-card is-made"/);
  h.app.state.currentGame = liveGame;
  h.app.render();
  const afterR1 = JSON.parse(JSON.stringify(liveGame));
  afterR1.rounds[0].bids = [2, 1, 2, 1, 2];
  afterR1.rounds[0].wons = [2, 1, 0, 1, 2];
  afterR1.rounds[0].scores = [14, 11, 0, 11, 14];
  afterR1.rounds[0].isComplete = true;
  afterR1.nextRoundIndex = 1;
  afterR1.totals = { scores: [14, 11, 0, 11, 14], bids: [2, 1, 2, 1, 2], wons: [2, 1, 0, 1, 2] };
  h.app.Api.call = () => Promise.resolve(afterR1);
  h.app.pollLiveUpdates(false);
  await h.flushMicrotasks();
  assert.equal(h.app.state.currentRoundIndex, 1);

  // Before R2 bids are made, Live view displays a Next Round Lead highlight card above R1 results and highlights only the leader's number in a soft-gold pill
  assert.match(h.html, /\.score-leader\s*\{[^}]*background:\s*#fef7dc[^}]*border-radius:\s*999px/);
  assert.match(h.root.innerHTML, /Waiting for R2 bids/);
  assert.match(h.root.innerHTML, /Last round: R1/);
  const nextLeadPos = h.root.innerHTML.indexOf('class="next-lead-card"');
  const firstLiveCardPos = h.root.innerHTML.indexOf('class="live-player-card');
  assert.ok(nextLeadPos > -1 && firstLiveCardPos > nextLeadPos);
  assert.match(h.root.innerHTML, /<div class="next-lead-card">[\s\S]*?Up Next · R2[\s\S]*?class="next-lead-name">Bob<\/span>[\s\S]*?class="role-badge role-leads">Leads<\/span>[\s\S]*?Dealer: Alice/);
  assert.match(h.root.innerHTML, /class="live-section-label">Last round · R1 \(10 cards\)<\/div>/);
  assert.match(h.root.innerHTML, /class="live-card-total">→ <span class="score-leader">14<\/span><\/span>/);
  assert.match(h.root.innerHTML, /class="standing-score">14</);
  assert.doesNotMatch(h.root.innerHTML, /class="standing-score score-leader"/);

  // Once a bid is entered in R2, Live view hides the Next Round Lead card and switches from R1 results to R2's bids
  const r2BidStarted = JSON.parse(JSON.stringify(afterR1));
  r2BidStarted.rounds[1].bids = [1, null, null, null, null];
  h.app.state.currentGame = r2BidStarted;
  h.app.render();
  assert.doesNotMatch(h.root.innerHTML, /class="next-lead-card"/);
  assert.doesNotMatch(h.root.innerHTML, /Last round: R1/);
  assert.match(h.root.innerHTML, /Called 1\/9/);
  h.app.state.currentGame = afterR1;
  h.app.render();

  // End-of-play / review liveTricks marks players who called k > 0 and got 0 (unreachable) as red is-miss
  const allTricksDone = JSON.parse(JSON.stringify(afterR1));
  allTricksDone.rounds[1].bids = [3, 0, 2, 1, 2];
  allTricksDone.liveTricks = { roundIndex: 1, counts: [0, 0, 5, 2, 2], lastTrickPlayer: 2 };
  h.app.state.currentGame = allTricksDone;
  h.app.render();
  assert.match(h.root.innerHTML, /class="live-player-card is-miss"[\s\S]*?Alice[\s\S]*?class="ou-pill over">Called 3<\/span>/);

  // Last 5 rounds show "To win" only for the next round's lead on the preview card (not other players), and for trailing players during bidding
  const lateGame = JSON.parse(JSON.stringify(afterR1));
  const lastRi = lateGame.totalRounds - 1;
  lateGame.nextRoundIndex = lastRi;
  lateGame.rounds[lastRi - 1].isComplete = true;
  lateGame.rounds[lastRi].bids = lateGame.players.map(() => null);
  lateGame.rounds[lastRi].wons = lateGame.players.map(() => null);
  lateGame.rounds[lastRi].isComplete = false;
  // In R1 (only scored round), Carol (idx 2) trails with 0 vs leaders at 14
  lateGame.rounds[lastRi].leadIndex = 2;
  h.app.state.currentGame = lateGame;
  h.app.state.currentRoundIndex = lastRi;
  h.app.render();
  assert.match(h.root.innerHTML, /class="next-lead-card"[\s\S]*?to-win-badge/);
  assert.equal((h.root.innerHTML.match(/to-win-badge/g) || []).length, 1);
  assert.doesNotMatch(h.root.innerHTML, /next-lead-towin/);
  lateGame.rounds[lastRi].bids = [1, null, null, null, null];
  h.app.render();
  assert.doesNotMatch(h.root.innerHTML, /class="next-lead-card"/);
  assert.match(h.root.innerHTML, /class="live-card-mid"><span class="to-win-badge/);

  h.app.state.currentGame = afterR1;
  h.app.state.currentRoundIndex = 1;
  h.app.render();

  // Browsing an older round preserves currentRoundIndex when live data advances
  h.app.state.currentRoundIndex = 0;
  const afterR2 = JSON.parse(JSON.stringify(afterR1));
  afterR2.rounds[1].bids = [1, 2, 1, 2, 1];
  afterR2.rounds[1].wons = [1, 2, 1, 2, 1];
  afterR2.rounds[1].isComplete = true;
  afterR2.nextRoundIndex = 2;
  h.app.Api.call = () => Promise.resolve(afterR2);
  h.app.pollLiveUpdates(false);
  await h.flushMicrotasks();
  assert.equal(h.app.state.currentRoundIndex, 0);

  // When game completes during poll, auto-switches to Game Over ('complete') screen
  const doneGame = JSON.parse(JSON.stringify(afterR2));
  doneGame.inProgress = false;
  h.app.Api.call = () => Promise.resolve(doneGame);
  h.app.pollLiveUpdates(false);
  await h.flushMicrotasks();
  assert.equal(h.app.state.view, 'complete');

  // Does NOT poll while user is editing an editable game
  const editable = JSON.parse(JSON.stringify(afterR1));
  editable.canEdit = true;
  editable.lockReason = null;
  h.app.state.currentGame = editable;
  h.app.state.gameSubView = 'round';
  let pollCalls = 0;
  h.app.Api.call = () => { pollCalls += 1; return Promise.resolve(editable); };
  h.app.pollLiveUpdates(false);
  await h.flushMicrotasks();
  assert.equal(pollCalls, 0);
});

test('FE-43: formatDuration, Scorecard/Complete timing summary & Live view round timings', async () => {
  const h = createFrontendHarness();
  assert.equal(h.app.formatDuration(null), '');
  assert.equal(h.app.formatDuration(-5), '');
  assert.equal(h.app.formatDuration(45000), '45s');
  assert.equal(h.app.formatDuration(120000), '2m');
  assert.equal(h.app.formatDuration(151000), '2m 31s');
  assert.equal(h.app.formatDuration(3660000), '1h 1m');
  assert.equal(h.app.formatDuration(7200000), '2h');

  const db = h.app.createSeedDatabase();
  const g = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20260301')));

  // Clean omission when timings is null/empty
  g.timings = null;
  h.app.state.currentGame = g;
  h.app.state.loading = false;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'scorecard';
  h.app.render();
  assert.doesNotMatch(h.root.innerHTML, /class="timing-bar"/);

  // Scorecard displays total + avg/round and per-round duration in matrix Rnd cell
  g.timings = {
    startedAt: '2026-03-01T19:00:00.000Z',
    finishedAt: '2026-03-01T19:48:00.000Z',
    durationMs: 48 * 60 * 1000,
    avgRoundMs: 151000,
    hasTimings: true,
    rounds: {
      0: { bidDurationMs: 45000, playDurationMs: 130000, totalDurationMs: 175000 }
    }
  };
  h.app.render();
  assert.match(h.root.innerHTML, /⏱ 48m total · avg 2m 31s\/round/);
  assert.match(h.root.innerHTML, /R1<span class="cell-sub">10c · 2m 55s<\/span>/);
  // Fixed consistent column widths on Scorecard matrix
  assert.match(h.html, /table\.matrix\s*\{[^}]*table-layout:\s*fixed/);
  assert.match(h.root.innerHTML, /<table class="matrix" style="min-width:356px"><colgroup><col style="width:76px"><col style="width:calc\(\(100% - 76px\) \/ 5\)">/);
  // Cumulative running totals appear in each completed round cell (Alice: R1 14 -> 14, R2 +11 -> 25)
  assert.match(h.root.innerHTML, /<strong>14<\/strong><span class="lead-dot" title="Leads"><\/span><span class="cell-cum">→ 14<\/span><span class="cell-sub">2\/2<\/span>/);
  assert.match(h.root.innerHTML, /<strong>11<\/strong><span class="cell-cum">→ 25<\/span><span class="cell-sub">1\/1<\/span>/);
  assert.doesNotMatch(h.root.innerHTML, /dealer-dot/);

  // Scorecard cell explainer popover next to title
  assert.match(h.root.innerHTML, /data-action="toggle-scorecard-help"[^>]*>\?</);
  assert.doesNotMatch(h.root.innerHTML, /class="scorecard-help-popover"/);
  h.click('toggle-scorecard-help');
  assert.match(h.root.innerHTML, /class="scorecard-help-popover"/);
  assert.match(h.root.innerHTML, /Round score/);
  assert.match(h.root.innerHTML, /Cumulative total/);
  assert.match(h.root.innerHTML, /Tricks called \/ won/);
  assert.match(h.root.innerHTML, /Led the round/);
  h.click('toggle-scorecard-help');
  assert.doesNotMatch(h.root.innerHTML, /class="scorecard-help-popover"/);

  // Complete view displays total duration
  h.app.state.view = 'complete';
  h.app.render();
  assert.match(h.root.innerHTML, /⏱ 48m/);

  // Unified single stage timer helper across Bid, Play, and Completed stages
  const norm = (x) => JSON.parse(JSON.stringify(x));
  const nowMs = Date.now();
  const bidStartIso = new Date(nowMs - 45000).toISOString();
  const bidsSavedIso = new Date(nowMs - 125000).toISOString();
  g.timings = {
    startedAt: bidStartIso,
    finishedAt: null,
    durationMs: null,
    avgRoundMs: 151000,
    hasTimings: true,
    rounds: {
      0: { bidsSavedAt: null, roundSavedAt: null, bidDurationMs: null, playDurationMs: null, totalDurationMs: null }
    }
  };
  assert.equal(norm(h.app.getStageTimerSpec(g, 0)).label, 'Bid');
  assert.ok(norm(h.app.getStageTimerSpec(g, 0)).startMs > 0);

  // Main view (Bid, Play, Review) and Live read-only view show EXACTLY ONE identical stage timer
  g.inProgress = true;
  g.canEdit = true;
  g.lockReason = null;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'round';
  h.app.state.currentRoundIndex = 0;
  for (const ph of ['bid', 'play', 'won']) {
    h.app.state.phase = ph;
    h.app.render();
    assert.equal((h.root.innerHTML.match(/class="timing-pill"/g) || []).length, 1);
    assert.match(h.root.innerHTML, /data-live-timer-label="Bid"/);
  }
  g.canEdit = false;
  g.lockReason = 'other_user';
  h.app.render();
  assert.equal((h.root.innerHTML.match(/class="timing-pill"/g) || []).length, 1);
  assert.match(h.root.innerHTML, /<span class="brand-sub">[^<]*· <span class="timing-pill" data-live-timer-start="\d+" data-live-timer-label="Bid">/);

  // Once bids are saved, stage timer switches to live Play timer
  g.timings.rounds[0].bidsSavedAt = bidsSavedIso;
  assert.equal(norm(h.app.getStageTimerSpec(g, 0)).label, 'Play');
  h.app.render();
  assert.equal((h.root.innerHTML.match(/class="timing-pill"/g) || []).length, 1);
  assert.match(h.root.innerHTML, /data-live-timer-label="Play"/);

  // Completed round shows static Round total (no live ticking attribute)
  g.timings.rounds[0].roundSavedAt = new Date(nowMs).toISOString();
  g.timings.rounds[0].totalDurationMs = 175000;
  assert.deepEqual(norm(h.app.getStageTimerSpec(g, 0)), { label: 'Round', startMs: null, staticMs: 175000 });
  h.app.render();
  assert.equal((h.root.innerHTML.match(/class="timing-pill"/g) || []).length, 1);
  assert.match(h.root.innerHTML, /class="timing-pill">⏱ Round 2m 55s</);
  assert.doesNotMatch(h.root.innerHTML, /data-live-timer-start=/);

  // tickStageTimers updates DOM node textContent in place
  const fakeNode = {
    textContent: '',
    getAttribute: (k) => (k === 'data-live-timer-start' ? String(Date.now() - 62000) : (k === 'data-live-timer-label' ? 'Play' : null))
  };
  const prevQsa = h.windowObj.document.querySelectorAll;
  h.windowObj.document.querySelectorAll = (sel) => (sel === '[data-live-timer-start]' ? [fakeNode] : []);
  h.app.tickStageTimers();
  h.windowObj.document.querySelectorAll = prevQsa;
  assert.equal(fakeNode.textContent, '⏱ Play 1m 2s');
});

test('FE-44: score chart player selection & unified standings card styling', () => {
  const h = createFrontendHarness();

  // Unified single-card standings CSS: card border/bg on .standings-wrap, borderless transparent toggle button, no pill chrome on .standing-item
  const wrapCss = h.html.match(/\.standings-wrap\s*\{[^}]*\}/);
  assert.ok(wrapCss);
  assert.match(wrapCss[0], /background:\s*var\(--surface\)/);
  assert.match(wrapCss[0], /border:\s*1\.5px solid var\(--border\)/);
  const toggleCss = h.html.match(/\.standings-toggle-btn\s*\{[^}]*\}/);
  assert.ok(toggleCss);
  assert.match(toggleCss[0], /border:\s*none/);
  assert.match(toggleCss[0], /background:\s*transparent/);
  const itemCss = h.html.match(/\.standing-item\s*\{[^}]*\}/);
  assert.ok(itemCss);
  assert.doesNotMatch(itemCss[0], /background:/);
  assert.doesNotMatch(itemCss[0], /border:/);
  assert.doesNotMatch(itemCss[0], /border-radius:/);

  // Score chart legend selection highlights selected player line on top and dims others
  const db = h.app.createSeedDatabase();
  const g = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20260301')));
  h.app.state.currentGame = g;
  h.app.state.loading = false;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'scorecard';
  h.app.render();

  assert.equal((h.root.innerHTML.match(/data-action="toggle-chart-player"/g) || []).length, 5);
  assert.doesNotMatch(h.root.innerHTML, /class="legend-item is-selected"/);
  assert.doesNotMatch(h.root.innerHTML, /opacity="0\.18"/);

  // Select player 2 (Carol)
  h.click('toggle-chart-player', { 'data-p': 2 });
  assert.equal(h.app.state.chartSelectedPlayer, 2);
  assert.match(h.root.innerHTML, /class="legend-item is-selected" data-action="toggle-chart-player" data-p="2" aria-pressed="true"/);
  assert.equal((h.root.innerHTML.match(/class="legend-item is-dimmed"/g) || []).length, 4);
  assert.equal((h.root.innerHTML.match(/opacity="0\.18"/g) || []).length >= 4, true);
  assert.match(h.root.innerHTML, /stroke-width="3\.4" opacity="1"/);

  // Selected path appears AFTER dimmed paths (rendered on top in SVG z-order)
  const lastDimmedIdx = h.root.innerHTML.lastIndexOf('stroke-width="1.6" opacity="0.18"');
  const selectedPathIdx = h.root.innerHTML.indexOf('stroke-width="3.4" opacity="1"');
  assert.ok(lastDimmedIdx > -1 && selectedPathIdx > lastDimmedIdx);

  // Clicking the selected player again deselects
  h.click('toggle-chart-player', { 'data-p': 2 });
  assert.equal(h.app.state.chartSelectedPlayer, null);
  assert.doesNotMatch(h.root.innerHTML, /is-selected/);
  assert.doesNotMatch(h.root.innerHTML, /opacity="0\.18"/);

  // Scoreboard Player Stats renders as a vertical list (flex column)
  assert.match(h.html, /\.stat-grid\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/);
});

test('FE-45: final round review skips auto-save so Finish Game shows Game Over screen', async () => {
  const h = createFrontendHarness();
  const db = h.app.createSeedDatabase();
  const g = JSON.parse(JSON.stringify(db.games.find((x) => x.gameId === '20260301')));
  g.inProgress = true;
  g.canEdit = true;
  g.lockReason = null;
  const lastRi = g.totalRounds - 1;
  g.rounds[lastRi].bids = [2, 2, 2, 2, 2];
  g.rounds[lastRi].wons = [null, null, null, null, null];
  g.rounds[lastRi].isComplete = false;
  g.nextRoundIndex = lastRi;

  let saveCalls = 0;
  h.app.Api.call = (method) => {
    if (method === 'saveRound') {
      saveCalls += 1;
      const done = JSON.parse(JSON.stringify(g));
      done.rounds[lastRi].wons = [2, 2, 2, 2, 2];
      done.rounds[lastRi].isComplete = true;
      done.completedRounds = done.totalRounds;
      done.inProgress = false;
      return Promise.resolve({ ok: true, game: done });
    }
    return Promise.resolve({});
  };

  h.app.state.currentGame = g;
  h.app.state.loading = false;
  h.app.state.view = 'game';
  h.app.state.gameSubView = 'round';
  h.app.selectRound(lastRi, 'won', true);
  h.app.state.draftWons = [2, 2, 2, 2, 2];
  h.app.scheduleAutoSave();
  assert.equal(h.app.state.pendingAutoSave, null);
  assert.equal(saveCalls, 0);

  // Clicking Finish Game saves and transitions straight to complete view
  h.click('save-round');
  assert.equal(h.app.state.view, 'complete');
  await h.flushMicrotasks();
  assert.equal(saveCalls, 1);
});
