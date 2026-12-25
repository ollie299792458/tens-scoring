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

// Load Code.gs pure helpers & API via CommonJS require
const backend = require(CODE_GS_PATH);

// ---------------------------------------------------------------------------
// In-memory SpreadsheetApp / LockService mock matching exact sheet schema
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
    const cell = this._ensure(this.row, this.col);
    return cell.value;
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

  getName() {
    return this.name;
  }

  setName(name) {
    this.name = name;
  }

  getIndex() {
    return this.ss.sheets.indexOf(this) + 1; // 1-based
  }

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

  insertRowBefore(rowIndex) {
    // Mimic Google Sheets behavior: copies row above's styling onto the new inserted row
    const above = this.grid[rowIndex - 2] || [];
    const newRow = above.map((cell) => ({
      value: '',
      formula: '',
      bg: cell.bg,
      fg: cell.fg,
      weight: cell.weight,
      numFmt: cell.numFmt,
      align: cell.align
    }));
    this.grid.splice(rowIndex - 1, 0, newRow);
  }

  deleteRow(rowIndex) {
    this.grid.splice(rowIndex - 1, 1);
  }

  copyTo(ss) {
    const copy = new MockSheet(`${this.name} Copy`, ss);
    copy.grid = this.grid.map((row) =>
      row.map((cell) => ({ ...cell }))
    );
    copy.merges = this.merges.map((m) => ({ ...m }));
    ss.sheets.push(copy);
    return copy;
  }
}

class MockSpreadsheet {
  constructor(name = 'Tens Scores') {
    this.name = name;
    this.sheets = [];
    this.activeSheet = null;
  }

  getName() {
    return this.name;
  }

  getSheets() {
    return this.sheets.slice();
  }

  getSheetByName(name) {
    return this.sheets.find((s) => s.name === name) || null;
  }

  setActiveSheet(sh) {
    this.activeSheet = sh;
  }

  moveActiveSheet(pos1Based) {
    if (!this.activeSheet) return;
    const idx = this.sheets.indexOf(this.activeSheet);
    if (idx === -1) return;
    this.sheets.splice(idx, 1);
    this.sheets.splice(Math.max(0, pos1Based - 1), 0, this.activeSheet);
  }

  addSheet(name) {
    const s = new MockSheet(name, this);
    this.sheets.push(s);
    return s;
  }

  deleteSheet(sheet) {
    const idx = this.sheets.indexOf(sheet);
    if (idx !== -1) {
      this.sheets.splice(idx, 1);
    }
  }
}

