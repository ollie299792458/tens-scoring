import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const CODE_GS_PATH = path.join(ROOT, 'apps-script', 'Code.gs');
const INDEX_HTML_PATH = path.join(ROOT, 'apps-script', 'Index.html');

const backend = require(CODE_GS_PATH);

// ---------------------------------------------------------------------------
// In-memory SpreadsheetApp / LockService mock matching 3-sheet schema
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
    while (this.sheet.grid.length < r) {
      this.sheet.grid.push([]);
    }
    const rowArr = this.sheet.grid[r - 1];
    while (rowArr.length < c) {
      rowArr.push({ value: '', formula: '', bg: '#FFFFFF', fg: '#000000', weight: 'normal', numFmt: '', align: '' });
    }
    return rowArr[c - 1];
  }

  getValue() {
    return this._ensure(this.row, this.col).value;
  }

  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const row = [];
      for (let c = 0; c < this.numCols; c++) {
        row.push(this._ensure(this.row + r, this.col + c).value);
      }
      out.push(row);
    }
    return out;
  }

  getFormula() {
    return this._ensure(this.row, this.col).formula;
  }

  getFormulas() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const row = [];
      for (let c = 0; c < this.numCols; c++) {
        row.push(this._ensure(this.row + r, this.col + c).formula);
      }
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
      for (let c = 0; c < this.numCols; c++) {
        this._ensure(this.row + r, this.col + c).bg = bg;
      }
    }
    return this;
  }

  getBackground() {
    return this._ensure(this.row, this.col).bg;
  }

  setFontColor(fg) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) {
        this._ensure(this.row + r, this.col + c).fg = fg;
      }
    }
    return this;
  }

  setFontWeight(w) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) {
        this._ensure(this.row + r, this.col + c).weight = w;
      }
    }
    return this;
  }

  setNumberFormat(fmt) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) {
        this._ensure(this.row + r, this.col + c).numFmt = fmt;
      }
    }
    return this;
  }

  getNumberFormat() {
    return this._ensure(this.row, this.col).numFmt;
  }

  setHorizontalAlignment(a) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) {
        this._ensure(this.row + r, this.col + c).align = a;
      }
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
  constructor(name, ss) {
    this.name = name;
    this.ss = ss;
    this.grid = [];
    this.merges = [];
  }

  getName() { return this.name; }

  getLastRow() {
    let max = 0;
    for (let r = 0; r < this.grid.length; r++) {
      if (this.grid[r] && this.grid[r].some((c) => c && (c.value !== '' || c.formula !== ''))) {
        max = r + 1;
      }
    }
    return max;
  }

  getLastColumn() {
    let max = 0;
    for (let r = 0; r < this.grid.length; r++) {
      const row = this.grid[r] || [];
      for (let c = 0; c < row.length; c++) {
        if (row[c] && (row[c].value !== '' || row[c].formula !== '')) {
          if (c + 1 > max) max = c + 1;
        }
      }
    }
    return max;
  }

  getRange(row, col, numRows = 1, numCols = 1) {
    return new MockRange(this, row, col, numRows, numCols);
  }

  _makeInheritedRow(rowIndex) {
    const above = this.grid[rowIndex - 2] || [];
    return above.map((cell) => ({
      value: '',
      formula: '',
      bg: cell.bg,
      fg: cell.fg,
      weight: cell.weight,
      numFmt: cell.numFmt,
      align: cell.align
    }));
  }

  insertRowBefore(rowIndex) {
    this.grid.splice(rowIndex - 1, 0, this._makeInheritedRow(rowIndex));
  }

  insertRowsBefore(rowIndex, count) {
    const rows = [];
    for (let i = 0; i < count; i++) {
      rows.push(this._makeInheritedRow(rowIndex));
    }
    this.grid.splice(rowIndex - 1, 0, ...rows);
  }

  deleteRow(rowIndex) {
    this.grid.splice(rowIndex - 1, 1);
  }

  deleteRows(rowIndex, count) {
    this.grid.splice(rowIndex - 1, count);
  }
}

class MockSpreadsheet {
  constructor(name = 'Tens Scores') {
    this.name = name;
    this.sheets = [];
  }

  getName() { return this.name; }
  getSheets() { return this.sheets.slice(); }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }

  addSheet(name) {
    const s = new MockSheet(name, this);
    this.sheets.push(s);
    return s;
  }
}

