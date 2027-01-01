/**
 * Tens (Contract Whist) — Google Apps Script Backend
 *
 * Normalized 3-sheet schema (append-only, oldest -> newest):
 *   - Summary : Player Career Leaderboard (B4:J16) above formula-driven Game Log (B19:S...)
 *   - Games   : game_id | date | scoring_system | format | player_count | rounds | notes | created_by | live_tricks
 *   - Scores  : game_id | round_index | cards | player | bid | won | lead | score
 *   - Timings : game_id | event_type | round_index | cards | timestamp
 *
 * Deploy as a Web App:
 *   Execute as: Me
 *   Who has access: Only myself
 */

var SUMMARY_SHEET_NAME = 'Summary';
var GAMES_SHEET_NAME = 'Games';
var SCORES_SHEET_NAME = 'Scores';
var TIMINGS_SHEET_NAME = 'Timings';
var FAVICON_URL = 'https://raw.githubusercontent.com/ollie299792458/tens-scoring/main/assets/favicon.png';

var MIN_PLAYERS = 2;
var MAX_PLAYERS = 52;
var DECK_SIZE = 52;
var DEFAULT_MAX_CARDS = 10;
var DEFAULT_DIRECTION = 'down-up'; // M-1-M
var DEFAULT_SCORING = 'Quadratic';

var DEFAULT_GAME_LOG_FIRST_PLAYER_COL = 9; // Column I (B=Date, C=Game ID, D=Format, E=Scoring, F=Status, G=Winner, H=Winning Score)

var COLOR_HEADER_BG = '#316A41';
var COLOR_HEADER_FG = '#FFFFFF';
var COLOR_SECTION_BG = '#D1E7D3';
var COLOR_ROW_ALT = '#F6FAF3';
var COLOR_ROW_PLAIN = '#FFFFFF';

var SCORES_HEADER_FORMULA =
  '=ARRAYFORMULA(IF(ROW(A:A)=1, "score", IF((A:A="")+(E:E="")+(F:F=""), "", ' +
  'IF(VLOOKUP(TO_TEXT(A:A), {ARRAYFORMULA(TO_TEXT(Games!A:A)), Games!C:C}, 2, FALSE)="Linear", ' +
  'IF(E:E=F:F, 10+E:E, F:F), ' +
  'IF(E:E=F:F, 10+E:E^2, F:F-(F:F-E:E)^2)))))';

// ---------------------------------------------------------------------------
// Pure Helpers (shared with Node.js unit tests)
// ---------------------------------------------------------------------------

function colIndexToLetter(colIndex) {
  var letter = '';
  var n = colIndex;
  while (n > 0) {
    var rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter;
}

function normalizeGameId_(val) {
  if (val === null || val === undefined) {
    return '';
  }
  return String(val).trim();
}

function parseDateParts(dateStr) {
  var s = String(dateStr || '').trim();
  var match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!match) {
    throw new Error('Invalid date format. Expected YYYY-MM-DD, got: ' + s);
  }
  var year = Number(match[1]);
  var month = Number(match[2]);
  var day = Number(match[3]);
  var d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    throw new Error('Invalid calendar date: ' + s);
  }
  return {
    year: year,
    month: month,
    day: day,
    iso:
      String(year) +
      '-' +
      String(month).padStart(2, '0') +
      '-' +
      String(day).padStart(2, '0'),
    compact:
      String(year) +
      String(month).padStart(2, '0') +
      String(day).padStart(2, '0')
  };
}

function buildUniqueGameId(dateStr, existingIds) {
  var parts = parseDateParts(dateStr);
  var base = parts.compact;
  var existingSet = {};
  (existingIds || []).forEach(function (id) {
    existingSet[normalizeGameId_(id)] = true;
  });
  if (!existingSet[base]) {
    return base;
  }
  var suffix = 2;
  while (existingSet[base + '-' + suffix]) {
    suffix += 1;
  }
  return base + '-' + suffix;
}

function getMaxCardsForPlayers(playerCount) {
  var n = Math.floor(Number(playerCount) || 0);
  if (!isFinite(n) || n < MIN_PLAYERS) {
    return DEFAULT_MAX_CARDS;
  }
  return Math.max(1, Math.min(DEFAULT_MAX_CARDS, Math.floor(DECK_SIZE / n)));
}

function buildCardsSequence(maxCards, direction) {
  var m = Math.max(1, Math.min(DEFAULT_MAX_CARDS, Math.floor(Number(maxCards) || DEFAULT_MAX_CARDS)));
  if (m === 1) {
    return { format: '1', cards: [1], maxCards: 1, direction: 'single' };
  }
  var dir = String(direction || DEFAULT_DIRECTION).toLowerCase();
  var cards = [];
  if (dir === 'up-down' || dir === 'up') {
    for (var up = 1; up <= m; up++) {
      cards.push(up);
    }
    for (var dn = m - 1; dn >= 1; dn--) {
      cards.push(dn);
    }
    return { format: '1-' + m + '-1', cards: cards, maxCards: m, direction: 'up-down' };
  }
  for (var down = m; down >= 1; down--) {
    cards.push(down);
  }
  for (var backUp = 2; backUp <= m; backUp++) {
    cards.push(backUp);
  }
  return { format: m + '-1-' + m, cards: cards, maxCards: m, direction: 'down-up' };
}

function parseFormatToCards(formatStr, fallbackMaxCards) {
  var raw = String(formatStr || '').trim();
  var single = /^(\d+)$/.exec(raw);
  if (single && Number(single[1]) === 1) {
    return { format: '1', cards: [1], maxCards: 1, direction: 'single' };
  }
  var upDown = /^1-(\d+)-1$/.exec(raw);
  if (upDown) {
    return buildCardsSequence(Number(upDown[1]), 'up-down');
  }
  var downUp = /^(\d+)-1-\1$/.exec(raw);
  if (downUp) {
    return buildCardsSequence(Number(downUp[1]), 'down-up');
  }
  // Support legacy format strings like "10-1-10 Quadratic" or "1-10-1 Linear"
  if (/1-(\d+)-1/.test(raw)) {
    var m1 = /1-(\d+)-1/.exec(raw);
    return buildCardsSequence(Number(m1[1]), 'up-down');
  }
  if (/(\d+)-1-\1/.test(raw)) {
    var m2 = /(\d+)-1-\1/.exec(raw);
    return buildCardsSequence(Number(m2[1]), 'down-up');
  }
  return buildCardsSequence(fallbackMaxCards || DEFAULT_MAX_CARDS, DEFAULT_DIRECTION);
}

function inferFormatFromCards(cardsList) {
  var seq = [];
  for (var i = 0; i < (cardsList || []).length; i++) {
    var v = Number(cardsList[i]);
    if (!isFinite(v)) continue;
    if (seq.length === 0 || seq[seq.length - 1] !== v) {
      seq.push(v);
    }
  }
  if (seq.length === 0) return '';
  if (seq.length === 1) return String(seq[0]);
  var points = [seq[0]];
  var prevDir = seq[1] > seq[0] ? 1 : -1;
  for (var j = 2; j < seq.length; j++) {
    var diff = seq[j] - seq[j - 1];
    var dir = diff > 0 ? 1 : (diff < 0 ? -1 : 0);
    if (dir !== 0 && dir !== prevDir) {
      points.push(seq[j - 1]);
      prevDir = dir;
    }
  }
  points.push(seq[seq.length - 1]);
  return points.join('-');
}

function normalizeScoringSystem_(val) {
  return String(val || DEFAULT_SCORING).toLowerCase().indexOf('linear') !== -1
    ? 'Linear'
    : 'Quadratic';
}

function computeRoundScore(bid, won, scoringSystem) {
  if (bid === null || bid === undefined || bid === '' ||
      won === null || won === undefined || won === '') {
    return 0;
  }
  var b = Number(bid);
  var w = Number(won);
  if (!isFinite(b) || !isFinite(w)) {
    return 0;
  }
  var isLinear = String(scoringSystem || DEFAULT_SCORING).toLowerCase().indexOf('linear') !== -1;
  if (isLinear) {
    return (b === w ? 10 : 0) + w;
  }
  if (b === w) {
    return 10 + w * w;
  }
  var diff = w - b;
  return w - diff * diff;
}

function computeWinner(players, totals) {
  if (!players || !players.length || !totals || !totals.length) {
    return 'N/A';
  }
  var maxScore = -Infinity;
  for (var i = 0; i < players.length; i++) {
    var val = Number(totals[i] || 0);
    if (val > maxScore) {
      maxScore = val;
    }
  }
  if (maxScore === 0) {
    return 'N/A';
  }
  var winners = [];
  for (var j = 0; j < players.length; j++) {
    if (Number(totals[j] || 0) === maxScore) {
      winners.push(players[j]);
    }
  }
  if (winners.length > 1) {
    return 'Draw!';
  }
  return winners[0] || 'N/A';
}

function toNullableNumber_(val) {
  if (val === '' || val === null || val === undefined) {
    return null;
  }
  if (typeof val === 'string') {
    var trimmed = val.trim();
    if (!trimmed || trimmed.indexOf('#') === 0 || trimmed.indexOf('Err:') === 0) {
      return null;
    }
    var ns = Number(trimmed);
    return isFinite(ns) ? ns : null;
  }
  var n = Number(val);
  return isFinite(n) ? n : null;
}

function toSafeNumber_(val, fallback) {
  var n = toNullableNumber_(val);
  return n === null ? (fallback === undefined ? 0 : fallback) : n;
}

