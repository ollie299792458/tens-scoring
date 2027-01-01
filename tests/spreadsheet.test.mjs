import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const backend = require('../apps-script/Code.gs');

// ---------------------------------------------------------------------------
// In-memory Google Sheets mock matching the append-only 3-sheet workbook
// ---------------------------------------------------------------------------

class MockRange {
  constructor(sheet, row, col, numRows = 1, numCols = 1) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows;
    this.numCols = numCols;
  }

  _ensure(r, c) {
    while (this.sheet.grid.length < r) this.sheet.grid.push([]);
    const rowArr = this.sheet.grid[r - 1];
    while (rowArr.length < c) {
      rowArr.push({ value: '', formula: '', bg: '#FFFFFF', fg: '#000000', weight: 'normal', numFmt: '', align: '' });
    }
    return rowArr[c - 1];
  }

  getValue() { return this._ensure(this.row, this.col).value; }
  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const row = [];
      for (let c = 0; c < this.numCols; c++) row.push(this._ensure(this.row + r, this.col + c).value);
      out.push(row);
    }
    return out;
  }
  getFormula() { return this._ensure(this.row, this.col).formula; }
  getFormulas() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const row = [];
      for (let c = 0; c < this.numCols; c++) row.push(this._ensure(this.row + r, this.col + c).formula);
      out.push(row);
    }
    return out;
  }
  setValue(v) {
    const cell = this._ensure(this.row, this.col);
    cell.value = v;
    cell.formula = '';
    return this;
  }
  setValues(vals) {
    for (let r = 0; r < vals.length; r++) {
      for (let c = 0; c < vals[r].length; c++) {
        const cell = this._ensure(this.row + r, this.col + c);
        cell.value = vals[r][c];
        cell.formula = '';
      }
    }
    return this;
  }
  setFormula(f) {
    const cell = this._ensure(this.row, this.col);
    cell.formula = f;
    cell.value = f;
    return this;
  }
  setFormulas(fsArr) {
    for (let r = 0; r < fsArr.length; r++) {
      for (let c = 0; c < fsArr[r].length; c++) {
        const cell = this._ensure(this.row + r, this.col + c);
        cell.formula = fsArr[r][c];
        cell.value = fsArr[r][c];
      }
    }
    return this;
  }
  setBackground(bg) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) this._ensure(this.row + r, this.col + c).bg = bg;
    }
    return this;
  }
  getBackground() { return this._ensure(this.row, this.col).bg; }
  setFontColor(fg) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) this._ensure(this.row + r, this.col + c).fg = fg;
    }
    return this;
  }
  setFontWeight(w) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) this._ensure(this.row + r, this.col + c).weight = w;
    }
    return this;
  }
  getFontWeight() { return this._ensure(this.row, this.col).weight; }
  setNumberFormat(fmt) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) this._ensure(this.row + r, this.col + c).numFmt = fmt;
    }
    return this;
  }
  getNumberFormat() { return this._ensure(this.row, this.col).numFmt; }
  setHorizontalAlignment(a) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) this._ensure(this.row + r, this.col + c).align = a;
    }
    return this;
  }
  merge() {
    this.sheet.merges.push({ row: this.row, startCol: this.col, endCol: this.col + this.numCols - 1 });
    return this;
  }
  breakApart() {
    this.sheet.merges = this.sheet.merges.filter(
      (m) => !(m.row === this.row && m.startCol >= this.col && m.startCol <= this.col + this.numCols - 1)
    );
    return this;
  }
}

class MockSheet {
  constructor(name) {
    this.name = name;
    this.grid = [];
    this.merges = [];
  }
  getName() { return this.name; }
  getLastRow() {
    let max = 0;
    for (let r = 0; r < this.grid.length; r++) {
      if (this.grid[r] && this.grid[r].some((c) => c && (c.value !== '' || c.formula !== ''))) max = r + 1;
    }
    return max;
  }
  getLastColumn() {
    let max = 0;
    for (let r = 0; r < this.grid.length; r++) {
      const row = this.grid[r] || [];
      for (let c = 0; c < row.length; c++) {
        if (row[c] && (row[c].value !== '' || row[c].formula !== '') && c + 1 > max) max = c + 1;
      }
    }
    return max;
  }
  getRange(row, col, numRows = 1, numCols = 1) { return new MockRange(this, row, col, numRows, numCols); }
  _inherit(rowIndex) {
    const ref = this.grid[rowIndex - 2] || [];
    return ref.map((c) => ({ value: '', formula: '', bg: c.bg, fg: c.fg, weight: c.weight, numFmt: c.numFmt, align: c.align }));
  }
  insertRowBefore(rowIndex) { this.grid.splice(rowIndex - 1, 0, this._inherit(rowIndex)); }
  insertRowsBefore(rowIndex, count) {
    const rows = Array.from({ length: count }, () => this._inherit(rowIndex));
    this.grid.splice(rowIndex - 1, 0, ...rows);
  }
  insertRowAfter(rowIndex) { this.grid.splice(rowIndex, 0, this._inherit(rowIndex + 1)); }
  deleteRow(rowIndex) { this.grid.splice(rowIndex - 1, 1); }
  deleteRows(rowIndex, count) { this.grid.splice(rowIndex - 1, count); }
}

class MockSpreadsheet {
  constructor(name = 'Tens Workbook', timeZone = 'UTC') {
    this.name = name;
    this.timeZone = timeZone;
    this.sheets = [];
  }
  getName() { return this.name; }
  getSpreadsheetTimeZone() { return this.timeZone; }
  getSheets() { return this.sheets.slice(); }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }
  addSheet(name) {
    const s = new MockSheet(name);
    this.sheets.push(s);
    return s;
  }
  insertSheet(name) {
    return this.getSheetByName(name) || this.addSheet(name);
  }
}

