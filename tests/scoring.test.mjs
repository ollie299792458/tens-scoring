import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const backend = require('../apps-script/Code.gs');

const INDEX_HTML_PATH = path.resolve(import.meta.dirname, '..', 'apps-script', 'Index.html');

function extractIndexScript() {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'Index.html must contain a <script> block');
  return { html, script: m[1] };
}

function createIndexSandbox(script, extraExpose) {
  const storage = new Map();
  const root = { innerHTML: '', className: '' };
  const instrumented = script.replace(
    '// Boot\n  refreshAppData();',
    `globalThis.__testApi = { ${extraExpose} };`
  );
  const sandbox = {
    window: { scrollTo: () => {}, addEventListener: () => {} },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
      get length() { return storage.size; },
      key: (i) => Array.from(storage.keys())[i] ?? null
    },
    document: {
      visibilityState: 'visible',
      getElementById: (id) => (id === 'root' ? root : null),
      addEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => []
    },
    navigator: {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
    console
  };
  sandbox.window.localStorage = sandbox.localStorage;
  sandbox.window.document = sandbox.document;
  vm.runInNewContext(instrumented, sandbox);
  return { api: sandbox.__testApi, storage, root };
}

// ---------------------------------------------------------------------------
// Core Scoring & Scaling
// ---------------------------------------------------------------------------

test('Quadratic scoring formula handles hits, misses, zero bids and negative deltas', () => {
  assert.equal(backend.computeRoundScore(0, 0, 'Quadratic'), 10);
  assert.equal(backend.computeRoundScore(3, 3, 'Quadratic'), 19);
  assert.equal(backend.computeRoundScore(5, 5, 'Quadratic'), 35);
  assert.equal(backend.computeRoundScore(2, 4, 'Quadratic'), 0);  // 4 - 4
  assert.equal(backend.computeRoundScore(3, 2, 'Quadratic'), 1);  // 2 - 1
  assert.equal(backend.computeRoundScore(5, 2, 'Quadratic'), -7); // 2 - 9
  assert.equal(backend.computeRoundScore(0, 2, 'Quadratic'), -2); // 2 - 4
  assert.equal(backend.computeRoundScore('', 2, 'Quadratic'), 0);
  assert.equal(backend.computeRoundScore(2, null, 'Quadratic'), 0);
});