function formatDateValue_(val, gameId, timeZone) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    if (typeof Utilities !== 'undefined' && Utilities && typeof Utilities.formatDate === 'function') {
      return Utilities.formatDate(val, timeZone || 'UTC', 'yyyy-MM-dd');
    }
    var y = val.getUTCFullYear();
    var m = String(val.getUTCMonth() + 1).padStart(2, '0');
    var d = String(val.getUTCDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }
  var s = String(val || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s;
  }
  if (!s) {
    var idMatch = /^(\d{4})(\d{2})(\d{2})(?:-\d+)?$/.exec(normalizeGameId_(gameId));
    if (idMatch) {
      return idMatch[1] + '-' + idMatch[2] + '-' + idMatch[3];
    }
  }
  return s;
}

function getCurrentUserEmail_() {
  try {
    if (typeof Session !== 'undefined' && Session && typeof Session.getActiveUser === 'function') {
      var user = Session.getActiveUser();
      if (user && typeof user.getEmail === 'function') {
        return String(user.getEmail() || '').trim().toLowerCase();
      }
    }
  } catch (e) {
    // ignore if Session is unavailable
  }
  return '';
}

function ensureGamesCreatedByHeader_(gamesSheet) {
  var h1 = gamesSheet.getRange(1, 8);
  var cur = String(h1.getValue() || '').trim();
  if (!cur) {
    h1.setValue('created_by');
    h1.setBackground(COLOR_HEADER_BG);
    h1.setFontColor(COLOR_HEADER_FG);
    h1.setFontWeight('bold');
  }
}

function ensureGamesLiveTricksHeader_(gamesSheet) {
  var i1 = gamesSheet.getRange(1, 9);
  var cur = String(i1.getValue() || '').trim();
  if (!cur) {
    i1.setValue('live_tricks');
    i1.setBackground(COLOR_HEADER_BG);
    i1.setFontColor(COLOR_HEADER_FG);
    i1.setFontWeight('bold');
  }
}

function parseLiveTricks_(raw) {
  if (!raw) return null;
  try {
    var obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!obj || typeof obj !== 'object') return null;
    var rIdx = Number(obj.r);
    if (!isFinite(rIdx) || rIdx < 0 || !Array.isArray(obj.c)) return null;
    var counts = obj.c.map(function (n) { return Math.max(0, Math.floor(Number(n) || 0)); });
    var last = (obj.last !== null && obj.last !== undefined && obj.last !== '' && isFinite(Number(obj.last)))
      ? Math.floor(Number(obj.last))
      : null;
    return { roundIndex: Math.floor(rIdx), counts: counts, lastTrickPlayer: last };
  } catch (e) {
    return null;
  }
}

function computeGameAccess_(inProgress, createdBy, currentUserEmail) {
  var owner = String(createdBy || '').trim().toLowerCase();
  var viewer = String(currentUserEmail || '').trim().toLowerCase();
  if (!inProgress) {
    return { canEdit: false, lockReason: 'completed' };
  }
  if (owner && owner !== viewer) {
    return { canEdit: false, lockReason: 'other_user' };
  }
  return { canEdit: true, lockReason: null };
}

function assertCanEditGame_(game, meta, currentUserEmail) {
  var access = computeGameAccess_(game.inProgress, meta && meta.createdBy, currentUserEmail);
  if (!access.canEdit) {
    if (access.lockReason === 'completed') {
      throw new Error('Completed games are locked.');
    }
    throw new Error('This game is locked by ' + ((meta && meta.createdBy) || 'another user') + '.');
  }
}

function splitNotesText_(notesVal) {
  var s = String(notesVal || '').trim();
  if (!s) {
    return [];
  }
  return s.split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
}

function joinNotesLines_(lines) {
  var out = [];
  (lines || []).forEach(function (raw) {
    var t = String(raw || '').trim();
    if (!t) {
      return;
    }
    out.push(t.indexOf('- ') === 0 ? t : ('- ' + t));
  });
  return out.join('\n');
}

function validatePlayers_(rawPlayers) {
  var list = rawPlayers || [];
  var players = [];
  var seen = {};
  for (var i = 0; i < list.length; i++) {
    var clean = String(list[i] || '').trim();
    if (!clean) {
      continue;
    }
    if (seen[clean]) {
      throw new Error('Duplicate player name: ' + clean);
    }
    seen[clean] = true;
    players.push(clean);
  }
  if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
    throw new Error('Tens requires ' + MIN_PLAYERS + ' to ' + MAX_PLAYERS + ' players (got ' + players.length + ').');
  }
  return players;
}

// ---------------------------------------------------------------------------
// Apps Script Web App Entry Point
// ---------------------------------------------------------------------------

function doGet() {
  var out = HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Tens — Contract Whist')
    .addMetaTag(
      'viewport',
      'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'
    );
  try {
    out.setFaviconUrl(FAVICON_URL);
  } catch (e) {}
  return out;
}

// ---------------------------------------------------------------------------
// Sheet Access & Schema Helpers
// ---------------------------------------------------------------------------

function getRequiredSheets_(ss) {
  var gamesSheet = ss.getSheetByName(GAMES_SHEET_NAME);
  var scoresSheet = ss.getSheetByName(SCORES_SHEET_NAME);
  if (!gamesSheet) {
    throw new Error('Sheet "' + GAMES_SHEET_NAME + '" not found.');
  }
  if (!scoresSheet) {
    throw new Error('Sheet "' + SCORES_SHEET_NAME + '" not found.');
  }
  return {
    summarySheet: ss.getSheetByName(SUMMARY_SHEET_NAME),
    gamesSheet: gamesSheet,
    scoresSheet: scoresSheet
  };
}

function ensureScoresScoreFormula_(scoresSheet) {
  var h1 = scoresSheet.getRange(1, 8);
  var currentFormula = String(h1.getFormula() || '').trim();
  if (
    !currentFormula ||
    currentFormula.toUpperCase().indexOf('ARRAYFORMULA') === -1
  ) {
    h1.setFormula(SCORES_HEADER_FORMULA);
    h1.setBackground(COLOR_HEADER_BG);
    h1.setFontColor(COLOR_HEADER_FG);
    h1.setFontWeight('bold');
  }
}

function resetDataRowStyle_(sheet, row, startCol, numCols, bg) {
  var rng = sheet.getRange(row, startCol, 1, numCols);
  rng.setBackground(bg || COLOR_ROW_PLAIN);
  rng.setFontColor('#000000');
  rng.setFontWeight('normal');
}

function setMergeSpan_(sheet, row, startCol, endCol) {
  var width = endCol - startCol + 1;
  if (width < 1) {
    return;
  }
  try {
    var existing = sheet.getRange(
      row,
      startCol,
      1,
      Math.max(width, sheet.getLastColumn() - startCol + 1)
    );
    existing.breakApart();
  } catch (e) {
    // ignore if unmerged
  }
  sheet.getRange(row, startCol, 1, width).merge();
}

function applyAlternatingFills_(sheet, firstRow, lastRow, startCol, endCol) {
  if (lastRow < firstRow || endCol < startCol) {
    return;
  }
  var numCols = endCol - startCol + 1;
  for (var r = firstRow; r <= lastRow; r++) {
    var bg = r % 2 === 0 ? COLOR_ROW_ALT : COLOR_ROW_PLAIN;
    sheet.getRange(r, startCol, 1, numCols).setBackground(bg);
  }
}

function readGamesAndScores_(ss) {
  var sheets = getRequiredSheets_(ss);
  var timeZone = (typeof ss.getSpreadsheetTimeZone === 'function')
    ? ss.getSpreadsheetTimeZone()
    : 'UTC';
  var gamesLastRow = sheets.gamesSheet.getLastRow();
  var gamesMeta = [];
  var gamesMetaById = {};

  if (gamesLastRow >= 2) {
    var gNumCols = Math.min(9, Math.max(8, sheets.gamesSheet.getLastColumn()));
    var gVals = sheets.gamesSheet.getRange(2, 1, gamesLastRow - 1, gNumCols).getValues();
    for (var i = 0; i < gVals.length; i++) {
      var row = gVals[i];
      var gameId = normalizeGameId_(row[0]);
      if (!gameId) {
        continue;
      }
      var meta = {
        rowNumber: 2 + i,
        gameId: gameId,
        dateStr: formatDateValue_(row[1], '', timeZone),
        rawDate: row[1],
        scoringSystem: normalizeScoringSystem_(row[2]),
        format: String(row[3] || '').trim() || '10-1-10',
        playerCount: toSafeNumber_(row[4], 0),
        roundsCount: toSafeNumber_(row[5], 0),
        notes: splitNotesText_(row[6]),
        createdBy: String(row[7] || '').trim().toLowerCase(),
        liveTricks: parseLiveTricks_(row[8])
      };
      gamesMeta.push(meta);
      gamesMetaById[gameId] = meta;
    }
  }

  var scoresLastRow = sheets.scoresSheet.getLastRow();
  var scoresByGame = {};
  var scorePlayers = [];
  var scorePlayerSet = {};

  if (scoresLastRow >= 2) {
    var sVals = sheets.scoresSheet.getRange(2, 1, scoresLastRow - 1, 8).getValues();
    for (var s = 0; s < sVals.length; s++) {
      var sr = sVals[s];
      var gid = normalizeGameId_(sr[0]);
      if (!gid) {
        continue;
      }
      var pName = String(sr[3] || '').trim();
      if (pName && !scorePlayerSet[pName]) {
        scorePlayerSet[pName] = true;
        scorePlayers.push(pName);
      }
      if (!scoresByGame[gid]) {
        scoresByGame[gid] = [];
      }
      scoresByGame[gid].push({
        rowNumber: 2 + s,
        roundIndex: toSafeNumber_(sr[1], 1), // 1-based from sheet
        cards: toSafeNumber_(sr[2], 0),
        player: pName,
        bid: toNullableNumber_(sr[4]),
        won: toNullableNumber_(sr[5]),
        lead: toSafeNumber_(sr[6], 0),
        score: toNullableNumber_(sr[7])
      });
    }
  }

  return {
    summarySheet: sheets.summarySheet,
    gamesSheet: sheets.gamesSheet,
    scoresSheet: sheets.scoresSheet,
    gamesMeta: gamesMeta,
    gamesMetaById: gamesMetaById,
    scoresByGame: scoresByGame,
    scorePlayers: scorePlayers,
    scoresLastRow: scoresLastRow
  };
}