const FULL_COL_H1 =
  '=ARRAYFORMULA(IF(ROW(A:A)=1, "score", IF((A:A="")+(E:E="")+(F:F=""), "", ' +
  'IF(VLOOKUP(TO_TEXT(A:A), {ARRAYFORMULA(TO_TEXT(Games!A:A)), Games!C:C}, 2, FALSE)="Linear", ' +
  'IF(E:E=F:F, 10+E:E, F:F), ' +
  'IF(E:E=F:F, 10+E:E^2, F:F-(F:F-E:E)^2)))))';

function createWorkbook({ includeSummary = true, h1Formula = FULL_COL_H1 } = {}) {
  const ss = new MockSpreadsheet('Tens Scores');
  if (includeSummary) {
    const summary = ss.addSheet('Summary');
    summary.getRange(2, 2).setValue('Tens (Contract Whist) — Career Summary').setBackground('#316A41');
    summary.getRange(2, 2, 1, 18).merge();
    summary.getRange(4, 2).setValue('Player Career Leaderboard').setBackground('#D1E7D3');
    summary.getRange(4, 2, 1, 9).merge();
    ['Player', 'Games Played', 'Wins', 'Win Rate', 'Average Score', 'Highest Score', 'Lowest Score', 'Total Score', 'Bid Accuracy %']
      .forEach((h, i) => summary.getRange(5, 2 + i).setValue(h).setBackground('#316A41').setFontColor('#FFFFFF').setFontWeight('bold'));
    ['Dave', '明', 'Alice', 'Carol', 'Bob', 'Eve', 'Frank', 'Grace', 'Player9', 'Player10', 'Player11']
      .forEach((p, idx) => summary.getRange(6 + idx, 2).setValue(p));
    summary.getRange(19, 2).setValue('Game Log').setBackground('#D1E7D3');
    summary.getRange(19, 2, 1, 18).merge();
    ['Date', 'Game ID', 'Format', 'Scoring', 'Status', 'Winner', 'Winning Score',
      'Alice', '明', 'Bob', 'Carol', 'Dave', 'Eve', 'Frank', 'Grace', 'Frank', 'Player10', 'Grace']
      .forEach((h, i) => summary.getRange(20, 2 + i).setValue(h).setBackground('#316A41').setFontColor('#FFFFFF').setFontWeight('bold'));
    for (let r = 21; r <= 30; r++) {
      summary.getRange(r, 7).setFormula(`=IF(C${r}="", "", "N/A")`);
      summary.getRange(r, 8).setFormula(`=IF(C${r}="", "", 0)`);
    }
  }

  const games = ss.addSheet('Games');
  games.getRange(1, 1, 1, 7)
    .setValues([['game_id', 'date', 'scoring_system', 'format', 'player_count', 'rounds', 'notes']])
    .setBackground('#316A41').setFontColor('#FFFFFF').setFontWeight('bold');

  const scores = ss.addSheet('Scores');
  scores.getRange(1, 1, 1, 7)
    .setValues([['game_id', 'round_index', 'cards', 'player', 'bid', 'won', 'lead']])
    .setBackground('#316A41').setFontColor('#FFFFFF').setFontWeight('bold');
  if (h1Formula !== null) {
    scores.getRange(1, 8).setFormula(h1Formula);
  }

  globalThis.SpreadsheetApp = { getActiveSpreadsheet: () => ss, flush: () => {} };
  globalThis.LockService = { getDocumentLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) };
  return { ss, summary: ss.getSheetByName('Summary'), games, scores };
}

function seedCompletedGame(games, scores, gameId, dateStr, players, rounds, scoring = 'Quadratic', format = '1-2-1', firstLead = 0) {
  const gRow = Math.max(2, games.getLastRow() + 1);
  games.getRange(gRow, 1, 1, 7).setValues([[gameId, dateStr, scoring, format, players.length, rounds.length, '']]);
  games.getRange(gRow, 1).setNumberFormat('@');
  const sRows = [];
  rounds.forEach((r, ri) => {
    players.forEach((p, pi) => {
      sRows.push([gameId, ri + 1, r.cards, p, r.bids[pi], r.wons[pi], pi === ((firstLead + ri) % players.length) ? 1 : 0, '']);
    });
  });
  const sRow = Math.max(2, scores.getLastRow() + 1);
  scores.getRange(sRow, 1, sRows.length, 8).setValues(sRows);
  scores.getRange(sRow, 1, sRows.length, 1).setNumberFormat('@');
}

// ---------------------------------------------------------------------------
// SS-01..SS-06: Append-Only Schema & Scores!H1 Formula Safety
// ---------------------------------------------------------------------------