function createFixtureSpreadsheet() {
  const ss = new MockSpreadsheet('Tens Scores Fixture');
  const summary = ss.addSheet('Summary');
  const games = ss.addSheet('Games');
  const scores = ss.addSheet('Scores');

  // Seed Summary (new schema: B=Date, C=Game ID, D=Format, E=Scoring, F=Winner, G=Winning Score, H+=Players)
  summary.getRange(2, 2).setValue('Tens (Contract Whist) — Career Summary').setBackground('#316A41');
  summary.getRange(2, 2, 1, 17).merge();
  summary.getRange(4, 2).setValue('Game Log').setBackground('#D1E7D3');
  summary.getRange(4, 2, 1, 17).merge();

  const headers = [
    'Date', 'Game ID', 'Format', 'Scoring', 'Winner', 'Winning Score',
    'Oliver', '思斯', 'Michael', 'Hilary', 'Jeremy', 'Orbay', 'Ellie', 'Sabrina', 'Octavia', 'Katya', 'Luke'
  ];
  for (let i = 0; i < headers.length; i++) {
    summary.getRange(5, 2 + i).setValue(headers[i]).setBackground('#316A41').setFontColor('#FFFFFF').setFontWeight('bold');
  }

  // Seed 2 existing games in Summary rows 6-7
  summary.getRange(6, 2, 1, 6).setValues([[new Date(Date.UTC(2026, 11, 26)), '20261226', '1-7-1', 'Quadratic', 'Oliver', 118]]);
  summary.getRange(7, 2, 1, 6).setValues([[new Date(Date.UTC(2026, 11, 25)), '20261225', '10-1-10', 'Quadratic', 'Jeremy', 207]]);

  summary.getRange(10, 2).setValue('Player Career Leaderboard');
  summary.getRange(10, 2, 1, 9).merge();
  const lbHeaders = ['Player', 'Games Played', 'Wins', 'Win Rate', 'Average Score', 'Highest Score', 'Lowest Score', 'Total Score', 'Bid Accuracy %'];
  for (let i = 0; i < lbHeaders.length; i++) {
    summary.getRange(11, 2 + i).setValue(lbHeaders[i]).setBackground('#316A41').setFontColor('#FFFFFF').setFontWeight('bold');
  }
  const players = ['Jeremy', '思斯', 'Oliver', 'Hilary', 'Orbay', 'Michael', 'Ellie', 'Sabrina', 'Octavia', 'Luke', 'Katya'];
  players.forEach((p, idx) => {
    summary.getRange(12 + idx, 2).setValue(p);
  });

  // Seed Games (Row 1 header, Rows 2-3 existing games)
  games.getRange(1, 1, 1, 7)
    .setValues([['game_id', 'date', 'scoring_system', 'format', 'player_count', 'rounds', 'notes']])
    .setBackground('#316A41').setFontColor('#FFFFFF').setFontWeight('bold');
  games.getRange(2, 1, 2, 7).setValues([
    [20261226, new Date(Date.UTC(2026, 11, 26)), 'Quadratic', '1-7-1', 7, 13, ''],
    [20261225, new Date(Date.UTC(2026, 11, 25)), 'Quadratic', '10-1-10', 5, 19, '']
  ]);

  // Seed Scores (Row 1 header with intentionally malformed H1 formula like user's export)
  scores.getRange(1, 1, 1, 7)
    .setValues([['game_id', 'round_index', 'cards', 'player', 'bid', 'won', 'lead']])
    .setBackground('#316A41').setFontColor('#FFFFFF').setFontWeight('bold');
  scores.getRange(1, 8).setFormula('={"score"; IF(A2:A1004="", "", TRUE)}');

  // Add real rows for 20261226 (7P 1-7-1 = 91 rows)
  const g26Players = ['Jeremy', 'Oliver', 'Octavia', 'Hilary', 'Katya', 'Luke', '思斯'];
  const g26Cards = [1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1];
  const g26Pairs = [
    [[0,0],[0,0],[1,0],[0,0],[0,0],[0,0],[1,1]],
    [[0,0],[1,0],[0,0],[1,1],[1,0],[2,1],[0,0]],
    [[0,0],[1,0],[0,0],[0,0],[2,2],[1,1],[0,0]],
    [[0,0],[2,2],[0,1],[0,0],[0,0],[1,1],[0,0]],
    [[1,1],[2,2],[0,0],[1,0],[2,0],[1,1],[1,1]],
    [[0,0],[1,1],[1,1],[1,2],[0,0],[0,0],[2,2]],
    [[0,1],[0,0],[1,1],[4,3],[0,0],[1,1],[3,1]],
    [[1,1],[0,0],[1,1],[1,2],[0,0],[0,1],[2,2]],
    [[1,2],[1,1],[1,1],[0,0],[1,0],[0,0],[0,1]],
    [[1,1],[0,0],[1,1],[1,1],[1,1],[0,0],[1,0]],
    [[1,0],[0,0],[1,1],[1,1],[0,0],[0,0],[2,1]],
    [[1,1],[0,0],[1,1],[0,0],[0,0],[1,0],[0,0]],
    [[0,0],[0,0],[0,0],[0,0],[1,1],[0,0],[0,0]]
  ];
  const scoreRows = [];
  g26Cards.forEach((cards, ri) => {
    g26Players.forEach((p, pi) => {
      const [b, w] = g26Pairs[ri][pi];
      scoreRows.push([20261226, ri + 1, cards, p, b, w, pi === (ri % 7) ? 1 : 0, 'Err:539']);
    });
  });

  // Add real rows for 20261225 (5P 10-1-10 = 95 rows)
  const g25Players = ['Michael', 'Jeremy', 'Hilary', 'Oliver', '思斯'];
  const g25Cards = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const g25Pairs = [
    [[3,3],[0,0],[1,1],[5,3],[3,3]],
    [[0,2],[3,3],[0,0],[2,1],[3,3]],
    [[3,2],[1,1],[2,2],[1,1],[2,2]],
    [[4,3],[2,2],[0,0],[1,1],[1,1]],
    [[1,1],[1,1],[2,2],[0,1],[1,1]],
    [[2,1],[3,3],[0,0],[1,1],[0,0]],
    [[0,0],[1,1],[0,0],[2,2],[0,0]],
    [[1,1],[1,0],[0,0],[1,1],[1,1]],
    [[0,0],[0,0],[1,2],[0,0],[0,0]],
    [[0,0],[0,0],[0,0],[1,1],[0,0]],
    [[1,1],[1,1],[0,0],[0,0],[1,0]],
    [[0,0],[0,2],[1,0],[1,1],[0,0]],
    [[0,1],[0,0],[2,3],[0,0],[0,0]],
    [[1,2],[0,0],[2,2],[0,1],[0,0]],
    [[2,2],[0,0],[4,4],[1,0],[1,0]],
    [[2,2],[0,0],[1,0],[3,5],[0,0]],
    [[1,4],[2,2],[1,1],[2,0],[1,1]],
    [[2,2],[3,3],[2,2],[0,2],[0,0]],
    [[3,2],[1,1],[0,0],[5,4],[2,3]]
  ];
  g25Cards.forEach((cards, ri) => {
    g25Players.forEach((p, pi) => {
      const [b, w] = g25Pairs[ri][pi];
      scoreRows.push([20261225, ri + 1, cards, p, b, w, pi === ((1 + ri) % 5) ? 1 : 0, 'Err:539']);
    });
  });

  scores.getRange(2, 1, scoreRows.length, 8).setValues(scoreRows);
  return ss;
}