function buildGameTimings(timingRows) {
  var rows = Array.isArray(timingRows) ? timingRows : [];
  var startedAt = null;
  var finishedAt = null;
  var latestMs = null;
  var roundMap = {};

  function parseMs(iso) {
    if (!iso) return null;
    var ms = Date.parse(String(iso));
    return isFinite(ms) ? ms : null;
  }

  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row) continue;
    var type = String(row.eventType || '').trim();
    var ts = row.timestamp ? String(row.timestamp).trim() : '';
    var ms = parseMs(ts);
    if (!type || !ts || ms === null) continue;
    if (latestMs === null || ms > latestMs) latestMs = ms;

    if (type === 'game_started') {
      if (startedAt === null || ms < parseMs(startedAt)) {
        startedAt = ts;
      }
    } else if (type === 'game_finished') {
      if (finishedAt === null || ms < parseMs(finishedAt)) {
        finishedAt = ts;
      }
    } else if (type === 'bids_saved' || type === 'round_saved') {
      var rNum = Number(row.roundIndex);
      if (!isFinite(rNum) || rNum < 1) continue;
      var ri0 = Math.floor(rNum) - 1;
      if (!roundMap[ri0]) {
        roundMap[ri0] = {
          bidsSavedAt: null,
          roundSavedAt: null,
          bidDurationMs: null,
          playDurationMs: null,
          totalDurationMs: null
        };
      }
      if (type === 'bids_saved') {
        if (roundMap[ri0].bidsSavedAt === null || ms < parseMs(roundMap[ri0].bidsSavedAt)) {
          roundMap[ri0].bidsSavedAt = ts;
        }
      } else {
        if (roundMap[ri0].roundSavedAt === null || ms < parseMs(roundMap[ri0].roundSavedAt)) {
          roundMap[ri0].roundSavedAt = ts;
        }
      }
    }
  }

  var startedMs = parseMs(startedAt);
  var finishedMs = parseMs(finishedAt);
  var roundIndices = Object.keys(roundMap).map(function (k) { return Number(k); }).sort(function (a, b) { return a - b; });
  var totalSum = 0;
  var totalCount = 0;

  for (var j = 0; j < roundIndices.length; j++) {
    var idx = roundIndices[j];
    var entry = roundMap[idx];
    var prevEntry = idx > 0 ? roundMap[idx - 1] : null;
    var roundStartMs = idx === 0
      ? startedMs
      : (prevEntry && prevEntry.roundSavedAt ? parseMs(prevEntry.roundSavedAt) : null);
    var bidsMs = parseMs(entry.bidsSavedAt);
    var savedMs = parseMs(entry.roundSavedAt);

    if (roundStartMs !== null && bidsMs !== null && bidsMs >= roundStartMs) {
      entry.bidDurationMs = bidsMs - roundStartMs;
    }
    if (bidsMs !== null && savedMs !== null && savedMs >= bidsMs) {
      entry.playDurationMs = savedMs - bidsMs;
    }
    if (roundStartMs !== null && savedMs !== null && savedMs >= roundStartMs) {
      entry.totalDurationMs = savedMs - roundStartMs;
      totalSum += entry.totalDurationMs;
      totalCount += 1;
    }
  }

  var durationMs = null;
  if (startedMs !== null && finishedMs !== null && finishedMs >= startedMs) {
    durationMs = finishedMs - startedMs;
  } else if (startedMs !== null && latestMs !== null && latestMs >= startedMs) {
    durationMs = latestMs - startedMs;
  }

  return {
    startedAt: startedAt,
    finishedAt: finishedAt,
    durationMs: durationMs,
    avgRoundMs: totalCount > 0 ? Math.round(totalSum / totalCount) : null,
    rounds: roundMap,
    hasTimings: Boolean(startedAt || finishedAt || roundIndices.length > 0)
  };
}

function ensureTimingsSheet_(ss) {
  var sheet = ss.getSheetByName(TIMINGS_SHEET_NAME);
  if (sheet) return sheet;
  sheet = ss.insertSheet(TIMINGS_SHEET_NAME);
  sheet.getRange(1, 1, 1, 5)
    .setValues([['game_id', 'event_type', 'round_index', 'cards', 'timestamp']])
    .setBackground(COLOR_HEADER_BG)
    .setFontColor(COLOR_HEADER_FG)
    .setFontWeight('bold');
  return sheet;
}

function readTimingsByGame_(ss) {
  var sheet = ss.getSheetByName(TIMINGS_SHEET_NAME);
  var byGame = {};
  if (!sheet) return { sheet: null, byGame: byGame };
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return { sheet: sheet, byGame: byGame };
  var vals = sheet.getRange(2, 1, lastRow - 1, 5).getValues();
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    var gid = normalizeGameId_(r[0]);
    if (!gid) continue;
    if (!byGame[gid]) byGame[gid] = [];
    byGame[gid].push({
      rowNumber: i + 2,
      gameId: gid,
      eventType: String(r[1] || '').trim(),
      roundIndex: r[2] === '' || r[2] === null || r[2] === undefined ? '' : Number(r[2]),
      cards: r[3] === '' || r[3] === null || r[3] === undefined ? '' : Number(r[3]),
      timestamp: r[4] instanceof Date ? r[4].toISOString() : String(r[4] || '').trim()
    });
  }
  return { sheet: sheet, byGame: byGame };
}

function hasTimingEvent_(rows, eventType, roundIndex1) {
  var list = Array.isArray(rows) ? rows : [];
  var targetRound = (roundIndex1 === '' || roundIndex1 === null || roundIndex1 === undefined) ? '' : Number(roundIndex1);
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    if (String(r.eventType || '').trim() !== eventType) continue;
    var rRound = (r.roundIndex === '' || r.roundIndex === null || r.roundIndex === undefined) ? '' : Number(r.roundIndex);
    if (rRound === targetRound) return true;
  }
  return false;
}

function appendTimingEvent_(ss, gameId, eventType, roundIndex1, cards, isoTimestamp) {
  var sheet = ensureTimingsSheet_(ss);
  var rowNum = sheet.getLastRow() + 1;
  var rIdxVal = (roundIndex1 === '' || roundIndex1 === null || roundIndex1 === undefined) ? '' : Number(roundIndex1);
  var cardsVal = (cards === '' || cards === null || cards === undefined) ? '' : Number(cards);
  var ts = isoTimestamp ? String(isoTimestamp) : new Date().toISOString();
  sheet.getRange(rowNum, 1).setNumberFormat('@');
  sheet.getRange(rowNum, 5).setNumberFormat('@');
  sheet.getRange(rowNum, 1, 1, 5).setValues([[String(gameId), String(eventType), rIdxVal, cardsVal, ts]]);
}