test('SS-01..SS-06: sequential creates append at bottom, format @, plain styles & preserve H1', () => {
  const { summary, games, scores } = createWorkbook();
  const snapSummary = (s) => {
    const out = [];
    for (let r = 0; r < s.grid.length; r++) {
      const row = s.grid[r] || [];
      for (let c = 0; c < row.length; c++) {
        if (row[c] && (row[c].value !== '' || row[c].formula !== '')) {
          out.push(`${r + 1},${c + 1}:${row[c].value}|${row[c].formula}`);
        }
      }
    }
    return JSON.stringify({ cells: out, merges: s.merges });
  };
  const summaryBefore = snapSummary(summary);

  const g1 = backend.createGame({ dateStr: '2026-12-29', players: ['Alice', '明', 'Dave'], maxCards: 2, direction: 'down-up', scoringSystem: 'Quadratic' });
  const g2 = backend.createGame({ dateStr: '2026-12-29', players: ['Alice', '明'], maxCards: 1, scoringSystem: 'Linear' });
  const g3 = backend.createGame({ dateStr: '2026-12-29', players: ['Alice', '明', 'Carol'], maxCards: 1, scoringSystem: 'Quadratic' });

  assert.deepEqual([g1.gameId, g2.gameId, g3.gameId], ['20261229', '20261229-2', '20261229-3']);
  assert.equal(games.getLastRow(), 4); // header + 3 rows
  assert.deepEqual(games.getRange(2, 1, 3, 1).getValues().map((r) => r[0]), ['20261229', '20261229-2', '20261229-3']);
  assert.equal(games.getRange(2, 1).getNumberFormat(), '@');
  assert.equal(games.getRange(4, 1).getNumberFormat(), '@');
  assert.equal(games.getRange(2, 1).getBackground(), '#FFFFFF');
  assert.equal(games.getRange(2, 1).getFontWeight(), 'normal');

  // 3*3 + 2*1 + 3*1 = 14 score rows appended (rows 2..15), col H empty across all
  assert.equal(scores.getLastRow(), 15);
  assert.equal(scores.getRange(2, 4).getValue(), 'Alice');
  assert.equal(scores.getRange(3, 4).getValue(), '明');
  assert.equal(scores.getRange(2, 1).getNumberFormat(), '@');
  assert.equal(scores.getRange(15, 1).getNumberFormat(), '@');
  for (let r = 2; r <= 15; r++) {
    assert.equal(scores.getRange(r, 8).getValue(), '', `Scores!H${r} must stay empty`);
    assert.equal(scores.getRange(r, 1).getBackground(), '#FFFFFF');
  }

  // H1 untouched & Summary untouched
  assert.equal(scores.getRange(1, 8).getFormula(), FULL_COL_H1);
  assert.equal(snapSummary(summary), summaryBefore);
});

test('SS-04..SS-05: H1 custom ARRAYFORMULA preserved; blank or broken H1 repaired', () => {
  // Custom valid ARRAYFORMULA must NEVER be overwritten
  const customFormula = '=ARRAYFORMULA(IF(ROW(A:A)=1,"score","custom"))';
  const wbCustom = createWorkbook({ h1Formula: customFormula });
  backend.createGame({ dateStr: '2026-12-29', players: ['Alice', '明'], maxCards: 1 });
  assert.equal(wbCustom.scores.getRange(1, 8).getFormula(), customFormula);

  // Blank H1 repaired
  const wbBlank = createWorkbook({ h1Formula: null });
  backend.createGame({ dateStr: '2026-12-29', players: ['Alice', '明'], maxCards: 1 });
  assert.equal(wbBlank.scores.getRange(1, 8).getFormula(), backend.SCORES_HEADER_FORMULA);
  assert.equal(wbBlank.scores.getRange(1, 8).getBackground(), '#316A41');
  assert.equal(wbBlank.scores.getRange(1, 8).getFontWeight(), 'bold');

  // Non-ARRAYFORMULA string repaired
  const wbBroken = createWorkbook({ h1Formula: '=SUM(A1:A2)' });
  backend.createGame({ dateStr: '2026-12-29', players: ['Alice', '明'], maxCards: 1 });
  assert.equal(wbBroken.scores.getRange(1, 8).getFormula(), backend.SCORES_HEADER_FORMULA);
});

// ---------------------------------------------------------------------------
// SS-07..SS-11: Summary Auto-Sync, Multiple New Players & Missing Summary
// ---------------------------------------------------------------------------

test('SS-08..SS-11: multiple new players extend Summary cleanly & missing Summary falls back gracefully', () => {
  const { summary } = createWorkbook();

  backend.createGame({
    dateStr: '2026-12-29',
    players: ['Alice', 'Maya', 'Sam'],
    maxCards: 2,
    direction: 'up-down'
  });

  // Maya & Sam inserted after row 16 -> rows 17 & 18; Game Log header shifts 20 -> 22
  assert.equal(summary.getRange(17, 2).getValue(), 'Maya');
  assert.equal(summary.getRange(18, 2).getValue(), 'Sam');
  assert.equal(summary.getRange(22, 20).getValue(), 'Maya'); // col T
  assert.equal(summary.getRange(22, 21).getValue(), 'Sam');  // col U
  assert.equal(summary.getRange(23, 20).getNumberFormat(), '#,##0');
  assert.match(summary.getRange(23, 21).getFormula(), /SUMIFS/);
  assert.equal(summary.merges.filter((m) => m.row === 2 && m.endCol === 21).length, 1);
  assert.equal(summary.merges.filter((m) => m.row === 21 && m.endCol === 21).length, 1);
  assert.match(summary.getRange(23, 7).getFormula(), /\$I\$22:\$U\$22/);
  assert.match(summary.getRange(23, 8).getFormula(), /MAX\(I23:U23\)/);
  assert.match(summary.getRange(6, 3).getFormula(), /\$F\$23:\$F="Complete"/);
  assert.match(summary.getRange(18, 10).getFormula(), /COUNTIFS/);

  // Backfill test: player exists in Game Log header but missing from Leaderboard
  summary.getRange(22, 22).setValue('Ghost');
  backend.createGame({ dateStr: '2026-12-30', players: ['Alice', 'Ghost'], maxCards: 1 });
  assert.equal(summary.getRange(19, 2).getValue(), 'Ghost');
  assert.equal(summary.getRange(23, 23).getValue(), ''); // no duplicate col W created

  // Missing Summary sheet still works cleanly
  createWorkbook({ includeSummary: false });
  const res = backend.createGame({ dateStr: '2026-12-30', players: ['Alice', 'Zoe'], maxCards: 1 });
  assert.equal(res.gameId, '20261230');
  assert.equal(backend.getAppData().games.length, 1);
  assert.equal(backend.deleteGame('20261230').ok, true);
});

// ---------------------------------------------------------------------------
// SS-12..SS-18: Reads, Completed-Only LB, Ties, Errors & Interleaved Rows
// ---------------------------------------------------------------------------