function installGlobals(ss) {
  globalThis.SpreadsheetApp = {
    getActiveSpreadsheet: () => ss,
    flush: () => {}
  };
  globalThis.LockService = {
    getDocumentLock: () => ({
      waitLock: () => {},
      releaseLock: () => {}
    })
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('Quadratic scoring matches every cell of 20261226 (7P 1-7-1) and 20261225 (5P 10-1-10)', () => {
  const players26 = ['Jeremy', 'Oliver', 'Octavia', 'Hilary', 'Katya', 'Luke', '思斯'];
  const pairs26 = [
    [[0,0],[0,0],[1,0],[0,0],[0,0],[0,0],[1,1]],
    [[0,0],[1,0],[0,0],[1,1],[1,0],[2,1],[0,0]],
    [[0,0],[1,0],[0,0],[0,0],[2,2],[1,1],[0,0]],
    [[0,0],[2,2],[0,1],[0,0],[0,0],[1,1],[0,0]],
    [[1,1],[2,2],[0,0],[1,0],[2,0],[1,1],[1,1]],
    [[0,0],[1,1],[1,1],[1,2],[0,0],[0,0],[2,2]],
    [[0,1],[0,0],[1,1],[4,3],[0,0],[1,1],[3,1]],
    [[1,1],[0,0],[1,1],[1,2],[0,0],[0,1],[2,2]],
    [[1,2],[1,1],[1,1],[0,0],[1,0],[0,0],[0,1]],
    [[1,1],[0,0],[1,1],[1,1],[1,1],[0,0],[1,0]],
    [[1,0],[0,0],[1,1],[1,1],[0,0],[0,0],[2,1]],
    [[1,1],[0,0],[1,1],[0,0],[0,0],[1,0],[0,0]],
    [[0,0],[0,0],[0,0],[0,0],[1,1],[0,0],[0,0]]
  ];
  const totals26 = players26.map(() => 0);
  const made26 = players26.map(() => 0);
  pairs26.forEach((round) => {
    round.forEach(([bid, won], p) => {
      totals26[p] += backend.computeRoundScore(bid, won, 'Quadratic');
      if (bid === won) made26[p] += 1;
    });
  });
  assert.deepEqual(totals26, [104, 118, 116, 96, 100, 103, 96]);
  assert.equal(backend.computeWinner(players26, totals26), 'Oliver');
  assert.equal(made26[2], 11); // Octavia 11/13 = 84.6%
  assert.equal(made26[4], 10); // Katya 10/13 = 76.9%
  assert.equal(made26[5], 10); // Luke 10/13 = 76.9%

  // 20261225 check
  const players25 = ['Michael', 'Jeremy', 'Hilary', 'Oliver', '思斯'];
  const pairs25 = [
    [[3,3],[0,0],[1,1],[5,3],[3,3]],
    [[0,2],[3,3],[0,0],[2,1],[3,3]],
    [[3,2],[1,1],[2,2],[1,1],[2,2]],
    [[4,3],[2,2],[0,0],[1,1],[1,1]],
    [[1,1],[1,1],[2,2],[0,1],[1,1]],
    [[2,1],[3,3],[0,0],[1,1],[0,0]],
    [[0,0],[1,1],[0,0],[2,2],[0,0]],
    [[1,1],[1,0],[0,0],[1,1],[1,1]],
    [[0,0],[0,0],[1,2],[0,0],[0,0]],
    [[0,0],[0,0],[0,0],[1,1],[0,0]],
    [[1,1],[1,1],[0,0],[0,0],[1,0]],
    [[0,0],[0,2],[1,0],[1,1],[0,0]],
    [[0,1],[0,0],[2,3],[0,0],[0,0]],
    [[1,2],[0,0],[2,2],[0,1],[0,0]],
    [[2,2],[0,0],[4,4],[1,0],[1,0]],
    [[2,2],[0,0],[1,0],[3,5],[0,0]],
    [[1,4],[2,2],[1,1],[2,0],[1,1]],
    [[2,2],[3,3],[2,2],[0,2],[0,0]],
    [[3,2],[1,1],[0,0],[5,4],[2,3]]
  ];
  const totals25 = players25.map(() => 0);
  pairs25.forEach((round) => {
    round.forEach(([bid, won], p) => {
      totals25[p] += backend.computeRoundScore(bid, won, 'Quadratic');
    });
  });
  assert.deepEqual(totals25, [132, 207, 185, 106, 186]);
  assert.equal(backend.computeWinner(players25, totals25), 'Jeremy');
  assert.equal(backend.computeRoundScore(6, 0, 'Quadratic'), -36);
  assert.equal(backend.computeRoundScore(3, '', 'Quadratic'), 0);
});

test('getMaxCardsForPlayers, buildCardsSequence & parseFormatToCards scale from 2 to 52 players', () => {
  const cases = [
    [2, 10, 19, '10-1-10'],
    [5, 10, 19, '10-1-10'],
    [6, 8, 15, '8-1-8'],
    [7, 7, 13, '7-1-7'],
    [8, 6, 11, '6-1-6'],
    [10, 5, 9, '5-1-5'],
    [13, 4, 7, '4-1-4'],
    [17, 3, 5, '3-1-3'],
    [26, 2, 3, '2-1-2'],
    [27, 1, 1, '1'],
    [52, 1, 1, '1']
  ];
  cases.forEach(([n, maxCards, rounds, fmt]) => {
    assert.equal(backend.getMaxCardsForPlayers(n), maxCards, `maxCards for ${n}P`);
    const seq = backend.buildCardsSequence(maxCards, 'down-up');
    assert.equal(seq.cards.length, rounds, `rounds for ${n}P`);
    assert.equal(seq.format, fmt, `format for ${n}P`);
  });

  const up7 = backend.buildCardsSequence(7, 'up-down');
  assert.equal(up7.format, '1-7-1');
  assert.deepEqual(Array.from(up7.cards), [1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1]);

  const parsed = backend.parseFormatToCards('1-7-1', 10);
  assert.equal(parsed.format, '1-7-1');
  assert.equal(parsed.cards.length, 13);
  const parsedSingle = backend.parseFormatToCards('1', 10);
  assert.deepEqual(Array.from(parsedSingle.cards), [1]);
});

test('Linear scoring, Winner ties, buildUniqueGameId, colIndexToLetter & toSafeNumber_', () => {
  assert.equal(backend.computeRoundScore(0, 0, 'Linear'), 10);
  assert.equal(backend.computeRoundScore(3, 3, 'Linear'), 13);
  assert.equal(backend.computeRoundScore(2, 4, 'Linear'), 4);
  assert.equal(backend.computeRoundScore(2, 0, 'Linear'), 0);

  assert.equal(backend.computeWinner(['A', 'B'], [0, 0]), 'N/A');
  assert.equal(backend.computeWinner(['A', 'B'], [150, 150]), 'Draw!');
  assert.equal(backend.computeWinner(['A', 'B', 'C'], [120, 180, 179]), 'B');

  assert.equal(backend.buildUniqueGameId('2026-12-27', ['20261226']), '20261227');
  assert.equal(backend.buildUniqueGameId('2026-12-26', ['20261226']), '20261226-2');
  assert.equal(backend.buildUniqueGameId('2026-12-26', ['20261226', '20261226-2']), '20261226-3');

  assert.equal(backend.colIndexToLetter(1), 'A');
  assert.equal(backend.colIndexToLetter(8), 'H');
  assert.equal(backend.colIndexToLetter(18), 'R');
  assert.equal(backend.colIndexToLetter(27), 'AA');

  assert.equal(backend.toSafeNumber_('Err:539', 0), 0);
  assert.equal(backend.toSafeNumber_('#N/A', 0), 0);
  assert.equal(backend.toSafeNumber_('#REF!', 0), 0);
  assert.equal(backend.toSafeNumber_('42', 0), 42);
});

test('Index.html script parses cleanly, respects Dealer Hook exemption & modal click bubbling', () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch, 'Index.html must contain <script>');
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1], { filename: 'Index.html' }));
  assert.match(scriptMatch[1], /if \(cards === 1\) return null;/);
  assert.doesNotMatch(html, /class="modal-sheet"[^>]*stopPropagation/);
  assert.match(html, /<meta charset="utf-8">/i);
});