function buildGameObject_(meta, scoreRows, currentUserEmail, timingRows) {
  var rows = scoreRows || [];
  var roundBuckets = {};
  var roundOrder = [];

  for (var i = 0; i < rows.length; i++) {
    var sr = rows[i];
    var rNum = sr.roundIndex;
    if (!roundBuckets[rNum]) {
      roundBuckets[rNum] = { cards: sr.cards, entries: [] };
      roundOrder.push(rNum);
    }
    roundBuckets[rNum].entries.push(sr);
  }
  roundOrder.sort(function (a, b) { return a - b; });

  var players = [];
  if (roundOrder.length > 0) {
    players = roundBuckets[roundOrder[0]].entries.map(function (e) { return e.player; });
  }
  var playerCount = players.length || meta.playerCount;
  var scoringSystem = meta.scoringSystem;

  var totalScores = players.map(function () { return 0; });
  var totalBids = players.map(function () { return 0; });
  var totalWons = players.map(function () { return 0; });
  var exactBids = players.map(function () { return 0; });
  var completedPlayerRounds = players.map(function () { return 0; });

  var rounds = [];
  var completedRounds = 0;
  var bidsEnteredRounds = 0;
  var wonMismatchCount = 0;
  var nextRoundIndex = -1;

  for (var ri = 0; ri < roundOrder.length; ri++) {
    var bucket = roundBuckets[roundOrder[ri]];
    var entries = bucket.entries;
    var cards = bucket.cards;
    var bids = [];
    var wons = [];
    var scores = [];
    var leadIndex = -1;
    var allBidsPresent = players.length > 0;
    var allWonsPresent = players.length > 0;
    var bidSum = 0;
    var wonSum = 0;

    for (var p = 0; p < players.length; p++) {
      var entry = entries[p];
      if (entry && entry.player !== players[p]) {
        for (var q = 0; q < entries.length; q++) {
          if (entries[q].player === players[p]) {
            entry = entries[q];
            break;
          }
        }
      }
      var bVal = entry ? entry.bid : null;
      var wVal = entry ? entry.won : null;
      var lVal = entry ? entry.lead : 0;
      var computedScore = computeRoundScore(bVal, wVal, scoringSystem);
      // Always use computed score for reliability when formula cell is blank/error
      var sVal = (entry && entry.score !== null && bVal !== null && wVal !== null)
        ? entry.score
        : computedScore;

      if (bVal === null) {
        allBidsPresent = false;
      } else {
        bidSum += bVal;
        totalBids[p] += bVal;
      }
      if (wVal === null) {
        allWonsPresent = false;
      } else {
        wonSum += wVal;
        totalWons[p] += wVal;
      }
      if (bVal !== null && wVal !== null) {
        completedPlayerRounds[p] += 1;
        if (bVal === wVal) {
          exactBids[p] += 1;
        }
      }
      if (lVal === 1 && leadIndex === -1) {
        leadIndex = p;
      }
      bids.push(bVal);
      wons.push(wVal);
      scores.push(sVal);
      totalScores[p] += sVal;
    }

    if (leadIndex === -1 && playerCount > 0) {
      leadIndex = ri % playerCount;
    }
    var dealerIndex = playerCount > 0 ? (leadIndex - 1 + playerCount) % playerCount : 0;

    var isComplete = allBidsPresent && allWonsPresent;
    if (isComplete) {
      completedRounds += 1;
    } else if (nextRoundIndex === -1) {
      nextRoundIndex = ri;
    }
    if (allBidsPresent) {
      bidsEnteredRounds += 1;
    }

    var wonCheck = (cards === wonSum) ? 0 : 1;
    if (allWonsPresent && wonCheck === 1) {
      wonMismatchCount += 1;
    }
    var leftToCall = cards - bidSum;
    var bidCheck = cards === 1 ? 0 : (leftToCall === 0 ? 1 : 0);

    rounds.push({
      roundIndex: ri,
      cards: cards,
      leadIndex: leadIndex,
      dealerIndex: dealerIndex,
      bids: bids,
      wons: wons,
      scores: scores,
      leftToCall: leftToCall,
      bidCheck: bidCheck,
      wonCheck: wonCheck,
      allBidsPresent: allBidsPresent,
      allWonsPresent: allWonsPresent,
      isComplete: isComplete
    });
  }

  var totalRounds = rounds.length || meta.roundsCount;
  var completedCards = [];
  for (var ci = 0; ci < rounds.length; ci++) {
    if (rounds[ci].isComplete) {
      completedCards.push(rounds[ci].cards);
    }
  }
  var displayFormat = inferFormatFromCards(completedCards);
  var firstLeadIndex = rounds.length > 0 ? rounds[0].leadIndex : 0;
  var firstDealerIndex = playerCount > 0 ? (firstLeadIndex - 1 + playerCount) % playerCount : 0;
  var winner = computeWinner(players, totalScores);
  var inProgress = completedRounds < totalRounds;
  var createdBy = String(meta.createdBy || '').trim().toLowerCase();
  var access = computeGameAccess_(inProgress, createdBy, currentUserEmail);

  return {
    gameId: meta.gameId,
    tabName: meta.gameId, // convenience alias
    dateStr: meta.dateStr,
    scoringSystem: scoringSystem,
    format: meta.format,
    displayFormat: displayFormat,
    playerCount: playerCount,
    players: players,
    firstLeadIndex: firstLeadIndex,
    firstDealerIndex: firstDealerIndex,
    rounds: rounds,
    totals: {
      scores: totalScores,
      bids: totalBids,
      wons: totalWons,
      exactBids: exactBids,
      completedPlayerRounds: completedPlayerRounds,
      wonMismatchCount: wonMismatchCount
    },
    winner: winner,
    notes: meta.notes.slice(),
    completedRounds: completedRounds,
    bidsEnteredRounds: bidsEnteredRounds,
    totalRounds: totalRounds,
    nextRoundIndex: nextRoundIndex === -1 ? Math.max(0, totalRounds - 1) : nextRoundIndex,
    inProgress: inProgress,
    createdBy: createdBy,
    canEdit: access.canEdit,
    lockReason: access.lockReason,
    liveTricks: (inProgress && meta.liveTricks) ? meta.liveTricks : null,
    timings: buildGameTimings(timingRows || [])
  };
}

// ---------------------------------------------------------------------------
// Summary Sheet Layout & Brand-New Player Extension
// ---------------------------------------------------------------------------

function locateSummaryLayout_(summarySheet) {
  var lastRow = Math.max(summarySheet.getLastRow(), 30);
  var lastCol = Math.max(summarySheet.getLastColumn(), 19);
  var values = summarySheet.getRange(1, 1, lastRow, lastCol).getValues();
  var formulas = summarySheet.getRange(1, 1, lastRow, lastCol).getFormulas();

  var leaderboardTitleRow = -1;
  var gameLogTitleRow = -1;

  for (var r = 0; r < values.length; r++) {
    var cellB = String((values[r] || [])[1] || '').trim();
    if (cellB === 'Player Career Leaderboard' && leaderboardTitleRow === -1) {
      leaderboardTitleRow = r + 1;
    } else if (cellB === 'Game Log' && gameLogTitleRow === -1) {
      gameLogTitleRow = r + 1;
    }
  }

  // Leaderboard rows (above Game Log in current layout)
  var lbHeaderRow = leaderboardTitleRow > 0 ? leaderboardTitleRow + 1 : -1;
  var lbFirstDataRow = leaderboardTitleRow > 0 ? leaderboardTitleRow + 2 : -1;
  var lbLastDataRow = lbFirstDataRow > 0 ? lbFirstDataRow - 1 : -1;
  var leaderboardPlayers = [];
  if (lbFirstDataRow > 0) {
    for (var lr = lbFirstDataRow; lr <= values.length; lr++) {
      var pName = String((values[lr - 1] || [])[1] || '').trim();
      if (!pName) {
        break;
      }
      leaderboardPlayers.push({ name: pName, row: lr });
      lbLastDataRow = lr;
    }
  }

  // Game Log section
  var gameLogHeaderRow = gameLogTitleRow > 0 ? gameLogTitleRow + 1 : -1;
  var gameLogFirstDataRow = gameLogTitleRow > 0 ? gameLogTitleRow + 2 : -1;
  var firstPlayerCol = DEFAULT_GAME_LOG_FIRST_PLAYER_COL;
  var playerCols = [];

  if (gameLogHeaderRow > 0) {
    var headerRowVals = values[gameLogHeaderRow - 1] || [];
    var winningScoreCol = -1;
    for (var c = 1; c < headerRowVals.length; c++) {
      if (String(headerRowVals[c] || '').trim() === 'Winning Score') {
        winningScoreCol = c + 1;
        break;
      }
    }
    firstPlayerCol = winningScoreCol > 0 ? winningScoreCol + 1 : DEFAULT_GAME_LOG_FIRST_PLAYER_COL;

    var col = firstPlayerCol;
    while (col <= headerRowVals.length) {
      var header = String(headerRowVals[col - 1] || '').trim();
      if (!header) {
        break;
      }
      playerCols.push({ name: header, col: col, letter: colIndexToLetter(col) });
      col += 1;
    }
  }

  var lastPlayerCol = playerCols.length > 0
    ? playerCols[playerCols.length - 1].col
    : firstPlayerCol - 1;

  var gameLogLastFormulaRow = gameLogFirstDataRow > 0 ? gameLogFirstDataRow : -1;
  if (gameLogFirstDataRow > 0) {
    var winnerColIdx = Math.max(0, firstPlayerCol - 3); // col G (index 6) when firstPlayerCol is 9 (I)
    for (var gr = gameLogFirstDataRow; gr <= lastRow; gr++) {
      var rowVals = values[gr - 1] || [];
      var rowForms = formulas[gr - 1] || [];
      var wVal = String(rowVals[winnerColIdx] === undefined ? '' : rowVals[winnerColIdx]).trim();
      var wForm = String(rowForms[winnerColIdx] === undefined ? '' : rowForms[winnerColIdx]).trim();
      if (wVal !== '' || wForm !== '') {
        gameLogLastFormulaRow = gr;
      }
    }
  }

  return {
    values: values,
    playerCols: playerCols,
    firstPlayerCol: firstPlayerCol,
    lastPlayerCol: lastPlayerCol,
    gameLogTitleRow: gameLogTitleRow,
    gameLogHeaderRow: gameLogHeaderRow,
    gameLogFirstDataRow: gameLogFirstDataRow,
    gameLogLastFormulaRow: gameLogLastFormulaRow,
    leaderboardTitleRow: leaderboardTitleRow,
    lbHeaderRow: lbHeaderRow,
    lbFirstDataRow: lbFirstDataRow,
    lbLastDataRow: lbLastDataRow,
    leaderboardPlayers: leaderboardPlayers
  };
}

function buildGameLogPlayerFormula_(row, colLetter, headerRow) {
  return (
    '=IF($C' + row + '="", "", IF(COUNTIFS(Scores!$A:$A, $C' + row + ', Scores!$D:$D, ' +
    colLetter + '$' + headerRow + ', Scores!$H:$H, "<>")=0, "", ' +
    'SUMIFS(Scores!$H:$H, Scores!$A:$A, $C' + row + ', Scores!$D:$D, ' +
    colLetter + '$' + headerRow + ')))'
  );
}