test('SS-12..SS-15: newest-first, completed-only LB vs accuracy, Draw!/N/A & formula error resilience', () => {
  const { games, scores } = createWorkbook();
  seedCompletedGame(games, scores, '20261220', '2026-12-20', ['Alice', 'Dave'], [
    { cards: 1, bids: [0, 0], wons: [0, 0] } // Draw! 10-10
  ], 'Quadratic', '1', 0);
  seedCompletedGame(games, scores, '20261221', '2026-12-21', ['Alice', 'Dave'], [
    { cards: 1, bids: [1, 0], wons: [1, 0] } // Alice 11, Dave 10
  ], 'Quadratic', '1', 0);

  // Inject formula errors into Scores!H
  scores.getRange(2, 8).setValue('Err:539');
  scores.getRange(3, 8).setValue('#REF!');
  scores.getRange(4, 8).setValue('#N/A');
  scores.getRange(5, 8).setValue('#VALUE!');

  // Create an unfinished 2-round game and score only round 1 (Dave misses, Alice hits)
  const wip = backend.createGame({ dateStr: '2026-12-22', players: ['Alice', 'Dave'], maxCards: 2, direction: 'down-up' });
  backend.saveRound({ gameId: wip.gameId, roundIndex: 0, bids: [1, 2], wons: [1, 0] }); // Alice +11 (1/1), Dave -4 (0/1)

  const app = backend.getAppData();
  assert.deepEqual(app.games.map((g) => g.gameId), ['20261222', '20261221', '20261220']);
  assert.equal(app.games[2].winner, 'Draw!');
  assert.equal(app.games[1].winner, 'Alice');

  const alice = app.leaderboard.find((p) => p.player === 'Alice');
  const dave = app.leaderboard.find((p) => p.player === 'Dave');
  // Completed games only: 20261220 (Draw: 10/10) + 20261221 (11/10)
  assert.equal(alice.gamesPlayed, 2);
  assert.equal(alice.wins, 1); // Draw awards 0 wins
  assert.equal(alice.totalScore, 21);
  assert.equal(dave.gamesPlayed, 2);
  assert.equal(dave.wins, 0);
  assert.equal(dave.lowScore, 10); // -4 from unfinished game excluded!
  // Bid Accuracy includes scored rounds across ALL games (incl. unfinished)
  assert.equal(alice.bidAccuracy, 1); // 3/3
  assert.equal((dave.bidAccuracy * 100).toFixed(1), '66.7'); // 2/3
});

test('SS-16..SS-18: partial/out-of-order saves, interleaved non-contiguous rows, lead rotation & notes', () => {
  const { games, scores } = createWorkbook();
  // Create two games with interleaved rows manually to test non-contiguous code paths
  games.getRange(2, 1, 2, 7).setValues([
    ['G_A', '2026-12-20', 'Quadratic', '1-2-1', 2, 3, ''],
    ['G_B', '2026-12-21', 'Quadratic', '1', 2, 1, '']
  ]);
  scores.getRange(2, 1, 7, 8).setValues([
    ['G_A', 1, 1, 'Alice', '', '', 1, ''],
    ['G_B', 1, 1, 'Alice', 0, 0, 1, ''],
    ['G_A', 1, 1, '明', '', '', 0, ''],
    ['G_A', 2, 2, 'Alice', '', '', 0, ''],
    ['G_A', 2, 2, '明', '', '', 1, ''],
    ['G_A', 3, 1, 'Alice', '', '', 1, ''],
    ['G_A', 3, 1, '明', '', '', 0, '']
  ]);

  // Partial save (bids only) on round 3 first (out-of-order), then wons on round 3
  backend.saveRound({ gameId: 'G_A', roundIndex: 2, bids: [1, 0], wons: ['', ''] });
  let ga = backend.getGame('G_A');
  assert.deepEqual(ga.rounds[2].bids, [1, 0]);
  assert.deepEqual(ga.rounds[2].wons, [null, null]);
  assert.equal(scores.getRange(3, 5).getValue(), 0); // G_B untouched

  backend.saveRound({ gameId: 'G_A', roundIndex: 2, bids: [1, 0], wons: [1, 0] });
  ga = backend.getGame('G_A');
  assert.deepEqual(ga.rounds[2].scores, [11, 10]);

  // Non-contiguous lead rotation via legacy alias updateFirstDealer
  backend.updateFirstDealer({ gameId: 'G_A', firstDealerIndex: 0 }); // lead becomes index 1 (明)
  ga = backend.getGame('G_A');
  assert.equal(ga.firstLeadIndex, 1);
  assert.equal(ga.rounds[0].leadIndex, 1);
  assert.equal(ga.rounds[1].leadIndex, 0);
  assert.equal(scores.getRange(3, 7).getValue(), 1); // G_B lead untouched

  // addGameNote does not double-prefix "- "
  backend.addGameNote({ gameId: 'G_A', note: 'First note' });
  const noted = backend.addGameNote({ gameId: 'G_A', note: '- Already prefixed' });
  assert.deepEqual(noted.game.notes, ['- First note', '- Already prefixed']);

  // Fragmented delete removes ONLY G_A rows, leaves G_B intact
  const del = backend.deleteGame('G_A');
  assert.equal(del.ok, true);
  assert.equal(games.getLastRow(), 2);
  assert.equal(games.getRange(2, 1).getValue(), 'G_B');
  assert.equal(scores.getLastRow(), 2);
  assert.equal(scores.getRange(2, 1).getValue(), 'G_B');
});

// ---------------------------------------------------------------------------
// SS-06 & SS-19..SS-22: importGame Inference, Validation Guards & Scaling
// ---------------------------------------------------------------------------