test('Index.html mock seed matches ALL 11 Excel games and Bid Accuracy % values', async () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch);

  const storage = new Map();
  const instrumented = scriptMatch[1].replace(
    '// Boot\n  refreshAppData();',
    'globalThis.__testApi = { createSeedDatabase, buildAppDataFromMockDb };'
  );
  const sandbox = {
    window: { scrollTo: () => {} },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
      get length() { return storage.size; },
      key: (i) => Array.from(storage.keys())[i] ?? null
    },
    document: {
      getElementById: () => ({ innerHTML: '', className: '' }),
      addEventListener: () => {},
      querySelector: () => null
    },
    setTimeout: (fn) => { if (typeof fn === 'function') fn(); return 0; },
    clearTimeout: () => {},
    console
  };
  sandbox.window.localStorage = sandbox.localStorage;
  sandbox.window.document = sandbox.document;
  vm.runInNewContext(instrumented, sandbox);
  await new Promise((r) => setImmediate(r));

  const db = sandbox.__testApi.createSeedDatabase();
  const appData = sandbox.__testApi.buildAppDataFromMockDb(db);
  const byId = Object.fromEntries(db.games.map((g) => [g.gameId, g]));

  assert.equal(db.games.length, 11);
  assert.deepEqual(Array.from(byId['20261226'].totals.scores), [104, 118, 116, 96, 100, 103, 96]);
  assert.equal(byId['20261226'].winner, 'Oliver');
  assert.deepEqual(Array.from(byId['20261225'].totals.scores), [132, 207, 185, 106, 186]);
  assert.equal(byId['20261225'].winner, 'Jeremy');
  assert.deepEqual(Array.from(byId['20251005'].totals.scores), [100, 181, 131, 142, 170]);
  assert.equal(byId['20251005'].winner, 'Orbay');
  assert.deepEqual(Array.from(byId['20251004'].totals.scores), [166, 156, 111, 113, 158]);
  assert.equal(byId['20251004'].winner, '思斯');
  assert.deepEqual(Array.from(byId['Undated 1'].totals.scores), [152, 199, 114, 169, 150]);
  assert.equal(byId['Undated 1'].winner, '思斯');
  assert.deepEqual(Array.from(byId['Undated 2'].totals.scores), [117, 93, 171, 115]);
  assert.equal(byId['Undated 2'].winner, '思斯');
  assert.deepEqual(Array.from(byId['Undated 3'].totals.scores), [112, 124, 169, 160]);
  assert.equal(byId['Undated 3'].winner, 'Hilary');
  assert.deepEqual(Array.from(byId['Undated 4'].totals.scores), [140, 109, 160, 117, 152]);
  assert.equal(byId['Undated 4'].winner, 'Jeremy');
  assert.deepEqual(Array.from(byId['20180802'].totals.scores), [117, 192, 151, 155, 145]);
  assert.equal(byId['20180802'].winner, 'Oliver');
  assert.deepEqual(Array.from(byId['20180731'].totals.scores), [138, 148, 181, 163, 130]);
  assert.equal(byId['20180731'].winner, 'Jeremy');
  assert.deepEqual(Array.from(byId['20180729'].totals.scores), [161, 175, 170, 155, 109]);
  assert.equal(byId['20180729'].winner, 'Jeremy');

  // Verify Bid Accuracy % matches Excel export exactly
  const lbByPlayer = Object.fromEntries(appData.leaderboard.map((p) => [p.player, p]));
  assert.equal((lbByPlayer['Octavia'].bidAccuracy * 100).toFixed(1), '84.6');
  assert.equal((lbByPlayer['Luke'].bidAccuracy * 100).toFixed(1), '76.9');
  assert.equal((lbByPlayer['Katya'].bidAccuracy * 100).toFixed(1), '76.9');
  assert.equal((lbByPlayer['Jeremy'].bidAccuracy * 100).toFixed(1), '76.4');
  assert.equal((lbByPlayer['Hilary'].bidAccuracy * 100).toFixed(1), '70.9');
  assert.equal((lbByPlayer['思斯'].bidAccuracy * 100).toFixed(1), '67.0');
  assert.equal((lbByPlayer['Orbay'].bidAccuracy * 100).toFixed(1), '65.8');
  assert.equal((lbByPlayer['Michael'].bidAccuracy * 100).toFixed(1), '62.5');
  assert.equal((lbByPlayer['Oliver'].bidAccuracy * 100).toFixed(1), '61.6');
  assert.equal((lbByPlayer['Ellie'].bidAccuracy * 100).toFixed(1), '60.5');
  assert.equal((lbByPlayer['Sabrina'].bidAccuracy * 100).toFixed(1), '55.3');
});

