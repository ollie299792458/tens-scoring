import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  LocalWorkbook,
  buildSheetSnapshot,
  createSeedWorkbook,
  exportSheetCsv,
  loadCodeGsRuntime,
  loadWorkbookFromXlsx
} from './local-sheet.mjs';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const INDEX_HTML_PATH = path.join(ROOT_DIR, 'apps-script', 'Index.html');
const CODE_GS_PATH = path.join(ROOT_DIR, 'apps-script', 'Code.gs');
const DEFAULT_STATE_FILE = path.join(ROOT_DIR, '.local-sheet.json');

const ALLOWED_RPC_METHODS = new Set([
  'getAppData',
  'getGame',
  'createGame',
  'saveRound',
  'saveLiveTricks',
  'updateFirstLead',
  'updateFirstDealer',
  'addGameNote',
  'endGameEarly',
  'deleteGame',
  'importGame'
]);

const PREVIEW_BRIDGE_JS = `(function () {
  var USER_KEY = 'tens_preview_user_v1';
  var NET_KEY = 'tens_preview_net_v1';
  var USERS = [
    { label: 'alice@example.com', value: 'alice@example.com' },
    { label: 'bob@example.com', value: 'bob@example.com' },
    { label: 'carol@example.com', value: 'carol@example.com' },
    { label: '(anonymous)', value: '' }
  ];

  function getUser() {
    try { return localStorage.getItem(USER_KEY) || 'alice@example.com'; } catch (e) { return 'alice@example.com'; }
  }
  function setUser(v) {
    try { localStorage.setItem(USER_KEY, v); } catch (e) {}
  }
  function getNet() {
    try { return localStorage.getItem(NET_KEY) || 'slow'; } catch (e) { return 'slow'; }
  }
  function setNet(v) {
    try { localStorage.setItem(NET_KEY, v); } catch (e) {}
  }

  function invokeBackend(method, arg) {
    var netMode = getNet();
    if (netMode === 'offline') {
      return Promise.reject(new Error('Simulated offline mode'));
    }
    var delayMs = netMode === 'slow' ? 800 : 0;
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        fetch('/api/' + encodeURIComponent(method), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Preview-User': getUser()
          },
          body: JSON.stringify(arg === undefined ? {} : { arg: arg })
        })
          .then(function (res) {
            return res.json().then(function (data) {
              if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
              return data;
            });
          })
          .then(resolve, reject);
      }, delayMs);
    });
  }

  function makeRunner(onSuccess, onFailure) {
    var runner = {
      withSuccessHandler: function (fn) { return makeRunner(fn, onFailure); },
      withFailureHandler: function (fn) { return makeRunner(onSuccess, fn); }
    };
    var methods = [
      'getAppData', 'getGame', 'createGame', 'saveRound', 'saveLiveTricks',
      'updateFirstLead', 'updateFirstDealer', 'addGameNote',
      'endGameEarly', 'deleteGame', 'importGame'
    ];
    methods.forEach(function (name) {
      runner[name] = function () {
        var arg = arguments.length > 0 ? arguments[0] : undefined;
        invokeBackend(name, arg).then(
          function (res) { if (typeof onSuccess === 'function') onSuccess(res); },
          function (err) { if (typeof onFailure === 'function') onFailure(err); }
        );
      };
    });
    return runner;
  }

  window.google = window.google || {};
  window.google.script = { run: makeRunner(null, null) };

  function mountHarnessBar() {
    if (document.getElementById('tens-harness-bar')) return;
    var style = document.createElement('style');
    style.textContent =
      '#tens-harness-bar{position:relative;z-index:100;background:#1c2b21;color:#e7f3e7;' +
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:11.5px;' +
      'padding:6px 10px;display:flex;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap;' +
      'border-bottom:1px solid #35523e;}' +
      '#tens-harness-bar .th-badge{background:#2d4a36;border:1px solid #487054;color:#c9ebd0;' +
      'border-radius:6px;padding:2px 7px;font-weight:700;white-space:nowrap;}' +
      '#tens-harness-bar select,#tens-harness-bar button,#tens-harness-bar a{' +
      'background:#283c2e;color:#f3faf4;border:1px solid #4a6b54;border-radius:6px;' +
      'font-size:11px;font-weight:700;padding:3px 7px;cursor:pointer;text-decoration:none;' +
      'font-family:inherit;line-height:1.25;}' +
      '#tens-harness-bar button:hover,#tens-harness-bar a:hover{background:#344f3c;}' +
      '#tens-harness-bar .th-danger{border-color:#8a4949;color:#ffdada;}' +
      '#tens-harness-bar .th-danger:hover{background:#5a2b2b;}';
    document.head.appendChild(style);

    var bar = document.createElement('div');
    bar.id = 'tens-harness-bar';

    var badge = document.createElement('span');
    badge.className = 'th-badge';
    badge.textContent = 'Local Sheet';
    bar.appendChild(badge);

    fetch('/api/_meta').then(function (r) { return r.json(); }).then(function (m) {
      if (m && m.sourceLabel) badge.textContent = 'Local Sheet · ' + m.sourceLabel;
    }).catch(function () {});

    var userSel = document.createElement('select');
    userSel.title = 'Active Google account (X-Preview-User)';
    USERS.forEach(function (u) {
      var opt = document.createElement('option');
      opt.value = u.value;
      opt.textContent = u.label;
      if (u.value === getUser()) opt.selected = true;
      userSel.appendChild(opt);
    });
    userSel.addEventListener('change', function () {
      setUser(userSel.value);
      window.location.reload();
    });
    bar.appendChild(userSel);

    var netSel = document.createElement('select');
    netSel.title = 'Network simulation';
    [
      { value: 'fast', label: 'Net: Fast' },
      { value: 'slow', label: 'Net: Slow 800ms' },
      { value: 'offline', label: 'Net: Offline' }
    ].forEach(function (n) {
      var opt = document.createElement('option');
      opt.value = n.value;
      opt.textContent = n.label;
      if (n.value === getNet()) opt.selected = true;
      netSel.appendChild(opt);
    });
    netSel.addEventListener('change', function () { setNet(netSel.value); });
    bar.appendChild(netSel);

    var inspect = document.createElement('a');
    inspect.href = '/sheet';
    inspect.target = '_blank';
    inspect.rel = 'noopener';
    inspect.textContent = 'Inspect Sheet';
    bar.appendChild(inspect);

    var resetBtn = document.createElement('button');
    resetBtn.className = 'th-danger';
    resetBtn.textContent = 'Reset Sheet';
    resetBtn.addEventListener('click', function () {
      resetBtn.disabled = true;
      resetBtn.textContent = 'Resetting…';
      fetch('/api/_reset', { method: 'POST' })
        .then(function () {
          var keys = [];
          for (var i = 0; i < localStorage.length; i++) {
            var k = localStorage.key(i);
            if (k && k.indexOf('tens_') === 0 && k !== USER_KEY && k !== NET_KEY) {
              keys.push(k);
            }
          }
          keys.forEach(function (k) { localStorage.removeItem(k); });
          window.location.reload();
        })
        .catch(function () {
          resetBtn.disabled = false;
          resetBtn.textContent = 'Reset Sheet';
        });
    });
    bar.appendChild(resetBtn);

    document.body.insertBefore(bar, document.body.firstChild);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountHarnessBar);
  } else {
    mountHarnessBar();
  }
})();
`;