test('getMaxCardsForPlayers, buildCardsSequence & parseFormatToCards scale from 2 to 52 players', () => {
  assert.equal(backend.getMaxCardsForPlayers(2), 10);
  assert.equal(backend.getMaxCardsForPlayers(5), 10);
  assert.equal(backend.getMaxCardsForPlayers(6), 8);
  assert.equal(backend.getMaxCardsForPlayers(7), 7);
  assert.equal(backend.getMaxCardsForPlayers(8), 6);
  assert.equal(backend.getMaxCardsForPlayers(10), 5);
  assert.equal(backend.getMaxCardsForPlayers(13), 4);
  assert.equal(backend.getMaxCardsForPlayers(17), 3);
  assert.equal(backend.getMaxCardsForPlayers(26), 2);
  assert.equal(backend.getMaxCardsForPlayers(27), 1);
  assert.equal(backend.getMaxCardsForPlayers(52), 1);

  assert.deepEqual(backend.buildCardsSequence(3, 'down-up'), { format: '3-1-3', cards: [3, 2, 1, 2, 3], maxCards: 3, direction: 'down-up' });
  assert.deepEqual(backend.buildCardsSequence(3, 'up-down'), { format: '1-3-1', cards: [1, 2, 3, 2, 1], maxCards: 3, direction: 'up-down' });
  assert.deepEqual(backend.buildCardsSequence(1, 'down-up'), { format: '1', cards: [1], maxCards: 1, direction: 'single' });

  assert.deepEqual(backend.parseFormatToCards('1-7-1').cards, [1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1]);
  assert.equal(backend.parseFormatToCards('10-1-10').cards.length, 19);
  assert.deepEqual(backend.parseFormatToCards('1').cards, [1]);
  assert.equal(backend.parseFormatToCards('8-1-8 Linear').cards.length, 15);

  // inferFormatFromCards turning-point inference for partial & complete games
  assert.equal(backend.inferFormatFromCards([]), '');
  assert.equal(backend.inferFormatFromCards([10]), '10');
  assert.equal(backend.inferFormatFromCards([1]), '1');
  assert.equal(backend.inferFormatFromCards([10, 9, 8, 7, 6, 5]), '10-5');
  assert.equal(backend.inferFormatFromCards([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]), '10-1');
  assert.equal(backend.inferFormatFromCards([10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 2, 3, 4, 5]), '10-1-5');
  assert.equal(backend.inferFormatFromCards([10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), '10-1-10');
  assert.equal(backend.inferFormatFromCards([1, 2, 3, 4, 5]), '1-5');
  assert.equal(backend.inferFormatFromCards([1, 2, 3, 4, 5, 6, 7, 6, 5]), '1-7-5');
  assert.equal(backend.inferFormatFromCards([1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1]), '1-7-1');
});

test('Linear scoring, Winner ties, buildUniqueGameId, colIndexToLetter & toSafeNumber_', () => {
  assert.equal(backend.computeRoundScore(0, 0, 'Linear'), 10);
  assert.equal(backend.computeRoundScore(3, 3, 'Linear'), 13);
  assert.equal(backend.computeRoundScore(3, 1, 'Linear'), 1);
  assert.equal(backend.computeRoundScore(0, 2, 'Linear'), 2);

  assert.equal(backend.computeWinner(['Alice', 'Bob'], [100, 120]), 'Bob');
  assert.equal(backend.computeWinner(['Alice', 'Bob'], [120, 120]), 'Draw!');
  assert.equal(backend.computeWinner(['Alice', 'Bob'], [0, 0]), 'N/A');

  assert.equal(backend.buildUniqueGameId('2026-03-01', []), '20260301');
  assert.equal(backend.buildUniqueGameId('2026-03-01', ['20260301']), '20260301-2');
  assert.equal(backend.buildUniqueGameId('2026-03-01', ['20260301', '20260301-2']), '20260301-3');

  assert.equal(backend.colIndexToLetter(1), 'A');
  assert.equal(backend.colIndexToLetter(26), 'Z');
  assert.equal(backend.colIndexToLetter(27), 'AA');
  assert.equal(backend.toSafeNumber_('Err:539', 0), 0);
  assert.equal(backend.toSafeNumber_('#REF!', 0), 0);
  assert.equal(backend.toSafeNumber_('42', 0), 42);
});

// ---------------------------------------------------------------------------
// Index.html Seed, Script Hygiene & Import Parser
// ---------------------------------------------------------------------------

test('Index.html script parses cleanly, respects 1-card exemption & modal click bubbling', () => {
  const { html, script } = extractIndexScript();
  assert.doesNotThrow(() => new vm.Script(script));
  assert.match(html, /if \(cards === 1\) return null;/);
  assert.doesNotMatch(html, /class="modal-sheet"[^>]*stopPropagation/);
  const stripped = script.replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(stripped, /Dealer hook/i);
  assert.doesNotMatch(stripped, />Need\s/);
});

test('Index.html generic sample seed computes consistent totals, Bid Accuracy % & completed-only Leaderboard', () => {
  const { script } = extractIndexScript();
  const { api } = createIndexSandbox(script, 'createSeedDatabase, buildAppDataFromMockDb, recalcGameState');
  const db = api.createSeedDatabase();
  assert.equal(db.games.length, 4);
  assert.deepEqual(Array.from(db.games.map((g) => g.gameId)), ['20260301', '20260215', '20260201', '20260110']);

  const app = api.buildAppDataFromMockDb(db);
  assert.equal(app.games.length, 4);
  assert.equal(app.activeGames.length, 0);

  // Every player's Bid Accuracy % matches raw round counts across all games
  const rawExact = {};
  const rawPlayed = {};
  db.games.forEach((g) => {
    g.rounds.forEach((r) => {
      g.players.forEach((p, idx) => {
        if (r.bids[idx] !== null && r.wons[idx] !== null) {
          rawPlayed[p] = (rawPlayed[p] || 0) + 1;
          if (r.bids[idx] === r.wons[idx]) rawExact[p] = (rawExact[p] || 0) + 1;
        }
      });
    });
  });

  app.leaderboard.forEach((row) => {
    const expectedAcc = rawPlayed[row.player] ? rawExact[row.player] / rawPlayed[row.player] : 0;
    assert.ok(Math.abs(row.bidAccuracy - expectedAcc) < 1e-9, `Accuracy mismatch for ${row.player}`);
  });

  // In-progress games must not skew Leaderboard gamesPlayed/wins/totalScore
  const wip = JSON.parse(JSON.stringify(db.games[0]));
  wip.gameId = 'WIP_TEST';
  wip.tabName = 'WIP_TEST';
  wip.rounds[18].bids = wip.players.map(() => null);
  wip.rounds[18].wons = wip.players.map(() => null);
  db.games.unshift(wip);
  const appWithWip = api.buildAppDataFromMockDb(db);
  assert.equal(appWithWip.activeGames.length, 1);
  const aliceBefore = app.leaderboard.find((p) => p.player === 'Alice');
  const aliceAfter = appWithWip.leaderboard.find((p) => p.player === 'Alice');
  assert.equal(aliceAfter.gamesPlayed, aliceBefore.gamesPlayed);
  assert.equal(aliceAfter.totalScore, aliceBefore.totalScore);
});

test('Index.html buildGeminiPrompt and parseImportedGameJson handle 7P 1-7-1 and legacy firstDealer', () => {
  const { script } = extractIndexScript();
  const { api } = createIndexSandbox(script, 'buildGeminiPrompt, parseImportedGameJson, analyzeImportedGame');
  const known = ['Alice', 'Bob', 'Carol', 'Dave', 'Eve', 'Frank', '明'];
  const prompt = api.buildGeminiPrompt(known);
  assert.match(prompt, /1-7-1/);
  assert.match(prompt, /明/);

  const rawJson = JSON.stringify({
    date: '2026-02-15',
    format: '1-7-1',
    scoringSystem: 'Quadratic',
    players: ['alice', 'Bob', 'Carol', 'Dave', 'Eve', 'Frank', '明'],
    firstDealer: '明', // lead should resolve to index 0 (Alice)
    rounds: [
      { cards: 1, pairs: [[0, 0], [0, 0], [1, 1], [0, 0], [0, 0], [0, 0], [0, 0]] },
      { cards: 2, pairs: [[1, 1], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]] }
    ],
    notes: ['Friendly match']
  });
  const draft = api.parseImportedGameJson(rawJson, known);
  assert.equal(draft.players[0], 'Alice');
  assert.equal(draft.players[6], '明');
  assert.equal(draft.firstLeadIndex, 0);
  assert.equal(draft.format, '1-7-1');
  assert.equal(draft.rounds.length, 13);
  assert.equal(api.analyzeImportedGame(draft).warnings.length, 1); // R1 exempt (1-card), R2 wons=1!=2
});