test('Code.gs 3-sheet CRUD, 7P & 52P games, deleteGame, Err:539 resilience & Summary sync', () => {
  const ss = createFixtureSpreadsheet();
  installGlobals(ss);

  const summary = ss.getSheetByName('Summary');
  const games = ss.getSheetByName('Games');
  const scores = ss.getSheetByName('Scores');

  // 0. getAppData stays resilient even with Err:539 in Scores!H
  const initial = backend.getAppData();
  assert.equal(initial.games.length, 2);
  const octavia = initial.leaderboard.find((p) => p.player === 'Octavia');
  assert.equal((octavia.bidAccuracy * 100).toFixed(1), '84.6');
  assert.ok(Number.isFinite(octavia.avgScore));

  // 1. Create a 7-player 1-7-1 game with a brand-new player (Alex) on duplicate date 2026-12-26 -> 20261226-2
  const created7 = backend.createGame({
    dateStr: '2026-12-26',
    players: ['Oliver', '思斯', 'Jeremy', 'Hilary', 'Octavia', 'Luke', 'Alex'],
    direction: 'up-down',
    maxCards: 7,
    scoringSystem: 'Quadratic',
    firstLeadIndex: 2
  });
  assert.equal(created7.gameId, '20261226-2');
  assert.equal(created7.game.format, '1-7-1');
  assert.equal(created7.game.totalRounds, 13);
  assert.equal(created7.game.firstLeadIndex, 2);
  assert.equal(created7.game.firstDealerIndex, 1);

  // Scores!H1 repaired to open-ended ARRAYFORMULA
  assert.match(scores.getRange(1, 8).getFormula(), /ARRAYFORMULA/);
  assert.match(scores.getRange(1, 8).getFormula(), /A2:A=""/);

  // 7P * 13R = 91 rows inserted at Row 2 of Scores, Row 2 background reset
  assert.equal(scores.getRange(2, 1).getValue(), '20261226-2');
  assert.equal(scores.getRange(92, 1).getValue(), '20261226-2');
  assert.equal(scores.getRange(93, 1).getValue(), 20261226);
  assert.equal(scores.getRange(2, 1).getBackground(), '#FFFFFF');
  assert.equal(games.getRange(2, 1).getBackground(), '#FFFFFF');
  assert.equal(games.getRange(2, 4).getValue(), '1-7-1');
  assert.equal(games.getRange(2, 5).getValue(), 7);
  assert.equal(games.getRange(2, 6).getValue(), 13);

  // Summary updated: Alex added at col S (19), B2/B4 merges extended, Leaderboard shifted to row 11
  assert.equal(summary.getRange(5, 19).getValue(), 'Alex');
  assert.equal(summary.merges.find((m) => m.row === 2 && m.startCol === 2).endCol, 19);
  assert.equal(summary.getRange(6, 3).getFormula(), '=Games!A2');
  assert.equal(summary.getRange(6, 2).getBackground(), '#F6FAF3');
  assert.match(summary.getRange(13, 10).getFormula(), /SUMPRODUCT/); // Bid Accuracy %

  // 2. saveRound writes ONLY cols E:F, never touching H
  const saved = backend.saveRound({
    gameId: '20261226-2',
    roundIndex: 0,
    bids: [0, 0, 1, 0, 0, 0, 0],
    wons: [0, 0, 1, 0, 0, 0, 0]
  });
  assert.equal(saved.ok, true);
  assert.equal(scores.getRange(4, 5).getValue(), 1); // Jeremy bid
  assert.equal(scores.getRange(4, 6).getValue(), 1); // Jeremy won
  assert.equal(scores.getRange(2, 8).getValue(), ''); // Col H left untouched for ARRAYFORMULA

  // 3. updateFirstLead rotates col G
  backend.updateFirstLead({ gameId: '20261226-2', firstLeadIndex: 0 });
  assert.equal(scores.getRange(2, 7).getValue(), 1); // R1 Oliver leads
  assert.equal(scores.getRange(4, 7).getValue(), 0); // R1 Jeremy does not lead

  // 4. addGameNote appends to Games!G
  const noted = backend.addGameNote({ gameId: '20261226-2', note: 'Alex played great!' });
  assert.deepEqual(Array.from(noted.game.notes), ['- Alex played great!']);

  // 5. Reject deleting system sheets and completed games
  assert.throws(() => backend.deleteGame('Summary'), /system sheet/i);
  assert.throws(() => backend.deleteGame('Games'), /system sheet/i);
  assert.throws(() => backend.deleteGame('Scores'), /system sheet/i);
  assert.throws(() => backend.deleteGame('20261226'), /Completed games cannot be deleted/i);

  // 6. Delete unfinished game 20261226-2
  const delRes = backend.deleteGame({ gameId: '20261226-2' });
  assert.equal(delRes.ok, true);
  assert.equal(games.getRange(2, 1).getValue(), 20261226);
  assert.equal(scores.getRange(2, 1).getValue(), 20261226);
  assert.equal(delRes.appData.activeGames.length, 0);

  // 7. Create a 52-player game (format '1', 1 round, 52 rows)
  const p52 = Array.from({ length: 52 }, (_, i) => `P${i + 1}`);
  const created52 = backend.createGame({
    dateStr: '2026-12-27',
    players: p52,
    maxCards: 1,
    scoringSystem: 'Linear',
    firstLeadIndex: 0
  });
  assert.equal(created52.game.format, '1');
  assert.equal(created52.game.playerCount, 52);
  assert.equal(created52.game.totalRounds, 1);
  assert.equal(created52.game.scoringSystem, 'Linear');
  assert.equal(scores.getRange(2, 1).getValue(), '20261227');
  assert.equal(scores.getRange(53, 1).getValue(), '20261227');
  assert.equal(scores.getRange(54, 1).getValue(), 20261226);
});