function createFixtureSpreadsheet() {
  const ss = new MockSpreadsheet('Tens Scores Fixture');
  const summary = ss.addSheet('Summary');
  const template = ss.addSheet('Template');

  // Seed Summary structure matching user's Excel export
  summary.getRange(2, 2).setValue('Tens (Contract Whist) — Career Summary').setBackground('#306A42');
  summary.getRange(2, 2, 1, 13).merge();
  summary.getRange(4, 2).setValue('Game Log').setBackground('#D2E8D2');
  summary.getRange(4, 2, 1, 13).merge();

  const headers = ['Date', 'Tab', 'Format', 'Winner', 'Winning Score', 'Oliver', '思斯', 'Michael', 'Hilary', 'Jeremy', 'Orbay', 'Ellie', 'Sabrina'];
  for (let i = 0; i < headers.length; i++) {
    summary.getRange(5, 2 + i).setValue(headers[i]).setBackground('#306A42').setFontColor('#FFFFFF').setFontWeight('bold');
  }

  const games = [
    [new Date(Date.UTC(2026, 11, 25)), '20261225', '10-1-10 Quadratic', 'Jeremy', 207, 106, 186, 132, 185, 207, '', '', ''],
    [new Date(Date.UTC(2025, 9, 5)), '20251005', '10-1-10 Quadratic', 'Orbay', 181, 100, 170, '', '', '', 181, 131, 142],
    [new Date(Date.UTC(2025, 9, 4)), '20251004', '10-1-10 Quadratic', '思斯', 166, 158, 166, '', '', '', 113, 156, 111],
    [new Date(Date.UTC(2018, 7, 2)), '20180802', '1-10-1 Linear', 'Oliver', 192, 192, 117, 151, 155, 145, '', '', ''],
    [new Date(Date.UTC(2018, 6, 31)), '20180731', '1-10-1 Linear', 'Jeremy', 181, 138, 130, 148, 163, 181, '', '', ''],
    [new Date(Date.UTC(2018, 6, 29)), '20180729', '1-10-1 Linear', 'Jeremy', 175, 109, 161, 170, 155, 175, '', '', '']
  ];
  games.forEach((g, idx) => {
    const row = 6 + idx;
    summary.getRange(row, 2, 1, g.length).setValues([g]);
    summary.getRange(row, 2, 1, g.length).setBackground(row % 2 === 0 ? '#F6FAF3' : '#FFFFFF');
  });

  summary.getRange(14, 2).setValue('Player Career Leaderboard');
  summary.getRange(15, 2, 1, 8).setValues([['Player', 'Games Played', 'Wins', 'Win Rate', 'Average Score', 'Highest Score', 'Lowest Score', 'Total Score']]);
  const lb = [
    ['Jeremy', 4, 2, 0.5, 177.0, 207, 145, 708],
    ['思斯', 6, 0, 0, 155.0, 186, 117, 930],
    ['Oliver', 6, 1, 1 / 6, 133.8, 192, 100, 803],
    ['Orbay', 2, 0, 0, 147.0, 181, 113, 294],
    ['Hilary', 4, 0, 0, 164.5, 185, 155, 658],
    ['Michael', 4, 0, 0, 150.3, 170, 132, 601],
    ['Ellie', 2, 0, 0, 143.5, 156, 131, 287],
    ['Sabrina', 2, 0, 0, 126.5, 142, 111, 253]
  ];
  lb.forEach((r, idx) => {
    summary.getRange(16 + idx, 2, 1, r.length).setValues([r]);
  });

  // Seed Template matching user's Excel export
  template.getRange(1, 1).setValue('Round');
  template.getRange(1, 2).setValue('Winner');
  template.getRange(3, 1).setValue('Total');
  template.getRange(3, 2).setFormula(backend.buildWinnerFormula(5));
  const cards = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  for (let ri = 0; ri < 19; ri++) {
    const r = 4 + ri;
    template.getRange(r, 1).setValue(cards[ri]);
    for (let s = 0; s < 5; s++) {
      const slot = backend.PLAYER_SLOTS[s];
      const scCol = backend.colIndexToLetter(slot.score);
      const bCol = backend.colIndexToLetter(slot.bid);
      const wCol = backend.colIndexToLetter(slot.won);
      template.getRange(r, slot.score).setFormula(`=IF(AND(NOT(ISBLANK(${bCol}${r})),NOT(ISBLANK(${wCol}${r}))),IF(${bCol}${r}=${wCol}${r},10+${wCol}${r}^2,${wCol}${r}-((${wCol}${r}-${bCol}${r})^2)),0)`);
      if (ri === 0) {
        template.getRange(r, slot.dealer).setValue(0);
      } else {
        const prevSlot = backend.PLAYER_SLOTS[(s + 4) % 5];
        const prevCol = backend.colIndexToLetter(prevSlot.dealer);
        template.getRange(r, slot.dealer).setFormula(`=IF(${prevCol}${r - 1}=1,1,0)`);
      }
      if (ri === 0) {
        template.getRange(3, slot.score).setFormula(`=SUM(${scCol}4:${scCol}1001)`);
      }
    }
    template.getRange(r, 23).setFormula(`=A${r}-(D${r}+H${r}+L${r}+P${r}+T${r})`);
    template.getRange(r, 24).setFormula(cards[ri] === 1 ? '=0' : `=IF(W${r}=0,1,0)`);
    template.getRange(r, 25).setFormula(`=IF(A${r}=(U${r}+Q${r}+M${r}+I${r}+E${r}),0,1)`);
  }

  // Seed existing 20261225 sheet tab so duplicate-day suffix (-2) is exercised
  ss.addSheet('20261225');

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

test('Quadratic scoring formula matches every cell of 20261225', () => {
  // Exact 19 rounds x 5 players [bid, won, expectedScore] from Excel export
  const rows = [
    [[3,3,19],[0,0,10],[1,1,11],[5,3,-1],[3,3,19]],
    [[0,2,-2],[3,3,19],[0,0,10],[2,1,0],[3,3,19]],
    [[3,2,1],[1,1,11],[2,2,14],[1,1,11],[2,2,14]],
    [[4,3,2],[2,2,14],[0,0,10],[1,1,11],[1,1,11]],
    [[1,1,11],[1,1,11],[2,2,14],[0,1,0],[1,1,11]],
    [[2,1,0],[3,3,19],[0,0,10],[1,1,11],[0,0,10]],
    [[0,0,10],[1,1,11],[0,0,10],[2,2,14],[0,0,10]],
    [[1,1,11],[1,0,-1],[0,0,10],[1,1,11],[1,1,11]],
    [[0,0,10],[0,0,10],[1,2,1],[0,0,10],[0,0,10]],
    [[0,0,10],[0,0,10],[0,0,10],[1,1,11],[0,0,10]],
    [[1,1,11],[1,1,11],[0,0,10],[0,0,10],[1,0,-1]],
    [[0,0,10],[0,2,-2],[1,0,-1],[1,1,11],[0,0,10]],
    [[0,1,0],[0,0,10],[2,3,2],[0,0,10],[0,0,10]],
    [[1,2,1],[0,0,10],[2,2,14],[0,1,0],[0,0,10]],
    [[2,2,14],[0,0,10],[4,4,26],[1,0,-1],[1,0,-1]],
    [[2,2,14],[0,0,10],[1,0,-1],[3,5,1],[0,0,10]],
    [[1,4,-5],[2,2,14],[1,1,11],[2,0,-4],[1,1,11]],
    [[2,2,14],[3,3,19],[2,2,14],[0,2,-2],[0,0,10]],
    [[3,2,1],[1,1,11],[0,0,10],[5,4,3],[2,3,2]]
  ];
  const players = ['Michael', 'Jeremy', 'Hilary', 'Oliver', '思斯'];
  const totals = [0, 0, 0, 0, 0];

  rows.forEach((round, ri) => {
    round.forEach(([bid, won, expected], p) => {
      const actual = backend.computeRoundScore(bid, won, '10-1-10 Quadratic');
      assert.equal(actual, expected, `20261225 R${ri + 1} ${players[p]} bid=${bid} won=${won}`);
      totals[p] += actual;
    });
  });

  assert.deepEqual(totals, [132, 207, 185, 106, 186]);
  assert.equal(backend.computeWinner(players, totals), 'Jeremy');
});

test('Quadratic scoring formula handles 20251005 (-36 edge case) and 20251004', async () => {
  // Oliver R19 in 20251005: bid 6, won 0 -> 0 - 36 = -36
  assert.equal(backend.computeRoundScore(6, 0, '10-1-10 Quadratic'), -36);
  // Blank cells return 0
  assert.equal(backend.computeRoundScore(null, null, '10-1-10 Quadratic'), 0);
  assert.equal(backend.computeRoundScore(3, '', '10-1-10 Quadratic'), 0);

  // Verify embedded seed data in Index.html matches ALL 6 Excel game totals exactly
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch, 'Index.html must contain a <script> block');

  // Execute Index.html script inside a minimal DOM/localStorage sandbox to test seed totals
  const storage = new Map();
  const sandbox = {
    window: {
      scrollTo: () => {},
      localStorage: {
        getItem: (k) => storage.get(k) ?? null,
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
        get length() { return storage.size; },
        key: (i) => Array.from(storage.keys())[i] ?? null
      }
    },
    localStorage: null,
    document: {
      getElementById: () => ({ innerHTML: '', className: '' }),
      addEventListener: () => {},
      querySelector: () => null
    },
    setTimeout: (fn) => { if (typeof fn === 'function') fn(); return 0; },
    clearTimeout: () => {},
    console
  };
  sandbox.localStorage = sandbox.window.localStorage;
  sandbox.window.document = sandbox.document;
  vm.runInNewContext(scriptMatch[1], sandbox);
  await new Promise((r) => setImmediate(r));

  const dbJson = storage.get('tens_mock_backend_v1');
  assert.ok(dbJson, 'Mock DB should be initialized in localStorage');
  const db = JSON.parse(dbJson);
  const byTab = Object.fromEntries(db.games.map((g) => [g.tabName, g]));

  assert.deepEqual(byTab['20261225'].totals.scores, [132, 207, 185, 106, 186]);
  assert.equal(byTab['20261225'].winner, 'Jeremy');
  assert.deepEqual(byTab['20251005'].totals.scores, [100, 181, 131, 142, 170]);
  assert.equal(byTab['20251005'].winner, 'Orbay');
  assert.deepEqual(byTab['20251004'].totals.scores, [166, 156, 111, 113, 158]);
  assert.equal(byTab['20251004'].winner, '思斯');
  assert.deepEqual(byTab['20180802'].totals.scores, [117, 192, 151, 155, 145]);
  assert.equal(byTab['20180802'].winner, 'Oliver');
  assert.deepEqual(byTab['20180731'].totals.scores, [138, 148, 181, 163, 130]);
  assert.equal(byTab['20180731'].winner, 'Jeremy');
  assert.deepEqual(byTab['20180729'].totals.scores, [161, 175, 170, 155, 109]);
  assert.equal(byTab['20180729'].winner, 'Jeremy');
});