test('SS-19..SS-22: importGame inference, validation guards & 2P/6P/27P/52P scaling', () => {
  createWorkbook();

  // Auto-infer up-down format & legacy firstDealerIndex
  const imp = backend.importGame({
    dateStr: '2026-03-01',
    players: ['Alice', '明', 'Dave'],
    firstDealerIndex: 2, // lead = 0 (Alice)
    scoringSystem: 'Linear',
    rounds: [
      { cards: 1, bids: [0, 0, 1], wons: [0, 0, 1] },
      { cards: 2, bids: [1, 1, 0], wons: [1, 0, 1] },
      { cards: 1, bids: [0, 0, 0], wons: [0, 0, 0] }
    ],
    notes: ['- Already dashed', 'Second note']
  });
  assert.equal(imp.game.format, '1-2-1');
  assert.equal(imp.game.scoringSystem, 'Linear');
  assert.equal(imp.game.firstLeadIndex, 0);
  assert.deepEqual(imp.game.totals.scores, [31, 20, 22]);
  assert.deepEqual(imp.game.notes, ['- Already dashed', '- Second note']);

  // Validation guards
  assert.throws(() => backend.createGame({ dateStr: '2026-02-30', players: ['A', 'B'] }), /Invalid calendar date/);
  assert.throws(() => backend.createGame({ dateStr: '2026/12/28', players: ['A', 'B'] }), /Invalid date format/);
  assert.throws(() => backend.createGame({ dateStr: '', players: ['A', 'B'] }), /Invalid date format/);
  assert.throws(() => backend.createGame({ dateStr: '2026-12-29', players: ['Solo'] }), /2 to 52/);
  assert.throws(() => backend.createGame({ dateStr: '2026-12-29', players: Array.from({ length: 53 }, (_, i) => `P${i}`) }), /2 to 52/);
  assert.throws(() => backend.createGame({ dateStr: '2026-12-29', players: ['A', 'A'] }), /Duplicate player/);
  assert.equal(backend.createGame({ dateStr: '2026-12-29', players: ['A', 'B', 'C', 'D', 'E', 'F'], maxCards: 9 }).game.format, '8-1-8');
  assert.throws(() => backend.createGame({ dateStr: '2026-12-29', players: ['A', 'B', 'C', 'D', 'E', 'F'], format: '9-1-9' }), /max cards per round is 8/);
  assert.throws(() => backend.importGame({ dateStr: '2026-12-29', players: ['A', 'B'], format: '1', rounds: [{ cards: 1 }, { cards: 1 }] }), /at most 1 rounds/);
  assert.throws(() => backend.addGameNote({ gameId: '20260301', note: '   ' }), /cannot be empty/);
  assert.throws(() => backend.deleteGame('Summary'), /system sheet/i);
  assert.throws(() => backend.deleteGame('Games'), /system sheet/i);
  assert.throws(() => backend.deleteGame('Scores'), /system sheet/i);
  assert.throws(() => backend.deleteGame('20260301'), /Completed games cannot be deleted/);
  assert.throws(() => backend.deleteGame('MISSING'), /Game not found/);
  assert.throws(() => backend.getGame('MISSING'), /Game not found/);

  // Scaling check: 2P (10-1-10 = 19R), 6P (8-1-8 = 15R), 27P (1 = 1R), 52P (1 = 1R)
  const c2 = backend.createGame({ dateStr: '2026-12-29', players: ['A', 'B'] });
  const c6 = backend.createGame({ dateStr: '2026-12-29', players: ['A', 'B', 'C', 'D', 'E', 'F'] });
  const c27 = backend.createGame({ dateStr: '2026-12-29', players: Array.from({ length: 27 }, (_, i) => `Q${i}`) });
  const c52 = backend.createGame({ dateStr: '2026-12-29', players: Array.from({ length: 52 }, (_, i) => `R${i}`) });
  assert.equal(c2.game.format, '10-1-10');
  assert.equal(c2.game.totalRounds, 19);
  assert.equal(c6.game.format, '8-1-8');
  assert.equal(c6.game.totalRounds, 15);
  assert.equal(c27.game.format, '1');
  assert.equal(c27.game.totalRounds, 1);
  assert.equal(c52.game.format, '1');
  assert.equal(c52.game.totalRounds, 1);
});

// ---------------------------------------------------------------------------
// SS-23..SS-25: Timezone Date Fix, endGameEarly & Multi-Account Locking
// ---------------------------------------------------------------------------

test('SS-23: formatDateValue_ respects spreadsheet timezone via Utilities.formatDate', () => {
  const prevUtilities = globalThis.Utilities;
  globalThis.Utilities = {
    formatDate: (dateObj, tz, fmt) => {
      assert.equal(fmt, 'yyyy-MM-dd');
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(dateObj);
      const get = (type) => parts.find((p) => p.type === type).value;
      return `${get('year')}-${get('month')}-${get('day')}`;
    }
  };
  try {
    // 2026-12-30T23:00:00Z is 2026-12-31 00:00 in Europe/London(+1)/Europe/Paris or 2026-12-31 07:00 in Asia/Shanghai
    const localMidnightUtc = new Date('2026-12-30T16:00:00Z');
    assert.equal(backend.formatDateValue_(localMidnightUtc, '', 'Asia/Shanghai'), '2026-12-31');
    assert.equal(backend.formatDateValue_(localMidnightUtc, '', 'UTC'), '2026-12-30');
    assert.equal(backend.formatDateValue_('2026-12-31', '', 'Asia/Shanghai'), '2026-12-31');

    const { ss, games, scores } = createWorkbook();
    ss.timeZone = 'Asia/Shanghai';
    games.getRange(2, 1, 1, 7).setValues([['20261231', localMidnightUtc, 'Quadratic', '1', 2, 1, '']]);
    scores.getRange(2, 1, 2, 8).setValues([
      ['20261231', 1, 1, 'Alice', 1, 1, 1, ''],
      ['20261231', 1, 1, '明', 0, 0, 0, '']
    ]);
    assert.equal(backend.getGame('20261231').dateStr, '2026-12-31');
    assert.equal(backend.getAppData().games[0].dateStr, '2026-12-31');
  } finally {
    if (prevUtilities === undefined) delete globalThis.Utilities;
    else globalThis.Utilities = prevUtilities;
  }
});

