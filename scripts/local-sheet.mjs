import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';

const DEFAULT_INDEX_PATH = path.resolve(import.meta.dirname, '..', 'apps-script', 'Index.html');
const DEFAULT_CODE_GS_PATH = path.resolve(import.meta.dirname, '..', 'apps-script', 'Code.gs');

export const SCORES_HEADER_FORMULA =
  '=ARRAYFORMULA(IF(ROW(A:A)=1, "score", IF((A:A="")+(E:E="")+(F:F=""), "", ' +
  'IF(VLOOKUP(TO_TEXT(A:A), {ARRAYFORMULA(TO_TEXT(Games!A:A)), Games!C:C}, 2, FALSE)="Linear", ' +
  'IF(E:E=F:F, 10+E:E, F:F), ' +
  'IF(E:E=F:F, 10+E:E^2, F:F-(F:F-E:E)^2)))))';

const COLOR_HEADER_BG = '#316A41';
const COLOR_HEADER_FG = '#FFFFFF';
const COLOR_SECTION_BG = '#D1E7D3';

// ---------------------------------------------------------------------------
// Persistent In-Memory Google Apps Script Spreadsheet Model
// ---------------------------------------------------------------------------

function makeCell(value = '', formula = '') {
  return { value, formula, bg: '#FFFFFF', fg: '#000000', weight: 'normal', numFmt: '', align: '' };
}

export class LocalRange {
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
    while (rowArr.length < c) rowArr.push(makeCell());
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

export class LocalSheet {
  constructor(name) {
    this.name = name;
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
        if (row[c] && (row[c].value !== '' || row[c].formula !== '') && c + 1 > max) {
          max = c + 1;
        }
      }
    }
    return max;
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    return new LocalRange(this, row, col, numRows, numCols);
  }
  _inherit(rowIndex) {
    const ref = this.grid[rowIndex - 2] || [];
    return ref.map((c) => ({
      value: '',
      formula: '',
      bg: c.bg,
      fg: c.fg,
      weight: c.weight,
      numFmt: c.numFmt,
      align: c.align
    }));
  }
  insertRowBefore(rowIndex) { this.grid.splice(rowIndex - 1, 0, this._inherit(rowIndex)); }
  insertRowsBefore(rowIndex, count) {
    const rows = Array.from({ length: count }, () => this._inherit(rowIndex));
    this.grid.splice(rowIndex - 1, 0, ...rows);
  }
  insertRowAfter(rowIndex) { this.grid.splice(rowIndex, 0, this._inherit(rowIndex + 1)); }
  deleteRow(rowIndex) { this.grid.splice(rowIndex - 1, 1); }
  deleteRows(rowIndex, count) { this.grid.splice(rowIndex - 1, count); }

  toJSON() {
    const lastRow = this.getLastRow();
    const lastCol = this.getLastColumn();
    const rows = [];
    for (let r = 0; r < lastRow; r++) {
      const src = this.grid[r] || [];
      const row = [];
      for (let c = 0; c < lastCol; c++) {
        const cell = src[c];
        if (!cell) {
          row.push(makeCell());
        } else {
          row.push({
            value: cell.value,
            formula: cell.formula,
            bg: cell.bg,
            fg: cell.fg,
            weight: cell.weight,
            numFmt: cell.numFmt,
            align: cell.align
          });
        }
      }
      rows.push(row);
    }
    return { name: this.name, rows, merges: this.merges.slice() };
  }

  static fromJSON(data) {
    const s = new LocalSheet(data.name);
    s.merges = Array.isArray(data.merges) ? data.merges.map((m) => ({ ...m })) : [];
    s.grid = (data.rows || []).map((row) =>
      row.map((cell) => ({
        value: cell && cell.value !== undefined ? cell.value : '',
        formula: cell && cell.formula ? cell.formula : '',
        bg: (cell && cell.bg) || '#FFFFFF',
        fg: (cell && cell.fg) || '#000000',
        weight: (cell && cell.weight) || 'normal',
        numFmt: (cell && cell.numFmt) || '',
        align: (cell && cell.align) || ''
      }))
    );
    return s;
  }
}