function ensurePlayersInSummary_(ss, players) {
  var summarySheet = ss.getSheetByName(SUMMARY_SHEET_NAME);
  if (!summarySheet) {
    return;
  }
  var layout = locateSummaryLayout_(summarySheet);
  if (layout.gameLogHeaderRow < 1) {
    return;
  }

  var existingPlayerMap = {};
  layout.playerCols.forEach(function (pc) { existingPlayerMap[pc.name] = true; });
  var existingLbMap = {};
  layout.leaderboardPlayers.forEach(function (lp) { existingLbMap[lp.name] = true; });

  var newPlayers = [];
  var newPlayerSeen = {};
  (players || []).forEach(function (rawName) {
    var clean = String(rawName || '').trim();
    if (clean && !existingPlayerMap[clean] && !newPlayerSeen[clean]) {
      newPlayers.push(clean);
      newPlayerSeen[clean] = true;
    }
  });

  var missingLbPlayers = [];
  var missingLbSeen = {};
  newPlayers.forEach(function (name) {
    if (!existingLbMap[name] && !missingLbSeen[name]) {
      missingLbPlayers.push(name);
      missingLbSeen[name] = true;
    }
  });
  layout.playerCols.forEach(function (pc) {
    if (!existingLbMap[pc.name] && !missingLbSeen[pc.name]) {
      missingLbPlayers.push(pc.name);
      missingLbSeen[pc.name] = true;
    }
  });

  // Fast path: Summary is 100% formula-driven; do nothing unless a brand-new player joins
  if (newPlayers.length === 0 && missingLbPlayers.length === 0) {
    return;
  }

  // 1. Insert missing players into the Leaderboard section first (shifts Game Log down automatically)
  if (layout.leaderboardTitleRow > 0 && missingLbPlayers.length > 0) {
    var insertAfterRow = layout.lbLastDataRow >= layout.lbFirstDataRow
      ? layout.lbLastDataRow
      : layout.lbHeaderRow;
    for (var ml = 0; ml < missingLbPlayers.length; ml++) {
      summarySheet.insertRowAfter(insertAfterRow);
      var newLbRow = insertAfterRow + 1;
      var nameCell = summarySheet.getRange(newLbRow, 2);
      nameCell.setValue(missingLbPlayers[ml]);
      nameCell.setFontWeight('normal');
      nameCell.setFontColor('#000000');
      insertAfterRow = newLbRow;
    }
    // Re-locate after row insertions so Game Log indices reflect the shift
    layout = locateSummaryLayout_(summarySheet);
  }

  var hdrRow = layout.gameLogHeaderRow;
  var firstDataRow = layout.gameLogFirstDataRow;
  var lastDataRow = Math.max(firstDataRow, layout.gameLogLastFormulaRow);
  var numLogRows = lastDataRow - firstDataRow + 1;
  var firstPlayerCol = layout.firstPlayerCol;

  // 2. Append any new player columns to the Game Log
  if (newPlayers.length > 0) {
    var nextCol = layout.lastPlayerCol + 1;
    for (var np = 0; np < newPlayers.length; np++) {
      var pName = newPlayers[np];
      var colLetter = colIndexToLetter(nextCol);
      var headerCell = summarySheet.getRange(hdrRow, nextCol);
      headerCell.setValue(pName);
      headerCell.setBackground(COLOR_HEADER_BG);
      headerCell.setFontColor(COLOR_HEADER_FG);
      headerCell.setFontWeight('bold');
      headerCell.setHorizontalAlignment('center');

      var colFormulas = [];
      for (var r = firstDataRow; r <= lastDataRow; r++) {
        colFormulas.push([buildGameLogPlayerFormula_(r, colLetter, hdrRow)]);
      }
      var colRange = summarySheet.getRange(firstDataRow, nextCol, numLogRows, 1);
      colRange.setFormulas(colFormulas);
      colRange.setNumberFormat('#,##0');

      layout.playerCols.push({ name: pName, col: nextCol, letter: colLetter });
      layout.lastPlayerCol = nextCol;
      nextCol += 1;
    }

    // 3. Extend Title & Game Log banner merges
    setMergeSpan_(summarySheet, 2, 2, layout.lastPlayerCol);
    if (layout.gameLogTitleRow > 0) {
      setMergeSpan_(summarySheet, layout.gameLogTitleRow, 2, layout.lastPlayerCol);
    }

    // 4. Update Winner (col G / firstPlayerCol-2) and Winning Score (col H / firstPlayerCol-1) formulas
    var firstPLetter = colIndexToLetter(firstPlayerCol);
    var lastPLetter = colIndexToLetter(layout.lastPlayerCol);
    var winnerCol = firstPlayerCol - 2;
    var winScoreCol = firstPlayerCol - 1;
    var gwFormulas = [];
    for (var wr = firstDataRow; wr <= lastDataRow; wr++) {
      var rowSpan = firstPLetter + wr + ':' + lastPLetter + wr;
      gwFormulas.push([
        '=IF(C' + wr + '="", "", IF(COUNTIFS(Scores!$A:$A, C' + wr + ', Scores!$H:$H, "<>")=0, "N/A", ' +
        'IF(COUNTIF(' + rowSpan + ', H' + wr + ')>1, "Draw!", ' +
        'INDEX($' + firstPLetter + '$' + hdrRow + ':$' + lastPLetter + '$' + hdrRow + ', 1, MATCH(H' + wr + ', ' + rowSpan + ', 0)))))',
        '=IF(C' + wr + '="", "", IF(COUNTIFS(Scores!$A:$A, C' + wr + ', Scores!$H:$H, "<>")=0, 0, MAX(' + rowSpan + ')))'
      ]);
    }
    summarySheet.getRange(firstDataRow, winnerCol, numLogRows, 2).setFormulas(gwFormulas);
  }

  // 5. Rewrite Leaderboard formulas C..J using open-ended Complete-filtered ranges
  if (layout.leaderboardTitleRow > 0 && layout.leaderboardPlayers.length > 0 && layout.lastPlayerCol >= firstPlayerCol) {
    var firstPL = colIndexToLetter(firstPlayerCol);
    var lastPL = colIndexToLetter(layout.lastPlayerCol);
    var scoreGridOpen = '$' + firstPL + '$' + firstDataRow + ':$' + lastPL;
    var headerRef = '$' + firstPL + '$' + hdrRow + ':$' + lastPL + '$' + hdrRow;
    var statusColRef = '$F$' + firstDataRow + ':$F';
    var winnerColRef = '$G$' + firstDataRow + ':$G';

    var lbFormulas = [];
    for (var li = 0; li < layout.leaderboardPlayers.length; li++) {
      var rowNum = layout.leaderboardPlayers[li].row;
      var playerSeries = 'INDEX(' + scoreGridOpen + ', 0, MATCH($B' + rowNum + ', ' + headerRef + ', 0))';
      lbFormulas.push([
        '=SUMPRODUCT((' + statusColRef + '="Complete")*ISNUMBER(' + playerSeries + '))',
        '=COUNTIFS(' + statusColRef + ', "Complete", ' + winnerColRef + ', $B' + rowNum + ')',
        '=IFERROR(D' + rowNum + '/C' + rowNum + ', 0)',
        '=IFERROR(AVERAGEIFS(' + playerSeries + ', ' + statusColRef + ', "Complete", ' + playerSeries + ', "<>"), 0)',
        '=IFERROR(MAXIFS(' + playerSeries + ', ' + statusColRef + ', "Complete", ' + playerSeries + ', "<>"), 0)',
        '=IFERROR(MINIFS(' + playerSeries + ', ' + statusColRef + ', "Complete", ' + playerSeries + ', "<>"), 0)',
        '=SUMIFS(' + playerSeries + ', ' + statusColRef + ', "Complete")',
        '=IFERROR(SUMPRODUCT((Scores!$D$2:$D=B' + rowNum + ')*(Scores!$E$2:$E<>"")*(Scores!$F$2:$F<>"")*(Scores!$E$2:$E=Scores!$F$2:$F)) / COUNTIFS(Scores!$D:$D, B' + rowNum + ', Scores!$E:$E, "<>", Scores!$F:$F, "<>"), 0)'
      ]);
    }

    var lbCount = layout.leaderboardPlayers.length;
    summarySheet.getRange(layout.lbFirstDataRow, 3, lbCount, 8).setFormulas(lbFormulas);
    summarySheet.getRange(layout.lbFirstDataRow, 3, lbCount, 2).setNumberFormat('#,##0');
    summarySheet.getRange(layout.lbFirstDataRow, 5, lbCount, 1).setNumberFormat('0.0%');
    summarySheet.getRange(layout.lbFirstDataRow, 6, lbCount, 1).setNumberFormat('#,##0.0');
    summarySheet.getRange(layout.lbFirstDataRow, 7, lbCount, 3).setNumberFormat('#,##0');
    summarySheet.getRange(layout.lbFirstDataRow, 10, lbCount, 1).setNumberFormat('0.0%');
    applyAlternatingFills_(summarySheet, layout.lbFirstDataRow, layout.lbLastDataRow, 2, 10);
  }
}

// ---------------------------------------------------------------------------
// Public API Functions (called via google.script.run)
// ---------------------------------------------------------------------------

function getGame(gameIdOrTab) {
  var gameId = normalizeGameId_(gameIdOrTab);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var data = readGamesAndScores_(ss);
  var meta = data.gamesMetaById[gameId];
  if (!meta) {
    throw new Error('Game not found: ' + gameId);
  }
  var timings = readTimingsByGame_(ss);
  return buildGameObject_(meta, data.scoresByGame[gameId] || [], getCurrentUserEmail_(), timings.byGame[gameId] || []);
}