test('Code.gs importGame imports 7P 1-7-1 with notes in a single batch', () => {
  const ss = createFixtureSpreadsheet();
  installGlobals(ss);

  const g26Players = ['Jeremy', 'Oliver', 'Octavia', 'Hilary', 'Katya', 'Luke', '思斯'];
  const g26Pairs = [
    [[0,0],[0,0],[1,0],[0,0],[0,0],[0,0],[1,1]],
    [[0,0],[1,0],[0,0],[1,1],[1,0],[2,1],[0,0]],
    [[0,0],[1,0],[0,0],[0,0],[2,2],[1,1],[0,0]],
    [[0,0],[2,2],[0,1],[0,0],[0,0],[1,1],[0,0]],
    [[1,1],[2,2],[0,0],[1,0],[2,0],[1,1],[1,1]],
    [[0,0],[1,1],[1,1],[1,2],[0,0],[0,0],[2,2]],
    [[0,1],[0,0],[1,1],[4,3],[0,0],[1,1],[3,1]],
    [[1,1],[0,0],[1,1],[1,2],[0,0],[0,1],[2,2]],
    [[1,2],[1,1],[1,1],[0,0],[1,0],[0,0],[0,1]],
    [[1,1],[0,0],[1,1],[1,1],[1,1],[0,0],[1,0]],
    [[1,0],[0,0],[1,1],[1,1],[0,0],[0,0],[2,1]],
    [[1,1],[0,0],[1,1],[0,0],[0,0],[1,0],[0,0]],
    [[0,0],[0,0],[0,0],[0,0],[1,1],[0,0],[0,0]]
  ];
  const res = backend.importGame({
    dateStr: '2026-12-28',
    format: '1-7-1',
    scoringSystem: 'Quadratic',
    players: g26Players,
    firstLeadIndex: 0,
    rounds: g26Pairs.map((p) => ({
      bids: p.map((x) => x[0]),
      wons: p.map((x) => x[1])
    })),
    notes: ['Imported 7P test game']
  });
  assert.equal(res.ok, true);
  assert.equal(res.gameId, '20261228');
  assert.equal(res.game.completedRounds, 13);
  assert.equal(res.game.winner, 'Oliver');
  assert.deepEqual(res.game.totals.scores, [104, 118, 116, 96, 100, 103, 96]);
  assert.deepEqual(res.game.notes, ['- Imported 7P test game']);
});