export class LocalWorkbook {
  constructor(name = 'Tens Scores (Local Copy)', timeZone = 'Europe/London', sourceLabel = 'sample seed') {
    this.name = name;
    this.timeZone = timeZone;
    this.sourceLabel = sourceLabel;
    this.sheets = [];
  }
  getName() { return this.name; }
  getSpreadsheetTimeZone() { return this.timeZone; }
  getSheets() { return this.sheets.slice(); }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }
  addSheet(name) {
    const s = new LocalSheet(name);
    this.sheets.push(s);
    return s;
  }
  insertSheet(name) {
    return this.getSheetByName(name) || this.addSheet(name);
  }
  toJSON() {
    return {
      version: 1,
      name: this.name,
      timeZone: this.timeZone,
      sourceLabel: this.sourceLabel,
      savedAt: new Date().toISOString(),
      sheets: this.sheets.map((s) => s.toJSON())
    };
  }
  static fromJSON(data) {
    const wb = new LocalWorkbook(
      data.name || 'Tens Scores (Local Copy)',
      data.timeZone || 'Europe/London',
      data.sourceLabel || 'local file'
    );
    wb.sheets = (data.sheets || []).map((s) => LocalSheet.fromJSON(s));
    return wb;
  }
  saveToFile(filePath) {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.toJSON(), null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }
  static loadFromFile(filePath) {
    const raw = fs.readFileSync(filePath, 'utf8');
    return LocalWorkbook.fromJSON(JSON.parse(raw));
  }
}

// ---------------------------------------------------------------------------
// Zero-Dependency ZIP + XLSX Reader (Node built-in zlib only)
// ---------------------------------------------------------------------------

function readZipEntries(buf) {
  // Locate End of Central Directory record (signature 0x06054b50)
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid XLSX/ZIP file: EOCD signature not found.');
  }
  const cdCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();

  let off = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory entry.');
    }
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localHeaderOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    off += 46 + nameLen + extraLen + commentLen;

    entries.set(name, () => {
      if (buf.readUInt32LE(localHeaderOff) !== 0x04034b50) {
        throw new Error(`Invalid ZIP local header for ${name}`);
      }
      const lNameLen = buf.readUInt16LE(localHeaderOff + 26);
      const lExtraLen = buf.readUInt16LE(localHeaderOff + 28);
      const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
      const compData = buf.subarray(dataStart, dataStart + compSize);
      if (method === 0) return compData;
      if (method === 8) return zlib.inflateRawSync(compData);
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    });
  }
  return entries;
}

function decodeXmlEntities(str) {
  return String(str || '').replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, entity) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity.startsWith('#x')) return String.fromCodePoint(parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return String.fromCodePoint(parseInt(entity.slice(1), 10));
    return _;
  });
}

function parseXmlAttributes(attrStr) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2]);
  }
  return attrs;
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx;
}

function excelSerialToIso(serial) {
  const num = Number(serial);
  if (!Number.isFinite(num)) return String(serial || '');
  // Excel epoch: 1899-12-30 UTC (handles Excel 1900 leap year bug)
  const ms = Math.round((num - 25569) * 86400 * 1000);
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseSharedStrings(xml) {
  const strings = [];
  const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(xml)) !== null) {
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let out = '';
    let tm;
    while ((tm = tRe.exec(m[1])) !== null) {
      out += decodeXmlEntities(tm[1]);
    }
    strings.push(out);
  }
  return strings;
}