function getAppData() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var data = readGamesAndScores_(ss);
  var currentUserEmail = getCurrentUserEmail_();

  var knownPlayers = [];
  var knownPlayerSet = {};
  var stats = {};

  function ensurePlayer(name) {
    var clean = String(name || '').trim();
    if (!clean) {
      return;
    }
    if (!knownPlayerSet[clean]) {
      knownPlayerSet[clean] = true;
      knownPlayers.push(clean);
    }
    if (!stats[clean]) {
      stats[clean] = {
        games: 0,
        wins: 0,
        total: 0,
        high: -Infinity,
        low: Infinity,
        exactBids: 0,
        playedRounds: 0
      };
    }
  }

  // Keep player order consistent with Summary sheet header if present
  if (data.summarySheet) {
    var layout = locateSummaryLayout_(data.summarySheet);
    layout.playerCols.forEach(function (pc) { ensurePlayer(pc.name); });
    layout.leaderboardPlayers.forEach(function (lp) { ensurePlayer(lp.name); });
  }
  data.scorePlayers.forEach(ensurePlayer);

  var games = [];
  var activeGames = [];

  // Build game summaries & leaderboard directly from Games + Scores (returned newest-first)
  // Games & Scores are stored append-only (oldest -> newest), so iterate in reverse.
  for (var i = data.gamesMeta.length - 1; i >= 0; i--) {
    var meta = data.gamesMeta[i];
    var game = buildGameObject_(meta, data.scoresByGame[meta.gameId] || [], currentUserEmail);
    var scoresByPlayer = {};

    for (var p = 0; p < game.players.length; p++) {
      var pName = game.players[p];
      var sc = toSafeNumber_(game.totals.scores[p], 0);
      scoresByPlayer[pName] = sc;
      ensurePlayer(pName);

      // Career Leaderboard game stats include completed games only (matching Summary Status = "Complete")
      if (!game.inProgress) {
        stats[pName].games += 1;
        stats[pName].total += sc;
        if (sc > stats[pName].high) stats[pName].high = sc;
        if (sc < stats[pName].low) stats[pName].low = sc;
      }
      // Bid Accuracy % includes all scored rounds across all games (matching Summary!J)
      stats[pName].exactBids += toSafeNumber_(game.totals.exactBids[p], 0);
      stats[pName].playedRounds += toSafeNumber_(game.totals.completedPlayerRounds[p], 0);
    }

    if (!game.inProgress && game.winner && game.winner !== 'Draw!' && game.winner !== 'N/A' && stats[game.winner]) {
      stats[game.winner].wins += 1;
    }

    var maxScore = game.totals.scores.length
      ? Math.max.apply(null, game.totals.scores.map(function (v) { return toSafeNumber_(v, 0); }))
      : 0;

    var entry = {
      gameId: game.gameId,
      tabName: game.gameId,
      dateStr: game.dateStr,
      format: game.format,
      displayFormat: game.displayFormat,
      scoringSystem: game.scoringSystem,
      playerCount: game.playerCount,
      winner: game.winner,
      winningScore: toSafeNumber_(maxScore, 0),
      scoresByPlayer: scoresByPlayer,
      completedRounds: game.completedRounds,
      bidsEnteredRounds: game.bidsEnteredRounds,
      totalRounds: game.totalRounds,
      inProgress: game.inProgress,
      createdBy: game.createdBy,
      canEdit: game.canEdit,
      lockReason: game.lockReason
    };
    games.push(entry);

    if (game.inProgress) {
      activeGames.push({
        gameId: game.gameId,
        tabName: game.gameId,
        dateStr: game.dateStr,
        format: game.format,
        displayFormat: game.displayFormat,
        scoringSystem: game.scoringSystem,
        playerCount: game.playerCount,
        players: game.players.slice(),
        scoresByPlayer: scoresByPlayer,
        leader: game.winner,
        winningScore: toSafeNumber_(maxScore, 0),
        completedRounds: game.completedRounds,
        bidsEnteredRounds: game.bidsEnteredRounds,
        totalRounds: game.totalRounds,
        nextRoundIndex: game.nextRoundIndex,
        createdBy: game.createdBy,
        canEdit: game.canEdit,
        lockReason: game.lockReason
      });
    }
  }

  var leaderboard = knownPlayers.map(function (name) {
    var st = stats[name];
    return {
      player: name,
      gamesPlayed: st.games,
      wins: st.wins,
      winRate: st.games > 0 ? st.wins / st.games : 0,
      avgScore: st.games > 0 ? st.total / st.games : 0,
      highScore: st.high === -Infinity ? 0 : st.high,
      lowScore: st.low === Infinity ? 0 : st.low,
      totalScore: st.total,
      bidAccuracy: st.playedRounds > 0 ? st.exactBids / st.playedRounds : 0
    };
  });

  return {
    spreadsheetName: ss.getName(),
    knownPlayers: knownPlayers,
    games: games,
    leaderboard: leaderboard,
    activeGames: activeGames,
    currentUserEmail: currentUserEmail
  };
}

function insertGameRecords_(ss, gameId, dateParts, scoringSystem, formatSpec, players, firstLeadIndex, rawRounds, cleanNotes, createdBy) {
  var sheets = getRequiredSheets_(ss);
  var gamesSheet = sheets.gamesSheet;
  var scoresSheet = sheets.scoresSheet;

  ensureScoresScoreFormula_(scoresSheet);
  ensureGamesCreatedByHeader_(gamesSheet);

  // 1. Append new game to the bottom of Games (oldest -> newest)
  var nextGameRow = Math.max(2, gamesSheet.getLastRow() + 1);
  resetDataRowStyle_(gamesSheet, nextGameRow, 1, 8, COLOR_ROW_PLAIN);
  gamesSheet.getRange(nextGameRow, 1).setNumberFormat('@');
  gamesSheet.getRange(nextGameRow, 2).setNumberFormat('YYYY-MM-DD');
  gamesSheet.getRange(nextGameRow, 4).setNumberFormat('@');
  gamesSheet.getRange(nextGameRow, 1, 1, 8).setValues([[
    String(gameId),
    dateParts.iso,
    scoringSystem,
    formatSpec.format,
    players.length,
    formatSpec.cards.length,
    joinNotesLines_(cleanNotes),
    String(createdBy || '').trim().toLowerCase()
  ]]);

  // 2. Build all Scores rows (cols A..G only; NEVER write to col H!)
  var scoreRows = [];
  var n = players.length;
  for (var ri = 0; ri < formatSpec.cards.length; ri++) {
    var cards = formatSpec.cards[ri];
    var leadIdx = (firstLeadIndex + ri) % n;
    var rObj = (rawRounds && rawRounds[ri]) || {};
    for (var p = 0; p < n; p++) {
      var bVal = Array.isArray(rObj.bids) ? toNullableNumber_(rObj.bids[p]) : null;
      var wVal = Array.isArray(rObj.wons) ? toNullableNumber_(rObj.wons[p]) : null;
      scoreRows.push([
        String(gameId),
        ri + 1,
        cards,
        players[p],
        bVal === null ? '' : bVal,
        wVal === null ? '' : wVal,
        p === leadIdx ? 1 : 0
      ]);
    }
  }

  if (scoreRows.length > 0) {
    var nextScoreRow = Math.max(2, scoresSheet.getLastRow() + 1);
    var appendRange = scoresSheet.getRange(nextScoreRow, 1, scoreRows.length, 7);
    appendRange.setBackground(COLOR_ROW_PLAIN);
    appendRange.setFontColor('#000000');
    appendRange.setFontWeight('normal');
    scoresSheet.getRange(nextScoreRow, 1, scoreRows.length, 1).setNumberFormat('@');
    appendRange.setValues(scoreRows);
  }

  // 3. Only extend Summary if a brand-new player joins (Summary is otherwise 100% formula-driven)
  ensurePlayersInSummary_(ss, players);
}

function resolveFirstLeadIndex_(payload, playerCount) {
  if (payload.firstLeadIndex !== undefined && payload.firstLeadIndex !== null) {
    var fl = Number(payload.firstLeadIndex);
    if (isFinite(fl) && fl >= 0 && fl < playerCount) {
      return Math.floor(fl);
    }
  }
  if (payload.firstDealerIndex !== undefined && payload.firstDealerIndex !== null) {
    var fd = Number(payload.firstDealerIndex);
    if (isFinite(fd) && fd >= 0 && fd < playerCount) {
      return (Math.floor(fd) + 1) % playerCount;
    }
  }
  return 0;
}

function createGame(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    if (!payload) {
      throw new Error('Missing payload for createGame.');
    }
    var dateParts = parseDateParts(payload.dateStr);
    var players = validatePlayers_(payload.players);
    var maxAllowed = getMaxCardsForPlayers(players.length);
    var requestedMax = payload.maxCards !== undefined && payload.maxCards !== null
      ? Math.max(1, Math.min(maxAllowed, Math.floor(Number(payload.maxCards))))
      : maxAllowed;
    var formatSpec = payload.format
      ? parseFormatToCards(payload.format, requestedMax)
      : buildCardsSequence(requestedMax, payload.direction || DEFAULT_DIRECTION);
    if (formatSpec.maxCards > maxAllowed) {
      throw new Error('With ' + players.length + ' players, max cards per round is ' + maxAllowed + ' (got ' + formatSpec.maxCards + ').');
    }

    var scoringSystem = normalizeScoringSystem_(payload.scoringSystem || payload.format);
    var firstLeadIndex = resolveFirstLeadIndex_(payload, players.length);

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var existing = readGamesAndScores_(ss);
    var existingIds = existing.gamesMeta.map(function (m) { return m.gameId; });
    var gameId = buildUniqueGameId(dateParts.iso, existingIds);

    insertGameRecords_(ss, gameId, dateParts, scoringSystem, formatSpec, players, firstLeadIndex, [], [], getCurrentUserEmail_());
    appendTimingEvent_(ss, gameId, 'game_started', '', '', new Date().toISOString());
    SpreadsheetApp.flush();

    return {
      gameId: gameId,
      tabName: gameId,
      game: getGame(gameId)
    };
  } finally {
    lock.releaseLock();
  }
}

