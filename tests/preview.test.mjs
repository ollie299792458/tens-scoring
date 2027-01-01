import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import {
  LocalWorkbook,
  createSeedWorkbook,
  loadWorkbookFromXlsx
} from '../scripts/local-sheet.mjs';
import { createPreviewServer, findLocalXlsx } from '../scripts/preview-server.mjs';

// ---------------------------------------------------------------------------
// Minimal ZIP builder (method 8 deflate) for synthetic .xlsx test fixtures
// ---------------------------------------------------------------------------

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, contentStr] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(contentStr, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, compBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    centralParts.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tens-preview-'));
}

function buildSyntheticXlsx() {
  return buildZip({
    'xl/workbook.xml':
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      '<sheet name="Games" sheetId="1" r:id="rId1"/>' +
      '<sheet name="Scores" sheetId="2" r:id="rId2"/>' +
      '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships>' +
      '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Target="worksheets/sheet2.xml"/>' +
      '</Relationships>',
    'xl/sharedStrings.xml':
      '<?xml version="1.0" encoding="UTF-8"?><sst>' +
      '<si><t>game_id</t></si><si><t>date</t></si><si><t>scoring_system</t></si>' +
      '<si><t>format</t></si><si><t>player_count</t></si><si><t>rounds</t></si><si><t>notes</t></si>' +
      '<si><t>Quadratic</t></si><si><t>1</t></si><si><t>Alice</t></si><si><t>明</t></si>' +
      '</sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData>' +
      '<row r="1">' +
      '<c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c>' +
      '<c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c><c r="G1" t="s"><v>6</v></c>' +
      '</row>' +
      '<row r="2">' +
      '<c r="A2"><v>20261231</v></c><c r="B2"><v>46387</v></c><c r="C2" t="s"><v>7</v></c>' +
      '<c r="D2" t="s"><v>8</v></c><c r="E2"><v>2</v></c><c r="F2"><v>1</v></c>' +
      '</row>' +
      '</sheetData></worksheet>',
    'xl/worksheets/sheet2.xml':
      '<worksheet><sheetData>' +
      '<row r="1">' +
      '<c r="A1" t="s"><v>0</v></c><c r="D1" t="inlineStr"><is><t>player</t></is></c>' +
      '<c r="H1"><f>ARRAYFORMULA(IF(ROW(A:A)=1,"score",""))</f><v>score</v></c>' +
      '</row>' +
      '<row r="2">' +
      '<c r="A2"><v>20261231</v></c><c r="B2"><v>1</v></c><c r="C2"><v>1</v></c>' +
      '<c r="D2" t="s"><v>9</v></c><c r="E2"><v>1</v></c><c r="F2"><v>1</v></c><c r="G2"><v>1</v></c>' +
      '<c r="H2"><v>11</v></c>' +
      '</row>' +
      '<row r="3">' +
      '<c r="A3"><v>20261231</v></c><c r="B3"><v>1</v></c><c r="C3"><v>1</v></c>' +
      '<c r="D3" t="s"><v>10</v></c><c r="E3"><v>0</v></c><c r="F3"><v>0</v></c><c r="G3"><v>0</v></c>' +
      '<c r="H3"><v>10</v></c>' +
      '</row>' +
      '</sheetData></worksheet>'
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('PRV-01: LocalWorkbook JSON persistence round-trips formulas, formats, merges & CJK', () => {
  const dir = makeTempDir();
  const file = path.join(dir, 'sheet.json');
  try {
    const wb = createSeedWorkbook();
    assert.equal(wb.getSheetByName('Games').getLastRow(), 5); // header + 4 sample games
    const h1Before = wb.getSheetByName('Scores').getRange(1, 8).getFormula();
    assert.match(h1Before, /ARRAYFORMULA/);
    wb.saveToFile(file);

    const reloaded = LocalWorkbook.loadFromFile(file);
    assert.equal(reloaded.getSheetByName('Games').getLastRow(), 5);
    assert.equal(reloaded.getSheetByName('Scores').getRange(1, 8).getFormula(), h1Before);
    assert.equal(reloaded.getSheetByName('Games').getRange(2, 1).getNumberFormat(), '@');
    assert.equal(reloaded.getSheetByName('Summary').getRange(13, 2).getValue(), '明');
    assert.ok(reloaded.getSheetByName('Summary').merges.length >= 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PRV-02: loadWorkbookFromXlsx parses shared strings, serial dates, CJK & ARRAYFORMULA', () => {
  const dir = makeTempDir();
  const xlsxPath = path.join(dir, 'sample.xlsx');
  try {
    fs.writeFileSync(xlsxPath, buildSyntheticXlsx());

    const wb = loadWorkbookFromXlsx(xlsxPath);
    const games = wb.getSheetByName('Games');
    const scores = wb.getSheetByName('Scores');
    assert.equal(games.getRange(1, 8).getValue(), 'created_by');
    assert.equal(games.getRange(2, 1).getValue(), '20261231');
    assert.equal(games.getRange(2, 1).getNumberFormat(), '@');
    assert.equal(games.getRange(2, 2).getValue(), '2026-12-31');
    assert.equal(scores.getRange(3, 4).getValue(), '明');
    assert.match(scores.getRange(1, 8).getFormula(), /ARRAYFORMULA/);
    assert.equal(scores.getRange(2, 8).getValue(), ''); // cached formula value cleared
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PRV-03: preview server runs real Code.gs CRUD, locking, Inspector, CSV & Reset over HTTP', async () => {
  const dir = makeTempDir();
  const stateFile = path.join(dir, 'local-sheet.json');
  const srv = await createPreviewServer({ port: 0, stateFilePath: stateFile });

  async function rpc(method, arg, user = 'alice@example.com') {
    const res = await fetch(`${srv.url}/api/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Preview-User': user
      },
      body: JSON.stringify(arg === undefined ? {} : { arg })
    });
    const json = await res.json();
    return { status: res.status, json };
  }

  try {
    // 1. HTML injects bridge without mutating source Index.html
    const htmlRes = await fetch(`${srv.url}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /<script src="\/preview-bridge\.js"><\/script>/);

    // 2. Meta endpoint & initial 4 generic sample games
    const meta = await (await fetch(`${srv.url}/api/_meta`)).json();
    assert.equal(meta.sourceLabel, 'sample seed');
    const initial = await rpc('getAppData');
    assert.equal(initial.status, 200);
    assert.equal(initial.json.games.length, 4);

    // 3. Create game as Alice -> persisted to stateFile
    const created = await rpc('createGame', {
      dateStr: '2026-12-31',
      players: ['Alice', '明'],
      maxCards: 2,
      direction: 'down-up',
      scoringSystem: 'Quadratic'
    }, 'alice@example.com');
    assert.equal(created.status, 200);
    const gid = created.json.gameId;
    assert.equal(created.json.game.createdBy, 'alice@example.com');
    assert.ok(fs.existsSync(stateFile));

    // 4. Bob is blocked from editing Alice's game
    const bobSave = await rpc('saveRound', {
      gameId: gid,
      roundIndex: 0,
      bids: [1, 0],
      wons: [1, 1]
    }, 'bob@example.com');
    assert.equal(bobSave.status, 400);
    assert.match(bobSave.json.error, /locked by alice@example\.com/i);

    // 5. Alice saves R1, rotates lead, adds note, ends early
    const saved = await rpc('saveRound', {
      gameId: gid,
      roundIndex: 0,
      bids: [1, 0],
      wons: [1, 1]
    }, 'alice@example.com');
    assert.equal(saved.status, 200);
    assert.equal(saved.json.game.completedRounds, 1);

    const rotated = await rpc('updateFirstLead', { gameId: gid, firstLeadIndex: 1 }, 'alice@example.com');
    assert.equal(rotated.status, 200);
    assert.equal(rotated.json.game.firstLeadIndex, 1);

    const noted = await rpc('addGameNote', { gameId: gid, note: 'Preview test note' }, 'alice@example.com');
    assert.equal(noted.status, 200);
    assert.deepEqual(noted.json.game.notes, ['- Preview test note']);

    const ended = await rpc('endGameEarly', { gameId: gid }, 'alice@example.com');
    assert.equal(ended.status, 200);
    assert.equal(ended.json.game.inProgress, false);
    assert.equal(ended.json.game.totalRounds, 1);

    // 6. Create another game & delete it
    const wip2 = await rpc('createGame', {
      dateStr: '2026-12-31',
      players: ['Alice', '明'],
      maxCards: 1
    }, 'alice@example.com');
    const del = await rpc('deleteGame', { gameId: wip2.json.gameId }, 'alice@example.com');
    assert.equal(del.status, 200);

    // 6b. In-progress game created by Alice is read-only when viewed as Bob
    const wipOwner = await rpc('createGame', {
      dateStr: '2026-12-31',
      players: ['Alice', 'Bob'],
      maxCards: 2
    }, 'alice@example.com');
    assert.equal(wipOwner.status, 200);
    const asBob = await rpc('getGame', wipOwner.json.gameId, 'bob@example.com');
    assert.equal(asBob.status, 200);
    assert.equal(asBob.json.inProgress, true);
    assert.equal(asBob.json.canEdit, false);
    assert.equal(asBob.json.lockReason, 'other_user');
    await rpc('deleteGame', { gameId: wipOwner.json.gameId }, 'alice@example.com');
    assert.equal(del.json.ok, true);

    // 7. Import game
    const imp = await rpc('importGame', {
      dateStr: '2026-12-30',
      players: ['Alice', '明'],
      format: '1',
      rounds: [{ cards: 1, bids: [1, 0], wons: [1, 0] }]
    }, 'alice@example.com');
    assert.equal(imp.status, 200);
    assert.equal(imp.json.game.createdBy, 'alice@example.com');

    // 8. Inspector HTML, JSON snapshot & CSV downloads for all 3 sheets
    const sheetHtml = await fetch(`${srv.url}/sheet`);
    assert.equal(sheetHtml.status, 200);
    assert.match(await sheetHtml.text(), /Local Sheet Inspector/);

    const snap = await (await fetch(`${srv.url}/api/_sheet`, { headers: { 'X-Preview-User': 'alice@example.com' } })).json();
    assert.equal(snap.gamesRowCount, 6); // 4 seed + 1 ended + 1 imported
    assert.match(snap.h1Formula, /ARRAYFORMULA/);

    for (const tab of ['Games', 'Scores', 'Summary']) {
      const csvRes = await fetch(`${srv.url}/api/_csv/${tab}`);
      assert.equal(csvRes.status, 200);
      assert.ok((await csvRes.text()).length > 0);
    }

    // 9. Unknown method returns 404; invalid JSON body returns 400
    const unknownRes = await fetch(`${srv.url}/api/doesNotExist`, { method: 'POST', body: '{}' });
    assert.equal(unknownRes.status, 404);
    const badJsonRes = await fetch(`${srv.url}/api/getGame`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid'
    });
    assert.equal(badJsonRes.status, 400);

    // 10. Reset restores 4 generic sample games
    const resetRes = await fetch(`${srv.url}/api/_reset`, { method: 'POST' });
    assert.equal(resetRes.status, 200);
    const afterReset = await rpc('getAppData');
    assert.equal(afterReset.json.games.length, 4);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PRV-04: preview-bridge.js chains handlers immutably, simulates offline/slow & mounts harness bar', async () => {
  const dir = makeTempDir();
  const stateFile = path.join(dir, 'local-sheet.json');
  const srv = await createPreviewServer({ port: 0, stateFilePath: stateFile });
  try {
    const bridgeCode = await (await fetch(`${srv.url}/preview-bridge.js`)).text();

    const storage = new Map();
    storage.set('tens_session_v1', '{"view":"home"}');
    storage.set('tens_preview_user_v1', 'bob@example.com');
    storage.set('tens_preview_net_v1', 'fast');

    const fetchCalls = [];
    const timeoutDelays = [];
    let reloaded = false;
    const elementsById = new Map();
    const createdNodes = [];

    function makeNode(tag) {
      const listeners = {};
      const node = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        value: '',
        href: '',
        target: '',
        rel: '',
        title: '',
        disabled: false,
        children: [],
        firstChild: null,
        selected: false,
        appendChild(child) {
          this.children.push(child);
          if (!this.firstChild) this.firstChild = child;
          if (child.id) elementsById.set(child.id, child);
          return child;
        },
        insertBefore(child) {
          this.children.unshift(child);
          this.firstChild = child;
          if (child.id) elementsById.set(child.id, child);
          return child;
        },
        addEventListener(evt, fn) {
          listeners[evt] = listeners[evt] || [];
          listeners[evt].push(fn);
        },
        trigger(evt) {
          (listeners[evt] || []).forEach((fn) => fn());
        }
      };
      createdNodes.push(node);
      return node;
    }

    const body = makeNode('body');
    const head = makeNode('head');

    const sandbox = {
      window: {
        location: { reload: () => { reloaded = true; } }
      },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
        get length() { return storage.size; },
        key: (i) => Array.from(storage.keys())[i] ?? null
      },
      document: {
        readyState: 'complete',
        head,
        body,
        getElementById: (id) => elementsById.get(id) || null,
        createElement: makeNode,
        addEventListener: () => {}
      },
      fetch: (url, opts = {}) => {
        fetchCalls.push({ url, opts });
        if (url === '/api/_meta') {
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ sourceLabel: 'sample seed' }) });
        }
        if (url === '/api/_reset') {
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
        }
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ method: url }) });
      },
      setTimeout: (fn, ms) => { timeoutDelays.push(ms); fn(); return 1; },
      clearTimeout: () => {},
      console
    };
    vm.runInNewContext(bridgeCode, sandbox);

    // Harness bar mounted with user selector, net selector, Inspect link & Reset button
    const bar = elementsById.get('tens-harness-bar');
    assert.ok(bar, 'Harness bar should mount');
    assert.ok(bar.children.some((c) => c.tagName === 'A' && c.href === '/sheet'));
    const resetBtn = bar.children.find((c) => c.tagName === 'BUTTON' && c.textContent === 'Reset Sheet');
    assert.ok(resetBtn);

    // Two concurrent chained runners keep independent handlers & send X-Preview-User
    const results = {};
    const baseRun = sandbox.window.google.script.run;
    baseRun.withSuccessHandler((r) => { results.a = r; }).getAppData();
    baseRun.withSuccessHandler((r) => { results.b = r; }).getGame('G1');
    await new Promise((r) => setImmediate(r));
    assert.equal(results.a.method, '/api/getAppData');
    assert.equal(results.b.method, '/api/getGame');
    const rpcCalls = fetchCalls.filter((c) => c.url.startsWith('/api/get'));
    assert.equal(rpcCalls[0].opts.headers['X-Preview-User'], 'bob@example.com');
    assert.equal(rpcCalls[1].opts.headers['X-Preview-User'], 'bob@example.com');

    // Slow mode uses 800ms delay and is the default when NET_KEY is unset
    timeoutDelays.length = 0;
    storage.delete('tens_preview_net_v1');
    baseRun.withSuccessHandler(() => {}).getAppData();
    await new Promise((r) => setImmediate(r));
    assert.ok(timeoutDelays.includes(800));

    // Offline mode rejects without calling fetch
    const callsBeforeOffline = fetchCalls.length;
    storage.set('tens_preview_net_v1', 'offline');
    let offlineErr = null;
    baseRun.withFailureHandler((e) => { offlineErr = e; }).getAppData();
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.length, callsBeforeOffline);
    assert.match(offlineErr.message, /offline/i);

    // Reset button calls /api/_reset, clears app drafts, keeps user/net prefs, and reloads
    resetBtn.trigger('click');
    await new Promise((r) => setImmediate(r));
    assert.ok(fetchCalls.some((c) => c.url === '/api/_reset'));
    assert.equal(storage.has('tens_session_v1'), false);
    assert.equal(storage.get('tens_preview_user_v1'), 'bob@example.com');
    assert.equal(storage.get('tens_preview_net_v1'), 'offline');
    assert.equal(reloaded, true);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PRV-05: preview server persists edits across restarts & resets back to --xlsx source', async () => {
  const dir = makeTempDir();
  const stateFile = path.join(dir, 'persist.json');
  const xlsxPath = path.join(dir, 'fixture.xlsx');
  fs.writeFileSync(xlsxPath, buildSyntheticXlsx());

  try {
    // 1. Seed from xlsx & create an extra game
    const srv1 = await createPreviewServer({ port: 0, xlsxPath, stateFilePath: stateFile });
    const createRes = await fetch(`${srv1.url}/api/createGame`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Preview-User': 'alice@example.com' },
      body: JSON.stringify({ arg: { dateStr: '2026-12-31', players: ['Alice', '明'], maxCards: 1 } })
    });
    assert.equal(createRes.status, 200);
    await srv1.close();

    // 2. Restart pointing at same stateFile -> extra game persists
    const srv2 = await createPreviewServer({ port: 0, xlsxPath, stateFilePath: stateFile });
    const afterRestart = await (await fetch(`${srv2.url}/api/getAppData`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    })).json();
    assert.equal(afterRestart.games.length, 2); // 1 from xlsx + 1 created before restart

    // 3. Reset restores exact original xlsx game list (1 game)
    await fetch(`${srv2.url}/api/_reset`, { method: 'POST' });
    const afterReset = await (await fetch(`${srv2.url}/api/getAppData`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    })).json();
    assert.equal(afterReset.games.length, 1);
    assert.equal(afterReset.games[0].gameId, '20261231');
    await srv2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PRV-06: findLocalXlsx prefers local-sheet.xlsx, skips temp lock files & falls back alphabetically', () => {
  const dir = makeTempDir();
  try {
    assert.equal(findLocalXlsx(dir), null);

    // Ignores Excel temp lock files
    fs.writeFileSync(path.join(dir, '~$temp.xlsx'), 'lock');
    assert.equal(findLocalXlsx(dir), null);

    // Alphabetical fallback across regular *.xlsx files
    fs.writeFileSync(path.join(dir, 'z-export.xlsx'), 'z');
    fs.writeFileSync(path.join(dir, 'a-export.xlsx'), 'a');
    assert.equal(findLocalXlsx(dir), path.join(dir, 'a-export.xlsx'));

    // Prefers local-sheet.xlsx when present
    fs.writeFileSync(path.join(dir, 'local-sheet.xlsx'), 'local');
    assert.equal(findLocalXlsx(dir), path.join(dir, 'local-sheet.xlsx'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