function parseWorksheetCells(xml, sharedStrings, sheetName) {
  const sheet = new LocalSheet(sheetName);
  const cellRe = /<c\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let cm;
  while ((cm = cellRe.exec(xml)) !== null) {
    const attrs = parseXmlAttributes(cm[1]);
    const inner = cm[2] || '';
    const refMatch = /^([A-Z]+)(\d+)$/.exec(attrs.r || '');
    if (!refMatch) continue;
    const col = colLettersToIndex(refMatch[1]);
    const row = Number(refMatch[2]);
    const type = attrs.t || '';

    const fMatch = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(inner);
    const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner);
    const formula = fMatch ? `=${decodeXmlEntities(fMatch[1])}` : '';

    let value = '';
    if (type === 's' && vMatch) {
      value = sharedStrings[Number(vMatch[1])] ?? '';
    } else if (type === 'inlineStr') {
      const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
      let out = '';
      let tm;
      while ((tm = tRe.exec(inner)) !== null) out += decodeXmlEntities(tm[1]);
      value = out;
    } else if (type === 'str' && vMatch) {
      value = decodeXmlEntities(vMatch[1]);
    } else if (type === 'b' && vMatch) {
      value = vMatch[1] === '1';
    } else if (vMatch) {
      const raw = decodeXmlEntities(vMatch[1]);
      const n = Number(raw);
      value = raw !== '' && Number.isFinite(n) ? n : raw;
    }

    const range = sheet.getRange(row, col);
    if (formula) {
      const cell = range._ensure(row, col);
      cell.formula = formula;
      cell.value = value !== '' ? value : formula;
    } else if (value !== '') {
      range.setValue(value);
    }
  }
  return sheet;
}

export function loadWorkbookFromXlsx(xlsxPath, timeZone = 'Europe/London') {
  const buf = fs.readFileSync(xlsxPath);
  const entries = readZipEntries(buf);

  const wbEntry = entries.get('xl/workbook.xml');
  const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
  if (!wbEntry || !relsEntry) {
    throw new Error('Invalid XLSX file: missing xl/workbook.xml or relationships.');
  }

  const wbXml = wbEntry().toString('utf8');
  const relsXml = relsEntry().toString('utf8');
  const ssEntry = entries.get('xl/sharedStrings.xml');
  const sharedStrings = ssEntry ? parseSharedStrings(ssEntry().toString('utf8')) : [];

  const relTargets = new Map();
  const relRe = /<Relationship\s+([^>]*?)\/>/g;
  let rm;
  while ((rm = relRe.exec(relsXml)) !== null) {
    const attrs = parseXmlAttributes(rm[1]);
    if (attrs.Id && attrs.Target) {
      const target = attrs.Target.startsWith('/')
        ? attrs.Target.slice(1)
        : (attrs.Target.startsWith('xl/') ? attrs.Target : `xl/${attrs.Target}`);
      relTargets.set(attrs.Id, target);
    }
  }

  const wb = new LocalWorkbook(
    path.basename(xlsxPath, path.extname(xlsxPath)),
    timeZone,
    path.basename(xlsxPath)
  );

  const sheetRe = /<sheet\s+([^>]*?)\/>/g;
  let sm;
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    const attrs = parseXmlAttributes(sm[1]);
    const sheetName = attrs.name;
    const rid = attrs['r:id'];
    const targetPath = relTargets.get(rid);
    const getXml = targetPath ? entries.get(targetPath) : null;
    if (!sheetName || !getXml) continue;
    const sheet = parseWorksheetCells(getXml().toString('utf8'), sharedStrings, sheetName);

    // Normalize Games sheet types (text game_id, YYYY-MM-DD date string)
    if (sheetName === 'Games') {
      const lastRow = sheet.getLastRow();
      for (let r = 2; r <= lastRow; r++) {
        const idCell = sheet.getRange(r, 1);
        const rawId = idCell.getValue();
        if (rawId !== '') {
          idCell.setValue(String(rawId).trim());
          idCell.setNumberFormat('@');
        }
        const dateCell = sheet.getRange(r, 2);
        const rawDate = dateCell.getValue();
        if (typeof rawDate === 'number' && rawDate > 20000 && rawDate < 80000) {
          dateCell.setValue(excelSerialToIso(rawDate));
        }
      }
      if (!String(sheet.getRange(1, 8).getValue() || '').trim()) {
        sheet.getRange(1, 8).setValue('created_by')
          .setBackground(COLOR_HEADER_BG).setFontColor(COLOR_HEADER_FG).setFontWeight('bold');
      }
    }

    // Normalize Scores sheet (text game_id, leave col H empty below H1 so H1 ARRAYFORMULA is authoritative)
    if (sheetName === 'Scores') {
      const lastRow = sheet.getLastRow();
      for (let r = 2; r <= lastRow; r++) {
        const idCell = sheet.getRange(r, 1);
        const rawId = idCell.getValue();
        if (rawId !== '') {
          idCell.setValue(String(rawId).trim());
          idCell.setNumberFormat('@');
        }
        // Clear cached Excel formula values in col H so local preview computes scores cleanly
        const hCell = sheet.getRange(r, 8)._ensure(r, 8);
        hCell.value = '';
        hCell.formula = '';
      }
      const h1 = sheet.getRange(1, 8);
      if (!String(h1.getFormula() || '').toUpperCase().includes('ARRAYFORMULA')) {
        h1.setFormula(SCORES_HEADER_FORMULA)
          .setBackground(COLOR_HEADER_BG).setFontColor(COLOR_HEADER_FG).setFontWeight('bold');
      }
    }

    wb.sheets.push(sheet);
  }

  return wb;
}