function importGame(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    if (!payload) {
      throw new Error('Missing payload for importGame.');
    }
    var dateParts = parseDateParts(payload.dateStr);
    var players = validatePlayers_(payload.players);
    var maxAllowed = getMaxCardsForPlayers(players.length);
    var rawRounds = Array.isArray(payload.rounds) ? payload.rounds : [];

    var formatSpec;
    if (payload.format) {
      formatSpec = parseFormatToCards(payload.format, maxAllowed);
    } else if (rawRounds.length > 0) {
      var peak = 0;
      rawRounds.forEach(function (r) {
        var c = Number((r && r.cards) || 0);
        if (c > peak) peak = c;
      });
      var firstCards = Number((rawRounds[0] && rawRounds[0].cards) || peak || maxAllowed);
      var dir = (peak === 1) ? 'single' : (firstCards === 1 ? 'up-down' : 'down-up');
      formatSpec = buildCardsSequence(Math.min(maxAllowed, peak || maxAllowed), dir);
    } else {
      formatSpec = buildCardsSequence(maxAllowed, payload.direction || DEFAULT_DIRECTION);
    }

    if (formatSpec.maxCards > maxAllowed) {
      throw new Error('With ' + players.length + ' players, max cards per round is ' + maxAllowed + ' (got ' + formatSpec.maxCards + ').');
    }
    if (rawRounds.length > formatSpec.cards.length) {
      throw new Error('Expected at most ' + formatSpec.cards.length + ' rounds for format ' + formatSpec.format + ', got ' + rawRounds.length + '.');
    }

    var scoringSystem = normalizeScoringSystem_(payload.scoringSystem || payload.format);
    var firstLeadIndex = resolveFirstLeadIndex_(payload, players.length);
    var cleanNotes = Array.isArray(payload.notes) ? payload.notes : [];

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var existing = readGamesAndScores_(ss);
    var existingIds = existing.gamesMeta.map(function (m) { return m.gameId; });
    var gameId = buildUniqueGameId(dateParts.iso, existingIds);

    insertGameRecords_(ss, gameId, dateParts, scoringSystem, formatSpec, players, firstLeadIndex, rawRounds, cleanNotes, getCurrentUserEmail_());
    SpreadsheetApp.flush();

    return {
      ok: true,
      gameId: gameId,
      tabName: gameId,
      game: getGame(gameId),
      appData: getAppData()
    };
  } finally {
    lock.releaseLock();
  }
}

function saveRound(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    var gameId = normalizeGameId_(payload && (payload.gameId || payload.tabName));
    if (!gameId) {
      throw new Error('Missing gameId for saveRound.');
    }
    var roundIndex0 = Number(payload.roundIndex);
    if (!isFinite(roundIndex0) || roundIndex0 < 0) {
      throw new Error('Invalid roundIndex: ' + payload.roundIndex);
    }
    var targetRoundNum = roundIndex0 + 1;

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var data = readGamesAndScores_(ss);
    var meta = data.gamesMetaById[gameId];
    if (!meta) {
      throw new Error('Game not found: ' + gameId);
    }
    var gameRows = data.scoresByGame[gameId] || [];
    var currentUserEmail = getCurrentUserEmail_();
    var game = buildGameObject_(meta, gameRows, currentUserEmail);
    assertCanEditGame_(game, meta, currentUserEmail);
    var matching = gameRows.filter(function (r) { return r.roundIndex === targetRoundNum; });
    if (matching.length === 0) {
      throw new Error('Round ' + targetRoundNum + ' not found for game ' + gameId);
    }

    var bids = payload.bids || [];
    var wons = payload.wons || [];
    var values = [];
    for (var i = 0; i < matching.length; i++) {
      var bVal = bids[i];
      var wVal = wons[i];
      var bidToWrite = (bVal === null || bVal === undefined || bVal === '') ? '' : Number(bVal);
      var wonToWrite = (wVal === null || wVal === undefined || wVal === '') ? '' : Number(wVal);
      values.push([bidToWrite, wonToWrite]);
    }

    // Write ONLY columns E:F (bid, won); NEVER touch column H (score)
    var isContiguous = true;
    for (var c = 1; c < matching.length; c++) {
      if (matching[c].rowNumber !== matching[c - 1].rowNumber + 1) {
        isContiguous = false;
        break;
      }
    }
    if (isContiguous) {
      data.scoresSheet.getRange(matching[0].rowNumber, 5, matching.length, 2).setValues(values);
    } else {
      for (var m = 0; m < matching.length; m++) {
        data.scoresSheet.getRange(matching[m].rowNumber, 5, 1, 2).setValues([values[m]]);
      }
    }

    var allBidsNow = values.length > 0;
    var allWonsNow = values.length > 0;
    for (var ti = 0; ti < values.length; ti++) {
      if (values[ti][0] === '') allBidsNow = false;
      if (values[ti][1] === '') allWonsNow = false;
    }

    var nowIso = new Date().toISOString();
    var existingTimings = readTimingsByGame_(ss).byGame[gameId] || [];
    var roundCards = matching[0].cards;
    if (allBidsNow && !hasTimingEvent_(existingTimings, 'bids_saved', targetRoundNum)) {
      appendTimingEvent_(ss, gameId, 'bids_saved', targetRoundNum, roundCards, nowIso);
      existingTimings.push({ eventType: 'bids_saved', roundIndex: targetRoundNum, cards: roundCards, timestamp: nowIso });
    }
    if (allBidsNow && allWonsNow && !hasTimingEvent_(existingTimings, 'round_saved', targetRoundNum)) {
      appendTimingEvent_(ss, gameId, 'round_saved', targetRoundNum, roundCards, nowIso);
      existingTimings.push({ eventType: 'round_saved', roundIndex: targetRoundNum, cards: roundCards, timestamp: nowIso });
    }
    if (allBidsNow && allWonsNow && data.gamesSheet.getLastColumn() >= 9) {
      data.gamesSheet.getRange(meta.rowNumber, 9).setValue('');
    }

    SpreadsheetApp.flush();
    var updatedGame = getGame(gameId);
    if (!updatedGame.inProgress && !hasTimingEvent_(existingTimings, 'game_finished', '')) {
      appendTimingEvent_(ss, gameId, 'game_finished', '', '', nowIso);
      SpreadsheetApp.flush();
      updatedGame = getGame(gameId);
    }
    return {
      ok: true,
      game: updatedGame
    };
  } finally {
    lock.releaseLock();
  }
}