test('Index.html buildGeminiPrompt and parseImportedGameJson handle 7P 1-7-1 and legacy firstDealer', () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch);

  const instrumented = scriptMatch[1].replace(
    '// Boot\n  refreshAppData();',
    'globalThis.__testApi = { buildGeminiPrompt, parseImportedGameJson, analyzeImportedGame };'
  );
  const sandbox = {
    window: { scrollTo: () => {} },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, length: 0, key: () => null },
    document: { getElementById: () => ({ innerHTML: '', className: '' }), addEventListener: () => {}, querySelector: () => null },
    setTimeout: () => 0,
    clearTimeout: () => {},
    console
  };
  sandbox.window.document = sandbox.document;
  vm.runInNewContext(instrumented, sandbox);
  const { buildGeminiPrompt, parseImportedGameJson, analyzeImportedGame } = sandbox.__testApi;

  const known = ['Oliver', '思斯', 'Michael', 'Hilary', 'Jeremy', 'Octavia', 'Katya', 'Luke'];
  const prompt = buildGeminiPrompt(known);
  assert.match(prompt, /思斯/);
  assert.match(prompt, /"firstLead"/);
  assert.match(prompt, /"scoringSystem"/);
  assert.match(prompt, /2 to 52 players/);

  const reply = '```json\n' + JSON.stringify({
    date: '2026-12-26',
    format: '1-7-1',
    scoringSystem: 'Quadratic',
    players: ['jeremy', 'Oliver', 'Octavia', 'hilary', 'Katya', 'Luke', '思斯'],
    firstLead: 'jeremy',
    rounds: [
      { cards: 1, bids: [0,0,1,0,0,0,1], wons: [0,0,0,0,0,0,1] },
      { cards: 2, bids: [0,1,0,1,1,2,0], wons: [0,0,0,1,0,1,1] } // sum 3 != 2
    ],
    notes: ['R2 smudged']
  }) + '\n```';

  const draft = parseImportedGameJson(reply, known);
  assert.equal(draft.format, '1-7-1');
  assert.equal(draft.scoringSystem, 'Quadratic');
  assert.equal(draft.players.length, 7);
  assert.equal(draft.firstLeadIndex, 0);
  assert.equal(draft.firstDealerIndex, 6);
  assert.equal(draft.rounds.length, 13);

  const analysis = analyzeImportedGame(draft);
  assert.equal(analysis.warnings.length, 1);
  assert.equal(analysis.warnings[0].roundIndex, 1);
  assert.match(analysis.warnings[0].text, /sum to 3/);

  // Legacy firstDealer support
  const legacyReply = JSON.stringify({
    date: '2026-12-25',
    players: ['Michael', 'Jeremy', 'Hilary', 'Oliver', '思斯'],
    firstDealer: 'Michael',
    rounds: []
  });
  const legacyDraft = parseImportedGameJson(legacyReply, known);
  assert.equal(legacyDraft.firstLeadIndex, 1);
  assert.equal(legacyDraft.firstDealerIndex, 0);
});