test('SS-24: endGameEarly trims incomplete rows, updates Games!F & notes, and rejects invalid states', () => {
  const { games, scores } = createWorkbook();
  const created = backend.createGame({
    dateStr: '2026-12-31',
    players: ['Alice', '明', 'Dave'],
    maxCards: 2, // 2-1-2 = 3 rounds
    direction: 'down-up'
  });
  const gid = created.gameId;
  // 0 completed rounds -> displayFormat is ''
  assert.equal(created.game.displayFormat, '');
  // Reject ending early with 0 completed rounds
  assert.throws(() => backend.endGameEarly({ gameId: gid }), /at least 1 round/i);

  // Complete R1 & R2, leave R3 unplayed (with partial bids on R3)
  backend.saveRound({ gameId: gid, roundIndex: 0, bids: [1, 1, 0], wons: [1, 0, 1] });
  backend.saveRound({ gameId: gid, roundIndex: 1, bids: [0, 0, 0], wons: [0, 0, 0] });
  backend.saveRound({ gameId: gid, roundIndex: 2, bids: [1, 0, 0], wons: ['', ''] });

  assert.equal(backend.getGame(gid).displayFormat, '2-1');
  assert.equal(scores.getLastRow(), 10); // header + 3*3 rows
  const res = backend.endGameEarly({ gameId: gid });
  assert.equal(res.ok, true);
  assert.equal(res.game.inProgress, false);
  assert.equal(res.game.completedRounds, 2);
  assert.equal(res.game.totalRounds, 2);
  assert.equal(res.game.format, '2-1');
  assert.equal(res.game.displayFormat, '2-1');
  assert.equal(res.game.canEdit, false);
  assert.equal(res.game.lockReason, 'completed');
  assert.equal(scores.getLastRow(), 7); // header + 2*3 rows
  assert.equal(games.getRange(2, 4).getValue(), '2-1');
  assert.equal(games.getRange(2, 4).getNumberFormat(), '@');
  assert.equal(games.getRange(2, 6).getValue(), 2);
  assert.match(games.getRange(2, 7).getValue(), /- Ended early after R2 of 3/);

  // Completed game cannot be ended early again
  assert.throws(() => backend.endGameEarly({ gameId: gid }), /already complete/i);

  // Interleaved non-contiguous rows: endGameEarly removes only target game's incomplete rows
  games.getRange(3, 1, 2, 8).setValues([
    ['EE_A', '2026-12-31', 'Quadratic', '2-1-2', 2, 3, '', ''],
    ['EE_B', '2026-12-31', 'Quadratic', '1', 2, 1, '', '']
  ]);
  const sStart = scores.getLastRow() + 1;
  scores.getRange(sStart, 1, 8, 8).setValues([
    ['EE_A', 1, 2, 'Alice', 1, 1, 1, ''],
    ['EE_B', 1, 1, 'Alice', 0, 0, 1, ''],
    ['EE_A', 1, 2, '明', 0, 1, 0, ''],
    ['EE_A', 2, 1, 'Alice', 1, '', 0, ''],
    ['EE_B', 1, 1, '明', 0, 0, 0, ''],
    ['EE_A', 2, 1, '明', '', '', 1, ''],
    ['EE_A', 3, 2, 'Alice', '', '', 1, ''],
    ['EE_A', 3, 2, '明', '', '', 0, '']
  ]);
  const eeRes = backend.endGameEarly({ gameId: 'EE_A' });
  assert.equal(eeRes.game.completedRounds, 1);
  assert.equal(eeRes.game.totalRounds, 1);
  assert.equal(eeRes.game.format, '2');
  assert.equal(eeRes.game.displayFormat, '2');
  assert.equal(eeRes.game.inProgress, false);
  const eeBRows = scores.getRange(2, 1, scores.getLastRow() - 1, 8).getValues().filter((r) => r[0] === 'EE_B');
  assert.equal(eeBRows.length, 2);
  const eeARows = scores.getRange(2, 1, scores.getLastRow() - 1, 8).getValues().filter((r) => r[0] === 'EE_A');
  assert.equal(eeARows.length, 2);
});