function saveLiveTricks(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    var gameId = normalizeGameId_(payload && (payload.gameId || payload.tabName));
    if (!gameId) {
      throw new Error('Missing gameId for saveLiveTricks.');
    }
    var roundIndex0 = Number(payload.roundIndex);
    if (!isFinite(roundIndex0) || roundIndex0 < 0) {
      throw new Error('Invalid roundIndex: ' + payload.roundIndex);
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var data = readGamesAndScores_(ss);
    var meta = data.gamesMetaById[gameId];
    if (!meta) {
      throw new Error('Game not found: ' + gameId);
    }
    var currentUserEmail = getCurrentUserEmail_();
    var game = buildGameObject_(meta, data.scoresByGame[gameId] || [], currentUserEmail);
    assertCanEditGame_(game, meta, currentUserEmail);

    var rawCounts = Array.isArray(payload.playCounts) ? payload.playCounts : [];
    var counts = rawCounts.map(function (n) { return Math.max(0, Math.floor(Number(n) || 0)); });
    var last = (payload.lastTrickPlayer !== null && payload.lastTrickPlayer !== undefined && payload.lastTrickPlayer !== '' && isFinite(Number(payload.lastTrickPlayer)))
      ? Math.floor(Number(payload.lastTrickPlayer))
      : null;
    var allZero = counts.every(function (n) { return n === 0; });

    ensureGamesLiveTricksHeader_(data.gamesSheet);
    var cellVal = (allZero && last === null)
      ? ''
      : JSON.stringify({ r: Math.floor(roundIndex0), c: counts, last: last });
    data.gamesSheet.getRange(meta.rowNumber, 9).setNumberFormat('@').setValue(cellVal);
    SpreadsheetApp.flush();
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function updateFirstLead(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    var gameId = normalizeGameId_(payload && (payload.gameId || payload.tabName));
    if (!gameId) {
      throw new Error('Missing gameId for updateFirstLead.');
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var data = readGamesAndScores_(ss);
    var meta = data.gamesMetaById[gameId];
    if (!meta) {
      throw new Error('Game not found: ' + gameId);
    }
    var gameRows = data.scoresByGame[gameId] || [];
    var currentUserEmail = getCurrentUserEmail_();
    var game = buildGameObject_(meta, gameRows, currentUserEmail);
    assertCanEditGame_(game, meta, currentUserEmail);
    var n = game.players.length;
    if (n === 0) {
      throw new Error('No players found for game ' + gameId);
    }

    var newFirstLead = resolveFirstLeadIndex_(payload, n);
    var playerIdxByName = {};
    game.players.forEach(function (name, idx) { playerIdxByName[name] = idx; });

    // Check if all rows for this game are contiguous for a single batch write on column G
    var sortedRows = gameRows.slice().sort(function (a, b) { return a.rowNumber - b.rowNumber; });
    var isContiguous = sortedRows.length > 0;
    for (var i = 1; i < sortedRows.length; i++) {
      if (sortedRows[i].rowNumber !== sortedRows[i - 1].rowNumber + 1) {
        isContiguous = false;
        break;
      }
    }

    var leadFlags = sortedRows.map(function (sr) {
      var pIdx = playerIdxByName[sr.player];
      var expectedLead = (newFirstLead + (sr.roundIndex - 1)) % n;
      return [pIdx === expectedLead ? 1 : 0];
    });

    if (isContiguous) {
      data.scoresSheet.getRange(sortedRows[0].rowNumber, 7, sortedRows.length, 1).setValues(leadFlags);
    } else {
      for (var k = 0; k < sortedRows.length; k++) {
        data.scoresSheet.getRange(sortedRows[k].rowNumber, 7).setValue(leadFlags[k][0]);
      }
    }

    SpreadsheetApp.flush();
    return {
      ok: true,
      game: getGame(gameId)
    };
  } finally {
    lock.releaseLock();
  }
}

function updateFirstDealer(payload) {
  return updateFirstLead(payload);
}

function addGameNote(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    var gameId = normalizeGameId_(payload && (payload.gameId || payload.tabName));
    if (!gameId) {
      throw new Error('Missing gameId for addGameNote.');
    }
    var note = String(payload.note || '').trim();
    if (!note) {
      throw new Error('Note cannot be empty.');
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var data = readGamesAndScores_(ss);
    var meta = data.gamesMetaById[gameId];
    if (!meta) {
      throw new Error('Game not found: ' + gameId);
    }

    var updatedNotes = meta.notes.slice();
    updatedNotes.push(note.indexOf('- ') === 0 ? note : ('- ' + note));
    data.gamesSheet.getRange(meta.rowNumber, 7).setValue(updatedNotes.join('\n'));

    SpreadsheetApp.flush();
    return {
      ok: true,
      game: getGame(gameId)
    };
  } finally {
    lock.releaseLock();
  }
}

function endGameEarly(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    var gameId = normalizeGameId_(payload && (payload.gameId || payload.tabName));
    if (!gameId) {
      throw new Error('Missing gameId for endGameEarly.');
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var data = readGamesAndScores_(ss);
    var meta = data.gamesMetaById[gameId];
    if (!meta) {
      throw new Error('Game not found: ' + gameId);
    }

    var gameRows = data.scoresByGame[gameId] || [];
    var currentUserEmail = getCurrentUserEmail_();
    var game = buildGameObject_(meta, gameRows, currentUserEmail);
    if (!game.inProgress) {
      throw new Error('Game is already complete.');
    }
    assertCanEditGame_(game, meta, currentUserEmail);
    if (game.completedRounds < 1) {
      throw new Error('Complete at least 1 round before ending a game early.');
    }

    var incompleteRoundNums = {};
    for (var ri = 0; ri < game.rounds.length; ri++) {
      if (!game.rounds[ri].isComplete) {
        incompleteRoundNums[ri + 1] = true;
      }
    }
    var rowsToDelete = gameRows
      .filter(function (r) { return Boolean(incompleteRoundNums[r.roundIndex]); })
      .map(function (r) { return r.rowNumber; })
      .sort(function (a, b) { return b - a; });

    var i = 0;
    while (i < rowsToDelete.length) {
      var highRow = rowsToDelete[i];
      var count = 1;
      while (i + count < rowsToDelete.length && rowsToDelete[i + count] === highRow - count) {
        count += 1;
      }
      data.scoresSheet.deleteRows(highRow - count + 1, count);
      i += count;
    }

    var originalTotal = game.totalRounds;
    var completedCards = [];
    for (var cc = 0; cc < game.rounds.length; cc++) {
      if (game.rounds[cc].isComplete) {
        completedCards.push(game.rounds[cc].cards);
      }
    }
    var inferredFormat = inferFormatFromCards(completedCards) || meta.format;
    var updatedNotes = meta.notes.slice();
    updatedNotes.push('- Ended early after R' + game.completedRounds + ' of ' + originalTotal);
    data.gamesSheet.getRange(meta.rowNumber, 4).setNumberFormat('@').setValue(inferredFormat);
    data.gamesSheet.getRange(meta.rowNumber, 6).setValue(game.completedRounds);
    data.gamesSheet.getRange(meta.rowNumber, 7).setValue(updatedNotes.join('\n'));
    if (data.gamesSheet.getLastColumn() >= 9) {
      data.gamesSheet.getRange(meta.rowNumber, 9).setValue('');
    }
    var existingEndTimings = readTimingsByGame_(ss).byGame[gameId] || [];
    if (!hasTimingEvent_(existingEndTimings, 'game_finished', '')) {
      appendTimingEvent_(ss, gameId, 'game_finished', '', '', new Date().toISOString());
    }
    SpreadsheetApp.flush();

    return {
      ok: true,
      game: getGame(gameId),
      appData: getAppData()
    };
  } finally {
    lock.releaseLock();
  }
}

function deleteGame(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    var gameId = typeof payload === 'string'
      ? normalizeGameId_(payload)
      : normalizeGameId_(payload && (payload.gameId || payload.tabName));
    if (!gameId) {
      throw new Error('Missing gameId for deleteGame.');
    }
    if (gameId === SUMMARY_SHEET_NAME || gameId === GAMES_SHEET_NAME || gameId === SCORES_SHEET_NAME || gameId === TIMINGS_SHEET_NAME) {
      throw new Error('Cannot delete system sheet: ' + gameId);
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var data = readGamesAndScores_(ss);
    var meta = data.gamesMetaById[gameId];
    if (!meta) {
      throw new Error('Game not found: ' + gameId);
    }

    var currentUserEmail = getCurrentUserEmail_();
    var game = buildGameObject_(meta, data.scoresByGame[gameId] || [], currentUserEmail);
    if (!game.inProgress) {
      throw new Error('Completed games cannot be deleted.');
    }
    assertCanEditGame_(game, meta, currentUserEmail);

    // Delete matching rows from Scores in contiguous bottom-to-top blocks
    var rowsToDelete = (data.scoresByGame[gameId] || [])
      .map(function (r) { return r.rowNumber; })
      .sort(function (a, b) { return b - a; });

    var i = 0;
    while (i < rowsToDelete.length) {
      var highRow = rowsToDelete[i];
      var count = 1;
      while (i + count < rowsToDelete.length && rowsToDelete[i + count] === highRow - count) {
        count += 1;
      }
      var startRow = highRow - count + 1;
      data.scoresSheet.deleteRows(startRow, count);
      i += count;
    }

    // Delete matching rows from Timings if the tab exists
    var timingsData = readTimingsByGame_(ss);
    if (timingsData.sheet && timingsData.byGame[gameId] && timingsData.byGame[gameId].length > 0) {
      var tRowsToDelete = timingsData.byGame[gameId]
        .map(function (r) { return r.rowNumber; })
        .sort(function (a, b) { return b - a; });
      var ti = 0;
      while (ti < tRowsToDelete.length) {
        var tHigh = tRowsToDelete[ti];
        var tCount = 1;
        while (ti + tCount < tRowsToDelete.length && tRowsToDelete[ti + tCount] === tHigh - tCount) {
          tCount += 1;
        }
        timingsData.sheet.deleteRows(tHigh - tCount + 1, tCount);
        ti += tCount;
      }
    }

    // Delete game row from Games (Summary is 100% formula-driven and updates automatically)
    data.gamesSheet.deleteRow(meta.rowNumber);
    SpreadsheetApp.flush();

    return {
      ok: true,
      deletedTab: gameId,
      deletedGameId: gameId,
      appData: getAppData()
    };
  } finally {
    lock.releaseLock();
  }
}

// Export pure helpers and API for Node.js unit/integration tests
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SUMMARY_SHEET_NAME: SUMMARY_SHEET_NAME,
    GAMES_SHEET_NAME: GAMES_SHEET_NAME,
    SCORES_SHEET_NAME: SCORES_SHEET_NAME,
    TIMINGS_SHEET_NAME: TIMINGS_SHEET_NAME,
    MIN_PLAYERS: MIN_PLAYERS,
    MAX_PLAYERS: MAX_PLAYERS,
    DECK_SIZE: DECK_SIZE,
    DEFAULT_MAX_CARDS: DEFAULT_MAX_CARDS,
    SCORES_HEADER_FORMULA: SCORES_HEADER_FORMULA,
    colIndexToLetter: colIndexToLetter,
    parseDateParts: parseDateParts,
    buildUniqueGameId: buildUniqueGameId,
    getMaxCardsForPlayers: getMaxCardsForPlayers,
    buildCardsSequence: buildCardsSequence,
    parseFormatToCards: parseFormatToCards,
    inferFormatFromCards: inferFormatFromCards,
    computeRoundScore: computeRoundScore,
    computeWinner: computeWinner,
    buildGameTimings: buildGameTimings,
    toNullableNumber_: toNullableNumber_,
    toSafeNumber_: toSafeNumber_,
    formatDateValue_: formatDateValue_,
    computeGameAccess_: computeGameAccess_,
    getAppData: getAppData,
    getGame: getGame,
    createGame: createGame,
    importGame: importGame,
    saveRound: saveRound,
    saveLiveTricks: saveLiveTricks,
    updateFirstLead: updateFirstLead,
    updateFirstDealer: updateFirstDealer,
    addGameNote: addGameNote,
    endGameEarly: endGameEarly,
    deleteGame: deleteGame
  };
}