test('Index.html multi-round drafts, New Game/Import persistence, and race-safe debounced auto-save', async () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch);

  const storage = new Map();
  let timerSeq = 1;
  const timers = new Map();
  const saveCalls = [];
  let pendingResolvers = [];

  const instrumented = scriptMatch[1].replace(
    '// Boot\n  refreshAppData();',
    'globalThis.__testApi = { state, Api, saveRoundDraftLocal, loadRoundDraftLocal, clearRoundDraftLocal, loadAllRoundDraftsLocal, saveNewGameDraftLocal, loadNewGameDraftLocal, clearNewGameDraftLocal, applyNewGameDraft, saveImportDraftLocal, loadImportDraftLocal, clearImportDraftLocal, applyImportDraft, saveSessionLocal, loadSessionLocal, scheduleAutoSave, flushAutoSave, selectRound, createSeedDatabase };'
  );
  const sandbox = {
    window: { scrollTo: () => {} },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
      get length() { return storage.size; },
      key: (i) => Array.from(storage.keys())[i] ?? null
    },
    document: {
      visibilityState: 'visible',
      getElementById: () => ({ innerHTML: '', className: '' }),
      addEventListener: () => {},
      querySelector: () => null
    },
    setTimeout: (fn, ms) => {
      const id = timerSeq++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    console
  };
  sandbox.window.localStorage = sandbox.localStorage;
  sandbox.window.document = sandbox.document;
  vm.runInNewContext(instrumented, sandbox);

  const api = sandbox.__testApi;

  // 1. Multi-round draft save/load/clear (including earlier round)
  api.saveRoundDraftLocal('GAME1', 4, [1, 2, 3], [1, null, null]);
  api.saveRoundDraftLocal('GAME1', 1, [0, 1, 2], [0, 1, 1]);
  const all = api.loadAllRoundDraftsLocal('GAME1');
  assert.equal(all.lastRoundIndex, 1);
  assert.deepEqual(Array.from(api.loadRoundDraftLocal('GAME1', 4).bids), [1, 2, 3]);
  assert.deepEqual(Array.from(api.loadRoundDraftLocal('GAME1', 1).bids), [0, 1, 2]);
  api.clearRoundDraftLocal('GAME1', 1);
  assert.equal(api.loadRoundDraftLocal('GAME1', 1), null);
  assert.deepEqual(Array.from(api.loadRoundDraftLocal('GAME1', 4).bids), [1, 2, 3]);
  api.clearRoundDraftLocal('GAME1', 4);
  assert.equal(api.loadAllRoundDraftsLocal('GAME1'), null);

  // 2. New Game Setup draft save/restore/clear
  api.state.newGame.dateStr = '2026-12-30';
  api.state.newGame.players = ['Oliver', '思斯', 'Jeremy', 'Hilary'];
  api.state.newGame.direction = 'up-down';
  api.state.newGame.maxCards = 8;
  api.state.newGame.scoringSystem = 'Linear';
  api.saveNewGameDraftLocal();
  const ngSaved = api.loadNewGameDraftLocal();
  assert.equal(ngSaved.dateStr, '2026-12-30');
  assert.deepEqual(Array.from(ngSaved.players), ['Oliver', '思斯', 'Jeremy', 'Hilary']);
  assert.equal(ngSaved.direction, 'up-down');
  assert.equal(ngSaved.maxCards, 8);
  assert.equal(ngSaved.scoringSystem, 'Linear');
  api.clearNewGameDraftLocal();
  assert.equal(api.loadNewGameDraftLocal(), null);

  // 3. Import Paper Sheet draft save/restore/clear
  api.state.importFlow.step = 'review';
  api.state.importFlow.rawText = '{"players":["A","B"]}';
  api.state.importFlow.draft = { dateStr: '2026-12-30', players: ['A', 'B'] };
  api.state.importFlow.saveNotes = false;
  api.saveImportDraftLocal();
  const impSaved = api.loadImportDraftLocal();
  assert.equal(impSaved.step, 'review');
  assert.equal(impSaved.saveNotes, false);
  assert.deepEqual(Array.from(impSaved.draft.players), ['A', 'B']);
  api.clearImportDraftLocal();
  assert.equal(api.loadImportDraftLocal(), null);

  // 4. Race-safe debounced auto-save: newer edit during in-flight save keeps local draft
  const seededGame = api.createSeedDatabase().games[0];
  const gameCopy = JSON.parse(JSON.stringify(seededGame));
  api.state.currentGame = gameCopy;
  api.state.view = 'game';
  api.state.currentRoundIndex = 0;
  api.state.draftBids = [1, 0, 0, 0, 0, 0, 0];
  api.state.draftWons = [null, null, null, null, null, null, null];

  api.Api.call = (method, arg) => {
    if (method === 'saveRound') {
      saveCalls.push(JSON.parse(JSON.stringify(arg)));
      return new Promise((resolve) => { pendingResolvers.push(resolve); });
    }
    return Promise.resolve({ games: [], leaderboard: [], activeGames: [], knownPlayers: [] });
  };

  api.scheduleAutoSave();
  assert.equal(api.state.syncStatus, 'dirty');
  assert.equal(timers.size, 1);

  // Fire debounce timer -> starts RPC #1
  const firstTimer = Array.from(timers.values())[0];
  assert.equal(firstTimer.ms, 1500);
  const savePromise1 = api.flushAutoSave(true);
  await new Promise((r) => setImmediate(r));
  assert.equal(saveCalls.length, 1);
  assert.deepEqual(saveCalls[0].bids, [1, 0, 0, 0, 0, 0, 0]);
  assert.equal(api.state.syncStatus, 'saving');

  // User taps a newer bid while RPC #1 is still in flight
  api.state.draftBids[1] = 2;
  api.scheduleAutoSave();
  assert.equal(api.state.syncStatus, 'dirty');

  // Resolve RPC #1 -> MUST NOT clear newer draft or revert syncStatus to 'saved'
  const resGame1 = JSON.parse(JSON.stringify(gameCopy));
  resGame1.rounds[0].bids = [1, 0, 0, 0, 0, 0, 0];
  pendingResolvers.shift()({ ok: true, game: resGame1 });
  await savePromise1;
  await new Promise((r) => setImmediate(r));

  assert.equal(api.state.syncStatus, 'dirty');
  assert.deepEqual(Array.from(api.state.draftBids), [1, 2, 0, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(api.loadRoundDraftLocal(gameCopy.tabName, 0).bids), [1, 2, 0, 0, 0, 0, 0]);

  // Flush RPC #2 -> resolves cleanly and clears local draft
  const savePromise2 = api.flushAutoSave(true);
  await new Promise((r) => setImmediate(r));
  assert.equal(saveCalls.length, 2);
  assert.deepEqual(saveCalls[1].bids, [1, 2, 0, 0, 0, 0, 0]);
  const resGame2 = JSON.parse(JSON.stringify(gameCopy));
  resGame2.rounds[0].bids = [1, 2, 0, 0, 0, 0, 0];
  pendingResolvers.shift()({ ok: true, game: resGame2 });
  await savePromise2;
  await new Promise((r) => setImmediate(r));

  assert.equal(api.state.syncStatus, 'saved');
  assert.equal(api.loadRoundDraftLocal(gameCopy.tabName, 0), null);
});