test('SS-25: multi-account created_by locking & completed-game immutability', () => {
  const prevSession = globalThis.Session;
  let activeEmail = 'alice@example.com';
  globalThis.Session = {
    getActiveUser: () => ({ getEmail: () => activeEmail })
  };
  try {
    const { games, scores } = createWorkbook();
    const created = backend.createGame({
      dateStr: '2026-12-31',
      players: ['Alice', '明'],
      maxCards: 2, // 3 rounds
      direction: 'down-up'
    });
    const gid = created.gameId;

    // Header created & owner stored
    assert.equal(games.getRange(1, 8).getValue(), 'created_by');
    assert.equal(games.getRange(2, 8).getValue(), 'alice@example.com');
    assert.equal(created.game.createdBy, 'alice@example.com');
    assert.equal(created.game.canEdit, true);
    assert.equal(created.game.lockReason, null);

    // Owner can edit
    backend.saveRound({ gameId: gid, roundIndex: 0, bids: [1, 0], wons: [1, 1] });
    backend.updateFirstLead({ gameId: gid, firstLeadIndex: 1 });

    // Switch to another user -> read-only, all mutations blocked
    activeEmail = 'bob@example.com';
    const asBob = backend.getGame(gid);
    assert.equal(asBob.canEdit, false);
    assert.equal(asBob.lockReason, 'other_user');
    assert.equal(backend.getAppData().currentUserEmail, 'bob@example.com');
    assert.equal(backend.getAppData().games[0].canEdit, false);
    assert.throws(() => backend.saveRound({ gameId: gid, roundIndex: 1, bids: [0, 0], wons: [0, 0] }), /locked by alice@example.com/i);
    assert.throws(() => backend.updateFirstLead({ gameId: gid, firstLeadIndex: 0 }), /locked by alice@example.com/i);
    assert.throws(() => backend.endGameEarly({ gameId: gid }), /locked by alice@example.com/i);
    assert.throws(() => backend.deleteGame({ gameId: gid }), /locked by alice@example.com/i);

    // Anonymous (empty email) also cannot mutate Alice's game
    activeEmail = '';
    assert.equal(backend.getGame(gid).canEdit, false);
    assert.equal(backend.getGame(gid).lockReason, 'other_user');

    // Legacy in-progress game (blank created_by) stays editable for everyone
    games.getRange(3, 1, 1, 8).setValues([['LEGACY1', '2026-12-20', 'Quadratic', '1', 2, 1, '', '']]);
    scores.getRange(scores.getLastRow() + 1, 1, 2, 8).setValues([
      ['LEGACY1', 1, 1, 'Alice', '', '', 1, ''],
      ['LEGACY1', 1, 1, '明', '', '', 0, '']
    ]);
    assert.equal(backend.getGame('LEGACY1').canEdit, true);
    backend.saveRound({ gameId: 'LEGACY1', roundIndex: 0, bids: [0, 0], wons: ['', ''] });

    // Switch back to Alice, finish game -> locked even for creator
    activeEmail = 'alice@example.com';
    backend.endGameEarly({ gameId: gid });
    const done = backend.getGame(gid);
    assert.equal(done.canEdit, false);
    assert.equal(done.lockReason, 'completed');
    assert.throws(() => backend.saveRound({ gameId: gid, roundIndex: 0, bids: [0, 0], wons: [0, 0] }), /Completed games are locked/i);
    assert.throws(() => backend.updateFirstLead({ gameId: gid, firstLeadIndex: 0 }), /Completed games are locked/i);
    assert.throws(() => backend.deleteGame({ gameId: gid }), /Completed games cannot be deleted/i);

    // importGame also records created_by in Games!H and locks for other users
    activeEmail = 'alice@example.com';
    const imp = backend.importGame({
      dateStr: '2026-12-30',
      players: ['Alice', '明'],
      format: '2-1-2',
      rounds: [{ cards: 2, bids: [1, 0], wons: [1, 1] }]
    });
    assert.equal(imp.game.createdBy, 'alice@example.com');
    assert.equal(imp.game.canEdit, true);
    const impRow = games.getRange(2, 1, games.getLastRow() - 1, 8).getValues().find((r) => r[0] === imp.gameId);
    assert.equal(impRow[7], 'alice@example.com');

    activeEmail = 'bob@example.com';
    const impAsBob = backend.getGame(imp.gameId);
    assert.equal(impAsBob.canEdit, false);
    assert.equal(impAsBob.lockReason, 'other_user');
    assert.throws(() => backend.saveRound({ gameId: imp.gameId, roundIndex: 1, bids: [0, 0], wons: [0, 0] }), /locked by alice@example.com/i);
  } finally {
    if (prevSession === undefined) delete globalThis.Session;
    else globalThis.Session = prevSession;
  }
});

// ---------------------------------------------------------------------------
// SS-26: Dedicated Timings Tab & Lifecycle Milestones
// ---------------------------------------------------------------------------