// ---------------------------------------------------------------------------
// Draft Persistence, Race-Safe Auto-Save & To win Range
// ---------------------------------------------------------------------------

test('Index.html multi-round drafts, New Game/Import persistence, and race-safe debounced auto-save', async () => {
  const { script } = extractIndexScript();
  const { api } = createIndexSandbox(
    script,
    'state, Api, createSeedDatabase, saveRoundDraftLocal, loadRoundDraftLocal, saveNewGameDraftLocal, loadNewGameDraftLocal, saveImportDraftLocal, loadImportDraftLocal, selectRound, scheduleAutoSave, flushAutoSave'
  );
  const db = api.createSeedDatabase();
  const g = JSON.parse(JSON.stringify(db.games[1])); // 7P 1-7-1
  api.state.currentGame = g;
  api.state.currentRoundIndex = 0;
  api.state.draftBids = [1, 0, 0, 0, 0, 0, 0];
  api.state.draftWons = [1, 0, 0, 0, 0, 0, 0];

  const resolvers = [];
  api.Api.call = (method) => {
    if (method === 'saveRound') return new Promise((resolve) => { resolvers.push(resolve); });
    return Promise.resolve({});
  };

  api.scheduleAutoSave();
  assert.ok(api.loadRoundDraftLocal(g.gameId, 0));

  const firstFlush = api.flushAutoSave(true);
  await new Promise((r) => setImmediate(r));
  // While first RPC is in flight, edit again -> new seq
  api.state.draftBids[1] = 2;
  api.scheduleAutoSave();
  const secondFlush = api.flushAutoSave(true);

  resolvers[0]({ ok: true, game: g });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  // Older RPC finishing MUST NOT clear the newer draft
  assert.ok(api.loadRoundDraftLocal(g.gameId, 0));

  resolvers[1]({ ok: true, game: g });
  await Promise.all([firstFlush, secondFlush]);
  assert.equal(api.loadRoundDraftLocal(g.gameId, 0), null);

  // New Game & Import drafts round-trip cleanly
  api.state.newGame.players = ['Alice', 'Bob'];
  api.saveNewGameDraftLocal();
  assert.deepEqual(Array.from(api.loadNewGameDraftLocal().players), ['Alice', 'Bob']);

  api.state.importFlow.rawText = '{"test":true}';
  api.saveImportDraftLocal();
  assert.equal(api.loadImportDraftLocal().rawText, '{"test":true}');
});