// ---------------------------------------------------------------------------
// Seed Workbook Builder (extracts the 12 games from apps-script/Index.html)
// ---------------------------------------------------------------------------

export function extractSeedDatabaseFromIndex(indexHtmlPath = DEFAULT_INDEX_PATH) {
  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (!scriptMatch) {
    throw new Error('Could not find <script> in apps-script/Index.html');
  }
  const instrumented = scriptMatch[1].replace(
    '// Boot\n  refreshAppData();',
    'globalThis.__seedDb = createSeedDatabase();'
  );
  const noop = () => {};
  const sandbox = {
    window: { scrollTo: noop, addEventListener: noop, localStorage: { getItem: () => null, setItem: noop, removeItem: noop, length: 0, key: () => null } },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop, length: 0, key: () => null },
    document: {
      visibilityState: 'visible',
      getElementById: () => null,
      addEventListener: noop,
      querySelector: () => null,
      querySelectorAll: () => []
    },
    navigator: {},
    setTimeout: () => 0,
    clearTimeout: noop,
    requestAnimationFrame: () => 0,
    console
  };
  vm.runInNewContext(instrumented, sandbox);
  return JSON.parse(JSON.stringify(sandbox.__seedDb));
}

export function createSeedWorkbook(timeZone = 'Europe/London') {
  const seed = extractSeedDatabaseFromIndex();
  const wb = new LocalWorkbook('Tens Scores (Local Copy)', timeZone, 'sample seed');

  const summary = wb.addSheet('Summary');
  summary.getRange(2, 2).setValue('Tens (Contract Whist) — Career Summary')
    .setBackground(COLOR_HEADER_BG).setFontColor(COLOR_HEADER_FG).setFontWeight('bold');
  summary.getRange(2, 2, 1, 18).merge();
  summary.getRange(4, 2).setValue('Player Career Leaderboard').setBackground(COLOR_SECTION_BG).setFontWeight('bold');
  summary.getRange(4, 2, 1, 9).merge();
  ['Player', 'Games Played', 'Wins', 'Win Rate', 'Average Score', 'Highest Score', 'Lowest Score', 'Total Score', 'Bid Accuracy %']
    .forEach((h, i) => summary.getRange(5, 2 + i).setValue(h).setBackground(COLOR_HEADER_BG).setFontColor(COLOR_HEADER_FG).setFontWeight('bold'));
  seed.knownPlayers.forEach((p, idx) => summary.getRange(6 + idx, 2).setValue(p));
  summary.getRange(19, 2).setValue('Game Log').setBackground(COLOR_SECTION_BG).setFontWeight('bold');
  summary.getRange(19, 2, 1, 18).merge();
  ['Date', 'Game ID', 'Format', 'Scoring', 'Status', 'Winner', 'Winning Score', ...seed.knownPlayers]
    .forEach((h, i) => summary.getRange(20, 2 + i).setValue(h).setBackground(COLOR_HEADER_BG).setFontColor(COLOR_HEADER_FG).setFontWeight('bold'));

  const gamesSheet = wb.addSheet('Games');
  gamesSheet.getRange(1, 1, 1, 8)
    .setValues([['game_id', 'date', 'scoring_system', 'format', 'player_count', 'rounds', 'notes', 'created_by']])
    .setBackground(COLOR_HEADER_BG).setFontColor(COLOR_HEADER_FG).setFontWeight('bold');

  const scoresSheet = wb.addSheet('Scores');
  scoresSheet.getRange(1, 1, 1, 7)
    .setValues([['game_id', 'round_index', 'cards', 'player', 'bid', 'won', 'lead']])
    .setBackground(COLOR_HEADER_BG).setFontColor(COLOR_HEADER_FG).setFontWeight('bold');
  scoresSheet.getRange(1, 8).setFormula(SCORES_HEADER_FORMULA)
    .setBackground(COLOR_HEADER_BG).setFontColor(COLOR_HEADER_FG).setFontWeight('bold');

  // Seed oldest -> newest (matching append-only Google Sheet layout)
  const oldestFirst = seed.games.slice().reverse();
  const gameRows = [];
  const scoreRows = [];
  oldestFirst.forEach((g) => {
    const notesStr = (g.notes || []).join('\n');
    gameRows.push([String(g.gameId), g.dateStr, g.scoringSystem, g.format, g.playerCount, g.rounds.length, notesStr, '']);
    g.rounds.forEach((r, ri) => {
      g.players.forEach((p, pi) => {
        scoreRows.push([
          String(g.gameId),
          ri + 1,
          r.cards,
          p,
          r.bids[pi] === null || r.bids[pi] === undefined ? '' : r.bids[pi],
          r.wons[pi] === null || r.wons[pi] === undefined ? '' : r.wons[pi],
          pi === r.leadIndex ? 1 : 0
        ]);
      });
    });
  });

  if (gameRows.length > 0) {
    gamesSheet.getRange(2, 1, gameRows.length, 8).setValues(gameRows);
    gamesSheet.getRange(2, 1, gameRows.length, 1).setNumberFormat('@');
  }
  if (scoreRows.length > 0) {
    scoresSheet.getRange(2, 1, scoreRows.length, 7).setValues(scoreRows);
    scoresSheet.getRange(2, 1, scoreRows.length, 1).setNumberFormat('@');
  }
  return wb;
}