test('SS-26: Timings tab auto-creates, logs milestones idempotently, calculates durations & cleans up on delete', () => {
  const { ss } = createWorkbook();

  // Legacy game with no Timings tab still loads cleanly with hasTimings: false
  const legacyTimings = backend.buildGameTimings([]);
  assert.equal(legacyTimings.hasTimings, false);
  assert.equal(legacyTimings.durationMs, null);
  assert.equal(legacyTimings.avgRoundMs, null);

  // createGame auto-creates Timings tab & logs game_started
  const created = backend.createGame({
    dateStr: '2026-12-31',
    players: ['Alice', 'Bob'],
    format: '2-1-2',
    scoringSystem: 'Quadratic'
  });
  const gid = created.gameId;
  const timingsSheet = ss.getSheetByName('Timings');
  assert.ok(timingsSheet, 'Timings sheet should be auto-created on createGame');
  assert.deepEqual(timingsSheet.getRange(1, 1, 1, 5).getValues()[0], ['game_id', 'event_type', 'round_index', 'cards', 'timestamp']);
  assert.equal(timingsSheet.getLastRow(), 2);
  assert.equal(timingsSheet.getRange(2, 2).getValue(), 'game_started');
  assert.equal(created.game.timings.hasTimings, true);
  assert.ok(created.game.timings.startedAt);
  assert.equal(created.game.timings.finishedAt, null);

  // Saving bids logs bids_saved once (idempotent on re-save)
  backend.saveRound({ gameId: gid, roundIndex: 0, bids: [1, 0], wons: [null, null] });
  assert.equal(timingsSheet.getLastRow(), 3);
  assert.equal(timingsSheet.getRange(3, 2).getValue(), 'bids_saved');
  assert.equal(timingsSheet.getRange(3, 3).getValue(), 1);
  assert.equal(timingsSheet.getRange(3, 4).getValue(), 2);
  backend.saveRound({ gameId: gid, roundIndex: 0, bids: [1, 1], wons: [null, null] });
  assert.equal(timingsSheet.getLastRow(), 3); // no duplicate bids_saved

  // Saving wons logs round_saved once (idempotent on edit)
  backend.saveRound({ gameId: gid, roundIndex: 0, bids: [1, 1], wons: [1, 1] });
  assert.equal(timingsSheet.getLastRow(), 4);
  assert.equal(timingsSheet.getRange(4, 2).getValue(), 'round_saved');
  backend.saveRound({ gameId: gid, roundIndex: 0, bids: [1, 1], wons: [0, 2] });
  assert.equal(timingsSheet.getLastRow(), 4); // no duplicate round_saved

  // Completing remaining rounds logs game_finished automatically
  backend.saveRound({ gameId: gid, roundIndex: 1, bids: [0, 0], wons: [0, 1] });
  const finalRes = backend.saveRound({ gameId: gid, roundIndex: 2, bids: [1, 1], wons: [1, 1] });
  assert.equal(finalRes.game.inProgress, false);
  assert.ok(finalRes.game.timings.finishedAt);
  assert.ok(finalRes.game.timings.durationMs !== null);

  // buildGameTimings calculates exact bid/play/total/avg durations
  const calc = backend.buildGameTimings([
    { eventType: 'game_started', roundIndex: '', cards: '', timestamp: '2026-12-31T20:00:00.000Z' },
    { eventType: 'bids_saved', roundIndex: 1, cards: 2, timestamp: '2026-12-31T20:01:00.000Z' },
    { eventType: 'round_saved', roundIndex: 1, cards: 2, timestamp: '2026-12-31T20:03:00.000Z' },
    { eventType: 'bids_saved', roundIndex: 2, cards: 1, timestamp: '2026-12-31T20:03:30.000Z' },
    { eventType: 'round_saved', roundIndex: 2, cards: 1, timestamp: '2026-12-31T20:05:00.000Z' },
    { eventType: 'game_finished', roundIndex: '', cards: '', timestamp: '2026-12-31T20:05:00.000Z' }
  ]);
  assert.equal(calc.durationMs, 300000);
  assert.equal(calc.rounds[0].bidDurationMs, 60000);
  assert.equal(calc.rounds[0].playDurationMs, 120000);
  assert.equal(calc.rounds[0].totalDurationMs, 180000);
  assert.equal(calc.rounds[1].bidDurationMs, 30000);
  assert.equal(calc.rounds[1].playDurationMs, 90000);
  assert.equal(calc.rounds[1].totalDurationMs, 120000);
  assert.equal(calc.avgRoundMs, 150000);

  // endGameEarly logs game_finished on an unfinished game
  const early = backend.createGame({ dateStr: '2026-12-31', players: ['Alice', 'Bob'], format: '2-1-2' });
  backend.saveRound({ gameId: early.gameId, roundIndex: 0, bids: [1, 1], wons: [1, 1] });
  const ended = backend.endGameEarly({ gameId: early.gameId });
  assert.ok(ended.game.timings.finishedAt);

  // deleteGame removes that game's Timings rows while preserving other games' rows
  const delTarget = backend.createGame({ dateStr: '2026-12-31', players: ['Alice', 'Bob'], format: '2-1-2' });
  backend.saveRound({ gameId: delTarget.gameId, roundIndex: 0, bids: [1, 0], wons: [null, null] });
  const beforeDeleteRows = timingsSheet.getLastRow();
  backend.deleteGame({ gameId: delTarget.gameId });
  assert.equal(timingsSheet.getLastRow(), beforeDeleteRows - 2);
  const remainingIds = timingsSheet.getRange(2, 1, timingsSheet.getLastRow() - 1, 1).getValues().map((r) => r[0]);
  assert.ok(!remainingIds.includes(delTarget.gameId));
  assert.ok(remainingIds.includes(gid));
});

// ---------------------------------------------------------------------------
// SS-27: Mid-Round Live Tricks Persistence (Games!I)
// ---------------------------------------------------------------------------

test('SS-27: saveLiveTricks persists mid-round counts in Games!I without touching Scores!F/H and clears on completion', () => {
  const { ss, games, scores } = createWorkbook();
  const prevSession = globalThis.Session;
  let activeEmail = 'alice@example.com';
  globalThis.Session = { getActiveUser: () => ({ getEmail: () => activeEmail }) };

  try {
    const created = backend.createGame({
      dateStr: '2026-12-31',
      players: ['Alice', 'Bob'],
      format: '4-2-4'
    });
    const gid = created.gameId;

    // Save bids only for R1
    backend.saveRound({ gameId: gid, roundIndex: 0, bids: [2, 1], wons: [null, null] });

    // Owner pushes live trick counts mid-round -> stored in Games!I, Scores!F remains blank
    const ltRes = backend.saveLiveTricks({ gameId: gid, roundIndex: 0, playCounts: [2, 1], lastTrickPlayer: 1 });
    assert.equal(ltRes.ok, true);
    assert.equal(games.getRange(1, 9).getValue(), 'live_tricks');
    assert.equal(scores.getRange(2, 6).getValue(), ''); // Scores!F untouched

    // Other user reads game -> sees liveTricks and cannot mutate it
    activeEmail = 'bob@example.com';
    const asBob = backend.getGame(gid);
    assert.equal(asBob.rounds[0].isComplete, false);
    assert.deepEqual(asBob.liveTricks, { roundIndex: 0, counts: [2, 1], lastTrickPlayer: 1 });
    assert.throws(() => backend.saveLiveTricks({ gameId: gid, roundIndex: 0, playCounts: [1, 1], lastTrickPlayer: 0 }), /locked by alice@example\.com/i);

    // Owner finishes R1 via saveRound -> clears Games!I
    activeEmail = 'alice@example.com';
    const doneR1 = backend.saveRound({ gameId: gid, roundIndex: 0, bids: [2, 1], wons: [2, 2] });
    assert.equal(doneR1.game.rounds[0].isComplete, true);
    assert.equal(doneR1.game.liveTricks, null);
    assert.equal(games.getRange(2, 9).getValue(), '');
  } finally {
    if (prevSession === undefined) delete globalThis.Session;
    else globalThis.Session = prevSession;
  }
});