test('Linear scoring formula and Winner tie/empty handling', () => {
  assert.equal(backend.computeRoundScore(0, 0, '1-10-1 Linear'), 10);
  assert.equal(backend.computeRoundScore(3, 3, '1-10-1 Linear'), 13);
  assert.equal(backend.computeRoundScore(2, 4, '1-10-1 Linear'), 4);
  assert.equal(backend.computeRoundScore(2, 0, '1-10-1 Linear'), 0);

  assert.equal(backend.computeWinner(['A', 'B'], [0, 0]), 'N/A');
  assert.equal(backend.computeWinner(['A', 'B'], [150, 150]), 'Draw!');
  assert.equal(backend.computeWinner(['A', 'B', 'C'], [120, 180, 179]), 'B');
});

test('buildUniqueTabName handles duplicate-day suffixes and colIndexToLetter', () => {
  assert.equal(backend.buildUniqueTabName('2026-12-26', ['20261225']), '20261226');
  assert.equal(backend.buildUniqueTabName('2026-12-25', ['20261225']), '20261225-2');
  assert.equal(backend.buildUniqueTabName('2026-12-25', ['20261225', '20261225-2']), '20261225-3');

  assert.equal(backend.colIndexToLetter(1), 'A');
  assert.equal(backend.colIndexToLetter(14), 'N');
  assert.equal(backend.colIndexToLetter(15), 'O');
  assert.equal(backend.colIndexToLetter(25), 'Y');
  assert.equal(backend.colIndexToLetter(26), 'Z');
  assert.equal(backend.colIndexToLetter(27), 'AA');
});