// ---------------------------------------------------------------------------
// Sheet Inspector Snapshot & CSV Export
// ---------------------------------------------------------------------------

function computeScoreFallback(bid, won, scoringSystem) {
  if (bid === '' || bid === null || bid === undefined || won === '' || won === null || won === undefined) {
    return '';
  }
  const b = Number(bid);
  const w = Number(won);
  if (!Number.isFinite(b) || !Number.isFinite(w)) return '';
  if (String(scoringSystem || 'Quadratic').toLowerCase().includes('linear')) {
    return (b === w ? 10 : 0) + w;
  }
  if (b === w) return 10 + w * w;
  const diff = w - b;
  return w - diff * diff;
}

export function buildSheetSnapshot(workbook, appData = null) {
  const gamesSheet = workbook.getSheetByName('Games');
  const scoresSheet = workbook.getSheetByName('Scores');
  const scoringByGame = new Map();

  const gamesRows = [];
  if (gamesSheet && gamesSheet.getLastRow() >= 1) {
    const lr = gamesSheet.getLastRow();
    const lc = Math.max(8, gamesSheet.getLastColumn());
    const vals = gamesSheet.getRange(1, 1, lr, lc).getValues();
    for (let r = 0; r < vals.length; r++) {
      if (r >= 1 && vals[r][0] !== '') {
        scoringByGame.set(String(vals[r][0]).trim(), String(vals[r][2] || 'Quadratic'));
      }
      gamesRows.push(vals[r]);
    }
  }

  const scoresRows = [];
  let h1Formula = '';
  if (scoresSheet && scoresSheet.getLastRow() >= 1) {
    h1Formula = String(scoresSheet.getRange(1, 8).getFormula() || '');
    const lr = scoresSheet.getLastRow();
    const lc = Math.max(8, scoresSheet.getLastColumn());
    const vals = scoresSheet.getRange(1, 1, lr, lc).getValues();
    for (let r = 0; r < vals.length; r++) {
      const row = vals[r].slice();
      if (r === 0) {
        row[7] = 'score (ARRAYFORMULA)';
      } else {
        const gid = String(row[0] || '').trim();
        row[7] = computeScoreFallback(row[4], row[5], scoringByGame.get(gid) || 'Quadratic');
      }
      scoresRows.push(row);
    }
  }

  const summaryData = appData ? {
    leaderboard: appData.leaderboard || [],
    games: appData.games || []
  } : null;

  const timingsSheet = workbook.getSheetByName('Timings');
  const timingsRows = [];
  if (timingsSheet && timingsSheet.getLastRow() >= 1) {
    const tlr = timingsSheet.getLastRow();
    const tlc = Math.max(5, timingsSheet.getLastColumn());
    const tvals = timingsSheet.getRange(1, 1, tlr, tlc).getValues();
    for (let r = 0; r < tvals.length; r++) {
      timingsRows.push(tvals[r]);
    }
  }

  return {
    name: workbook.getName(),
    sourceLabel: workbook.sourceLabel,
    timeZone: workbook.getSpreadsheetTimeZone(),
    h1Formula,
    gamesRowCount: Math.max(0, gamesRows.length - 1),
    scoresRowCount: Math.max(0, scoresRows.length - 1),
    games: gamesRows,
    scores: scoresRows,
    timings: timingsRows,
    summary: summaryData
  };
}