const SHEET_INSPECTOR_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tens — Local Sheet Inspector</title>
<style>
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f3f7f2;color:#1b281e;}
  header{background:#316A41;color:#fff;padding:12px 18px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;}
  h1{margin:0;font-size:17px;}
  .meta{font-size:12px;opacity:.9;}
  .actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}
  button,a.btn{background:rgba(255,255,255,.16);color:#fff;border:1px solid rgba(255,255,255,.28);border-radius:8px;padding:6px 11px;font-size:12.5px;font-weight:700;cursor:pointer;text-decoration:none;}
  button:hover,a.btn:hover{background:rgba(255,255,255,.26);}
  .tabs{display:flex;gap:6px;padding:12px 18px 0;}
  .tab{background:#dde8dc;color:#27442e;border:none;border-radius:8px 8px 0 0;padding:8px 14px;font-weight:800;font-size:13px;cursor:pointer;}
  .tab.active{background:#fff;color:#1f472c;}
  .panel{background:#fff;margin:0 18px 18px;padding:14px;border-radius:0 10px 10px 10px;box-shadow:0 2px 10px rgba(0,0,0,.06);overflow-x:auto;}
  .formula{background:#f1f7f0;border:1px solid #cde0cb;border-radius:8px;padding:8px 10px;font-family:monospace;font-size:11.5px;margin-bottom:12px;word-break:break-all;}
  table{border-collapse:collapse;width:100%;font-size:12.5px;}
  th,td{border:1px solid #dde6dc;padding:5px 8px;text-align:left;white-space:nowrap;font-variant-numeric:tabular-nums;}
  th{background:#316A41;color:#fff;position:sticky;top:0;}
  tr:nth-child(even) td{background:#f8fbf7;}
  .note{font-size:12px;color:#5a6d5e;margin:8px 0;}
</style>
</head>
<body>
<header>
  <div>
    <h1>Local Sheet Inspector</h1>
    <div class="meta" id="meta">Loading…</div>
  </div>
  <div class="actions">
    <button id="refresh">Refresh</button>
    <a class="btn" href="/api/_csv/Games" download="Games.csv">Games CSV</a>
    <a class="btn" href="/api/_csv/Scores" download="Scores.csv">Scores CSV</a>
    <a class="btn" href="/api/_csv/Summary" download="Summary.csv">Summary CSV</a>
    <a class="btn" href="/">← Back to App</a>
  </div>
</header>
<div class="tabs">
  <button class="tab active" data-tab="Games">Games</button>
  <button class="tab" data-tab="Scores">Scores</button>
  <button class="tab" data-tab="Summary">Summary</button>
</div>
<div class="panel" id="panel">Loading…</div>
<script>
(function(){
  var data = null;
  var active = 'Games';
  function esc(s){ return String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function tableHtml(rows){
    if (!rows || !rows.length) return '<div class="note">Empty sheet.</div>';
    var h = '<table><thead><tr>' + rows[0].map(function(c){ return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>';
    for (var r = 1; r < rows.length; r++) {
      h += '<tr>' + rows[r].map(function(c){ return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>';
    }
    return h + '</tbody></table>';
  }
  function render(){
    if (!data) return;
    document.getElementById('meta').textContent =
      data.name + ' (' + data.sourceLabel + ') · ' + data.gamesRowCount + ' games · ' + data.scoresRowCount + ' score rows · ' + data.timeZone;
    var panel = document.getElementById('panel');
    if (active === 'Games') {
      panel.innerHTML = tableHtml(data.games);
    } else if (active === 'Scores') {
      var banner = data.h1Formula ? '<div class="formula"><strong>Scores!H1:</strong> ' + esc(data.h1Formula) + '</div>' : '';
      var rows = data.scores;
      var note = rows.length > 201 ? '<div class="note">Showing last 200 of ' + (rows.length - 1) + ' rows (download CSV for all rows).</div>' : '';
      var slice = rows.length > 201 ? [rows[0]].concat(rows.slice(-200)) : rows;
      panel.innerHTML = banner + note + tableHtml(slice);
    } else {
      var lb = (data.summary && data.summary.leaderboard) || [];
      var lbRows = [['Player','Games','Wins','Win %','Avg','High','Low','Total','Bid Acc %']];
      lb.forEach(function(p){
        lbRows.push([p.player, p.gamesPlayed, p.wins, (p.winRate*100).toFixed(1)+'%', p.avgScore.toFixed(1), p.highScore, p.lowScore, p.totalScore, (p.bidAccuracy*100).toFixed(1)+'%']);
      });
      var gm = (data.summary && data.summary.games) || [];
      var gRows = [['Date','Game ID','Format','Scoring','Status','Winner','Winning Score','Created By']];
      gm.forEach(function(g){
        gRows.push([g.dateStr, g.gameId, g.format, g.scoringSystem, g.inProgress ? ('In Progress ('+g.completedRounds+'/'+g.totalRounds+')') : 'Complete', g.winner, g.winningScore, g.createdBy || '']);
      });
      panel.innerHTML = '<h3 style="margin-top:0">Career Leaderboard (Complete games only; Bid Acc % all scored rounds)</h3>' + tableHtml(lbRows) +
        '<h3>Game Log (newest first)</h3>' + tableHtml(gRows);
    }
  }
  function load(){
    fetch('/api/_sheet').then(function(r){ return r.json(); }).then(function(d){ data = d; render(); });
  }
  document.querySelectorAll('.tab').forEach(function(btn){
    btn.addEventListener('click', function(){
      active = btn.getAttribute('data-tab');
      document.querySelectorAll('.tab').forEach(function(b){ b.classList.toggle('active', b === btn); });
      render();
    });
  });
  document.getElementById('refresh').addEventListener('click', load);
  load();
})();
</script>
</body>
</html>`;

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function initWorkbook({ xlsxPath, stateFilePath, timeZone, forceReset }) {
  if (!forceReset && fs.existsSync(stateFilePath)) {
    return LocalWorkbook.loadFromFile(stateFilePath);
  }
  const wb = xlsxPath
    ? loadWorkbookFromXlsx(xlsxPath, timeZone)
    : createSeedWorkbook(timeZone);
  wb.saveToFile(stateFilePath);
  return wb;
}

export function createPreviewServer({
  port = 8765,
  xlsxPath = null,
  stateFilePath = DEFAULT_STATE_FILE,
  timeZone = 'Europe/London',
  indexHtmlPath = INDEX_HTML_PATH,
  codeGsPath = CODE_GS_PATH
} = {}) {
  let workbook = initWorkbook({ xlsxPath, stateFilePath, timeZone, forceReset: false });
  let runtimeMtimeMs = 0;
  let runtime = null;

  function ensureRuntime() {
    const stat = fs.statSync(codeGsPath);
    if (!runtime || stat.mtimeMs !== runtimeMtimeMs) {
      runtime = loadCodeGsRuntime(workbook, {
        codeGsPath,
        onFlush: () => workbook.saveToFile(stateFilePath)
      });
      runtimeMtimeMs = stat.mtimeMs;
    }
    return runtime;
  }

  function resetWorkbook() {
    workbook = initWorkbook({ xlsxPath, stateFilePath, timeZone, forceReset: true });
    runtime = null;
    ensureRuntime();
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      if (req.method === 'GET' && (pathname === '/' || pathname === '/Index.html')) {
        let html = fs.readFileSync(indexHtmlPath, 'utf8');
        const injection = '<script src="/preview-bridge.js"></script>\n';
        if (html.includes('</head>')) {
          html = html.replace('</head>', `${injection}</head>`);
        } else {
          html = injection + html;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/preview-bridge.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(PREVIEW_BRIDGE_JS);
        return;
      }

      if (req.method === 'GET' && (pathname === '/favicon.ico' || pathname === '/favicon.png')) {
        const iconPath = path.resolve(path.dirname(indexHtmlPath), '..', 'assets', 'favicon.png');
        if (fs.existsSync(iconPath)) {
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
          res.end(fs.readFileSync(iconPath));
          return;
        }
      }

      if (req.method === 'GET' && pathname === '/sheet') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(SHEET_INSPECTOR_HTML);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/_meta') {
        sendJson(res, 200, {
          name: workbook.getName(),
          sourceLabel: workbook.sourceLabel,
          timeZone: workbook.getSpreadsheetTimeZone(),
          stateFilePath
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/_sheet') {
        const rt = ensureRuntime();
        rt.setActiveEmail(req.headers['x-preview-user'] || '');
        const appData = rt.call('getAppData');
        sendJson(res, 200, buildSheetSnapshot(workbook, appData));
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/_csv/')) {
        const sheetName = decodeURIComponent(pathname.slice('/api/_csv/'.length));
        const csv = exportSheetCsv(workbook, sheetName);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${sheetName.replace(/[^A-Za-z0-9_-]/g, '_')}.csv"`
        });
        res.end(csv);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/_reset') {
        resetWorkbook();
        sendJson(res, 200, { ok: true, sourceLabel: workbook.sourceLabel });
        return;
      }

      if (req.method === 'POST' && pathname.startsWith('/api/')) {
        const method = decodeURIComponent(pathname.slice('/api/'.length));
        if (!ALLOWED_RPC_METHODS.has(method)) {
          sendJson(res, 404, { error: `Unknown API method: ${method}` });
          return;
        }
        const raw = await readRequestBody(req);
        const body = raw ? JSON.parse(raw) : {};
        const arg = Object.prototype.hasOwnProperty.call(body, 'arg') ? body.arg : undefined;
        const rt = ensureRuntime();
        rt.setActiveEmail(req.headers['x-preview-user'] || '');
        const result = rt.call(method, arg);
        sendJson(res, 200, result);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (err) {
      sendJson(res, 400, { error: err && err.message ? err.message : String(err) });
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
        getWorkbook: () => workbook,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

export function findLocalXlsx(dir = ROOT_DIR) {
  const preferred = path.join(dir, 'local-sheet.xlsx');
  if (fs.existsSync(preferred)) {
    return preferred;
  }
  try {
    const candidates = fs.readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith('.xlsx') && !name.startsWith('~$'))
      .sort();
    return candidates.length > 0 ? path.join(dir, candidates[0]) : null;
  } catch {
    return null;
  }
}

function parseCliArgs(argv) {
  let port = Number(process.env.PORT) || 8765;
  let xlsxPath = null;
  let stateFilePath = DEFAULT_STATE_FILE;
  let timeZone = 'Europe/London';
  let reset = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if (a === '--xlsx' && argv[i + 1]) {
      xlsxPath = path.resolve(argv[++i]);
    } else if (a === '--file' && argv[i + 1]) {
      stateFilePath = path.resolve(argv[++i]);
    } else if (a === '--tz' && argv[i + 1]) {
      timeZone = argv[++i];
    } else if (a === '--reset') {
      reset = true;
    } else if (!a.startsWith('-') && a.toLowerCase().endsWith('.xlsx')) {
      xlsxPath = path.resolve(a);
    }
  }
  if (!xlsxPath) {
    xlsxPath = findLocalXlsx(ROOT_DIR);
  }
  return { port, xlsxPath, stateFilePath, timeZone, reset };
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.reset && fs.existsSync(opts.stateFilePath)) {
    fs.unlinkSync(opts.stateFilePath);
  }
  createPreviewServer(opts).then((srv) => {
    const wb = srv.getWorkbook();
    console.log(`Tens Local Sheet Preview running at ${srv.url}`);
    console.log(`  Source: ${wb.sourceLabel}${opts.xlsxPath ? ` (${opts.xlsxPath})` : ''}`);
    console.log(`  State : ${opts.stateFilePath}`);
    console.log(`  Sheet : ${srv.url}/sheet`);
  }).catch((err) => {
    console.error('Failed to start preview server:', err.message);
    process.exit(1);
  });
}