test('Index.html script block parses cleanly and respects 1-card Dealer Hook exemption', () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch, 'Index.html must contain <script>');
  // Syntax check
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1], { filename: 'Index.html' }));

  // Check Dealer Hook exemption for 1-card round is present
  assert.match(scriptMatch[1], /if \(cards === 1\) return null;/);
  // Check modals do not block delegated click events with inline stopPropagation()
  assert.doesNotMatch(html, /class="modal-sheet"[^>]*stopPropagation/);
  // Check UTF-8 charset meta tag is present
  assert.match(html, /<meta charset="utf-8">/i);
});

test('Code.gs createGame, saveRound, updateFirstDealer, addGameNote & Summary updates', () => {
  const ss = createFixtureSpreadsheet();
  installGlobals(ss);

  // 1. Create a 4-player game on an existing date (2026-12-25 -> 20261225-2) with a brand-new player
  const created = backend.createGame({
    dateStr: '2026-12-25',
    players: ['Oliver', '思斯', 'Jeremy', 'Alex'],
    firstDealerIndex: 2
  });
  assert.equal(created.tabName, '20261225-2');

  const gameSheet = ss.getSheetByName('20261225-2');
  assert.ok(gameSheet, 'New game tab should exist');
  // Positioned right after Template (Template is index 2, new tab index 3)
  assert.equal(gameSheet.getIndex(), 3);

  // Player headers C1, G1, K1, O1, S1
  assert.equal(gameSheet.getRange(1, 3).getValue(), 'Oliver');
  assert.equal(gameSheet.getRange(1, 7).getValue(), '思斯');
  assert.equal(gameSheet.getRange(1, 11).getValue(), 'Jeremy');
  assert.equal(gameSheet.getRange(1, 15).getValue(), 'Alex');
  assert.equal(gameSheet.getRange(1, 19).getValue(), '');

  // Initial dealer flags on Row 4
  assert.equal(gameSheet.getRange(4, 6).getValue(), 0);
  assert.equal(gameSheet.getRange(4, 10).getValue(), 0);
  assert.equal(gameSheet.getRange(4, 14).getValue(), 1);
  assert.equal(gameSheet.getRange(4, 18).getValue(), 0);
  assert.equal(gameSheet.getRange(4, 22).getValue(), 0);

  // 4-player adaptation: Winner B3 omits S1/S3 and F5 wraps from R4
  assert.ok(!gameSheet.getRange(3, 2).getFormula().includes('S1'));
  assert.ok(gameSheet.getRange(3, 2).getFormula().includes('O1'));
  assert.equal(gameSheet.getRange(5, 6).getFormula(), '=IF(R4=1,1,0)');
  assert.equal(gameSheet.getRange(5, 22).getValue(), 0);

  // Summary checks: Alex added in col O (15), new game inserted at Row 6
  const summary = ss.getSheetByName('Summary');
  assert.equal(summary.getRange(5, 15).getValue(), 'Alex');
  assert.equal(summary.getRange(6, 3).getValue(), '20261225-2');
  assert.equal(summary.getRange(6, 3).getNumberFormat(), '@');
  assert.equal(summary.getRange(6, 2).getFormula(), '=DATE(2026,12,25)');
  assert.equal(summary.getRange(6, 4).getValue(), '10-1-10 Quadratic');
  assert.equal(summary.getRange(6, 5).getFormula(), '=INDIRECT("\'" & $C6 & "\'!B3")');
  assert.equal(summary.getRange(6, 6).getFormula(), '=MAX(G6:O6)');
  // Row 6 must NOT inherit Row 5's dark green header fill
  assert.equal(summary.getRange(6, 2).getBackground(), '#F6FAF3');
  assert.equal(summary.getRange(7, 2).getBackground(), '#FFFFFF');

  // Merged title/section banners extended through column O (15)
  const mergeB2 = summary.merges.find((m) => m.row === 2 && m.startCol === 2);
  const mergeB4 = summary.merges.find((m) => m.row === 4 && m.startCol === 2);
  assert.equal(mergeB2.endCol, 15);
  assert.equal(mergeB4.endCol, 15);

  // Leaderboard shifted down by 1 row (starts at row 17 now) and formulas cover $G$6:$O$12 and $E$6:$E$12
  assert.equal(summary.getRange(17, 2).getValue(), 'Jeremy');
  assert.match(summary.getRange(17, 3).getFormula(), /\$G\$6:\$O\$12/);
  assert.match(summary.getRange(17, 4).getFormula(), /\$E\$6:\$E\$12/);
  // Brand new player Alex appended to Leaderboard at row 25
  assert.equal(summary.getRange(25, 2).getValue(), 'Alex');
  assert.match(summary.getRange(25, 3).getFormula(), /\$G\$6:\$O\$12/);

  // 2. saveRound writes ONLY Bid/Won cells, leaving Score/Dealer/Check formulas intact
  const origScoreFormula = gameSheet.getRange(4, 3).getFormula();
  const origCheckFormula = gameSheet.getRange(4, 24).getFormula();
  const saved = backend.saveRound({
    tabName: '20261225-2',
    roundIndex: 0,
    bids: [3, 2, 1, 2],
    wons: [3, 2, null, null]
  });
  assert.equal(saved.ok, true);
  assert.equal(gameSheet.getRange(4, 4).getValue(), 3); // D4 bid
  assert.equal(gameSheet.getRange(4, 5).getValue(), 3); // E4 won
  assert.equal(gameSheet.getRange(4, 13).getValue(), ''); // M4 blank won preserved for ISBLANK
  assert.equal(gameSheet.getRange(4, 3).getFormula(), origScoreFormula);
  assert.equal(gameSheet.getRange(4, 24).getFormula(), origCheckFormula);

  // 3. updateFirstDealer & addGameNote
  backend.updateFirstDealer({ tabName: '20261225-2', firstDealerIndex: 0 });
  assert.equal(gameSheet.getRange(4, 6).getValue(), 1);
  assert.equal(gameSheet.getRange(4, 14).getValue(), 0);

  const noted = backend.addGameNote({ tabName: '20261225-2', note: 'Alex won first hand!' });
  assert.equal(noted.game.notes.length, 2);
  assert.equal(noted.game.notes[1], '- Alex won first hand!');

  // 4. getAppData detects active in-progress game
  const appData = backend.getAppData();
  assert.ok(appData.knownPlayers.includes('Alex'));
  assert.equal(appData.activeGames.length, 1);
  assert.equal(appData.activeGames[0].tabName, '20261225-2');

  // 5. deleteGame rejects system sheets
  assert.throws(() => backend.deleteGame({ tabName: 'Summary' }), /system sheet/i);
  assert.throws(() => backend.deleteGame({ tabName: 'Template' }), /system sheet/i);

  // 6. deleteGame deletes the unfinished game, restores Summary row 6 & Leaderboard ranges
  const delRes = backend.deleteGame({ tabName: '20261225-2' });
  assert.equal(delRes.ok, true);
  assert.equal(delRes.deletedTab, '20261225-2');
  assert.equal(ss.getSheetByName('20261225-2'), null);
  assert.equal(summary.getRange(6, 3).getValue(), '20261225');
  assert.equal(summary.getRange(6, 2).getBackground(), '#F6FAF3');
  assert.equal(summary.getRange(7, 2).getBackground(), '#FFFFFF');
  assert.equal(summary.getRange(6, 5).getFormula(), '=INDIRECT("\'" & $C6 & "\'!B3")');
  assert.equal(summary.getRange(6, 6).getFormula(), '=MAX(G6:O6)');
  assert.equal(summary.getRange(16, 2).getValue(), 'Jeremy');
  assert.match(summary.getRange(16, 3).getFormula(), /\$G\$6:\$O\$11/);
  assert.match(summary.getRange(16, 4).getFormula(), /\$E\$6:\$E\$11/);
  assert.equal(delRes.appData.activeGames.length, 0);

  // 7. deleteGame rejects deleting a completed game (all 19 rounds filled)
  const fullGame = backend.createGame({
    dateStr: '2026-12-26',
    players: ['Oliver', '思斯', 'Jeremy'],
    firstDealerIndex: 0
  });
  for (let ri = 0; ri < backend.TOTAL_ROUNDS; ri++) {
    backend.saveRound({
      tabName: fullGame.tabName,
      roundIndex: ri,
      bids: [0, 0, 0],
      wons: [0, 0, 0]
    });
  }
  assert.throws(() => backend.deleteGame({ tabName: fullGame.tabName }), /Completed games cannot be deleted/i);
  assert.ok(ss.getSheetByName(fullGame.tabName), 'Completed game sheet must remain');
  assert.equal(summary.getRange(6, 3).getValue(), fullGame.tabName);
});