function escapeCsvCell(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportSheetCsv(workbook, sheetName) {
  const sheet = workbook.getSheetByName(sheetName);
  if (!sheet) throw new Error(`Sheet not found: ${sheetName}`);
  const lr = sheet.getLastRow();
  const lc = sheet.getLastColumn();
  if (lr === 0 || lc === 0) return '';
  const vals = sheet.getRange(1, 1, lr, lc).getValues();
  return vals.map((row) => row.map(escapeCsvCell).join(',')).join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Load apps-script/Code.gs into an isolated VM wired to LocalWorkbook
// ---------------------------------------------------------------------------

export function loadCodeGsRuntime(workbook, { codeGsPath = DEFAULT_CODE_GS_PATH, onFlush } = {}) {
  const code = fs.readFileSync(codeGsPath, 'utf8');
  let activeEmail = '';

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    isFinite,
    parseInt,
    parseFloat,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => workbook,
      flush: () => { if (typeof onFlush === 'function') onFlush(); }
    },
    LockService: {
      getDocumentLock: () => ({
        waitLock: () => {},
        releaseLock: () => {}
      })
    },
    Session: {
      getActiveUser: () => ({
        getEmail: () => activeEmail
      })
    },
    Utilities: {
      formatDate: (dateObj, tz, fmt) => {
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: tz || 'UTC',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit'
        }).formatToParts(dateObj);
        const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
        if (fmt === 'yyyy-MM-dd') return `${get('year')}-${get('month')}-${get('day')}`;
        return dateObj.toISOString();
      }
    }
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { filename: codeGsPath });

  return {
    setActiveEmail(email) {
      activeEmail = String(email || '').trim().toLowerCase();
    },
    call(method, arg) {
      const fn = ctx[method];
      if (typeof fn !== 'function') {
        throw new Error(`Unknown backend method: ${method}`);
      }
      const result = arg === undefined ? fn() : fn(arg);
      return result === undefined ? null : JSON.parse(JSON.stringify(result));
    }
  };
}