test('Phase 3: computeCallToWinRange 5-round fade-in, playCounts persistence & prefillWonsIfEmpty', () => {
  const { script } = extractIndexScript();
  const { api } = createIndexSandbox(
    script,
    'state, createSeedDatabase, computePriorTotals, computeCallToWinRange, saveRoundDraftLocal, loadRoundDraftLocal, prefillWonsIfEmpty, selectRound'
  );
  const db = api.createSeedDatabase();
  const g = JSON.parse(JSON.stringify(db.games[0])); // 5P 10-1-10 (19 rounds)
  api.state.currentGame = g;

  // R14 (6 rounds remaining) -> hidden
  assert.equal(api.computeCallToWinRange(g, 13, 4, [null, null, null, null, null], [100, 90, 80, 70, 50]), null);
  // R15 (5 rounds remaining) -> fade-5
  const r15 = api.computeCallToWinRange(g, 14, 4, [null, null, null, null, null], [100, 90, 80, 70, 50]);
  assert.ok(r15 && r15.roundsLeft === 5);
  // Leader gets null badge
  assert.equal(api.computeCallToWinRange(g, 18, 0, [null, null, null, null, null], [100, 90, 80, 70, 50]), null);
  // Final round: unbid leader assumed 0 (0..10 pts); trailing at 90 needs 11..21 pts to win strictly -> bid 1..4 (Quadratic)
  const r19Unbid = api.computeCallToWinRange(g, 18, 4, [null, null, null, null, null], [100, 90, 80, 70, 90]);
  assert.ok(r19Unbid && r19Unbid.roundsLeft === 1 && r19Unbid.minBid === 1 && r19Unbid.maxBid === 4);

  // playCounts persist inside round draft
  api.saveRoundDraftLocal(g.gameId, 0, [1, 1, 1, 1, 1], [null, null, null, null, null], [2, 1, 0, 0, 0], [0, 1, 0]);
  const loaded = api.loadRoundDraftLocal(g.gameId, 0);
  assert.deepEqual(Array.from(loaded.playCounts), [2, 1, 0, 0, 0]);
  assert.deepEqual(Array.from(loaded.trickHistory), [0, 1, 0]);

  // prefillWonsIfEmpty: from bids when Play = 0; from playCounts when Play > 0; never clobbers manual won edits
  api.state.draftBids = [2, 2, 2, 1, 2];
  api.state.draftWons = [null, null, null, null, null];
  api.state.playCounts = [0, 0, 0, 0, 0];
  assert.equal(api.prefillWonsIfEmpty(false), true);
  assert.equal(api.state.wonPrefillSource, 'bids');
  assert.deepEqual(Array.from(api.state.draftWons), [2, 2, 2, 1, 2]);

  api.state.draftWons = [1, null, null, null, null];
  assert.equal(api.prefillWonsIfEmpty(false), false);

  api.state.playCounts = [3, 2, 2, 1, 2];
  assert.equal(api.prefillWonsIfEmpty(true), true);
  assert.equal(api.state.wonPrefillSource, 'play');
  assert.deepEqual(Array.from(api.state.draftWons), [3, 2, 2, 1, 2]);
});
