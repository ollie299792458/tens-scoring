/**
 * Tens (Contract Whist) — Google Apps Script Backend
 *
 * Normalized 3-sheet schema:
 *   - Summary : Career Game Log (B5:...) & Player Career Leaderboard (B..J)
 *   - Games   : game_id | date | scoring_system | format | player_count | rounds | notes
 *   - Scores  : game_id | round_index | cards | player | bid | won | lead | score
 *
 * Deploy as a Web App:
 *   Execute as: Me
 *   Who has access: Only myself
 */

var SUMMARY_SHEET_NAME = 'Summary';
var GAMES_SHEET_NAME = 'Games';
var SCORES_SHEET_NAME = 'Scores';

var MIN_PLAYERS = 2;
var MAX_PLAYERS = 52;
var DECK_SIZE = 52;
var DEFAULT_MAX_CARDS = 10;
var DEFAULT_DIRECTION = 'down-up'; // M-1-M
var DEFAULT_SCORING = 'Quadratic';

var GAME_LOG_HEADER_ROW = 5;
var GAME_LOG_FIRST_DATA_ROW = 6;
var GAME_LOG_FIRST_PLAYER_COL = 8; // Column H (B=Date, C=Game ID, D=Format, E=Scoring, F=Winner, G=Winning Score)

var COLOR_HEADER_BG = '#316A41';
var COLOR_HEADER_FG = '#FFFFFF';
var COLOR_SECTION_BG = '#D1E7D3';
var COLOR_ROW_ALT = '#F6FAF3';
var COLOR_ROW_PLAIN = '#FFFFFF';

var SCORES_HEADER_FORMULA =
  '={"score"; ARRAYFORMULA(IF((A2:A="")+(E2:E="")+(F2:F=""), "", ' +
  'IF(VLOOKUP(A2:A, Games!A:C, 3, FALSE)="Linear", ' +
  'IF(E2:E=F2:F, 10+E2:E, F2:F), ' +
  'IF(E2:E=F2:F, 10+E2:E^2, F2:F-(F2:F-E2:E)^2))))}';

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

function formatDateValue_(val, gameId) {
  if (val instanceof Date && !isNaN(val.getTime())) {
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
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Tens — Contract Whist')
    .addMetaTag(
      'viewport',
      'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'
    );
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
  var currentFormula = String(h1.getFormula() || '');
  if (
    !currentFormula ||
    currentFormula.toUpperCase().indexOf('ARRAYFORMULA') === -1 ||
    currentFormula.indexOf('A2:A') === -1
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
  var gamesLastRow = sheets.gamesSheet.getLastRow();
  var gamesMeta = [];
  var gamesMetaById = {};

  if (gamesLastRow >= 2) {
    var gVals = sheets.gamesSheet.getRange(2, 1, gamesLastRow - 1, 7).getValues();
    for (var i = 0; i < gVals.length; i++) {
      var row = gVals[i];
      var gameId = normalizeGameId_(row[0]);
      if (!gameId) {
        continue;
      }
      var meta = {
        rowNumber: 2 + i,
        gameId: gameId,
        dateStr: formatDateValue_(row[1], ''),
        rawDate: row[1],
        scoringSystem: normalizeScoringSystem_(row[2]),
        format: String(row[3] || '').trim() || '10-1-10',
        playerCount: toSafeNumber_(row[4], 0),
        roundsCount: toSafeNumber_(row[5], 0),
        notes: splitNotesText_(row[6])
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

function buildGameObject_(meta, scoreRows) {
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
  var firstLeadIndex = rounds.length > 0 ? rounds[0].leadIndex : 0;
  var firstDealerIndex = playerCount > 0 ? (firstLeadIndex - 1 + playerCount) % playerCount : 0;
  var winner = computeWinner(players, totalScores);

  return {
    gameId: meta.gameId,
    tabName: meta.gameId, // convenience alias
    dateStr: meta.dateStr,
    scoringSystem: scoringSystem,
    format: meta.format,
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
    inProgress: completedRounds < totalRounds
  };
}

// ---------------------------------------------------------------------------
// Summary Sheet Reconciliation
// ---------------------------------------------------------------------------

function locateSummaryLayout_(summarySheet) {
  var lastRow = Math.max(summarySheet.getLastRow(), 24);
  var lastCol = Math.max(summarySheet.getLastColumn(), 18);
  var values = summarySheet.getRange(1, 1, lastRow, lastCol).getValues();

  // Game Log player columns on row 5 (H5..)
  var row5 = values[GAME_LOG_HEADER_ROW - 1] || [];
  var playerCols = [];
  var col = GAME_LOG_FIRST_PLAYER_COL;
  while (col <= row5.length) {
    var header = String(row5[col - 1] || '').trim();
    if (!header) {
      break;
    }
    playerCols.push({ name: header, col: col, letter: colIndexToLetter(col) });
    col += 1;
  }
  var lastPlayerCol = playerCols.length > 0
    ? playerCols[playerCols.length - 1].col
    : GAME_LOG_FIRST_PLAYER_COL - 1;

  // Locate "Player Career Leaderboard" section in column B
  var leaderboardTitleRow = -1;
  for (var r = GAME_LOG_FIRST_DATA_ROW - 1; r < values.length; r++) {
    var cellB = String((values[r] || [])[1] || '').trim();
    if (cellB === 'Player Career Leaderboard') {
      leaderboardTitleRow = r + 1;
      break;
    }
  }

  // Count existing Game Log rows between row 6 and leaderboardTitleRow - 1 (non-empty col C)
  var gameSearchEnd = leaderboardTitleRow > 0 ? leaderboardTitleRow - 3 : values.length;
  var gameLogRowCount = 0;
  for (var gr = GAME_LOG_FIRST_DATA_ROW; gr <= gameSearchEnd; gr++) {
    var idCell = normalizeGameId_((values[gr - 1] || [])[2]);
    if (idCell) {
      gameLogRowCount += 1;
    } else if (gr > GAME_LOG_FIRST_DATA_ROW && gameLogRowCount > 0) {
      break;
    }
  }
  var lastGameRow = GAME_LOG_FIRST_DATA_ROW + gameLogRowCount - 1;

  // Leaderboard rows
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

  return {
    values: values,
    playerCols: playerCols,
    lastPlayerCol: lastPlayerCol,
    gameLogRowCount: gameLogRowCount,
    lastGameRow: lastGameRow,
    leaderboardTitleRow: leaderboardTitleRow,
    lbHeaderRow: lbHeaderRow,
    lbFirstDataRow: lbFirstDataRow,
    lbLastDataRow: lbLastDataRow,
    leaderboardPlayers: leaderboardPlayers
  };
}

function buildSummaryPlayerFormula_(row, colLetter) {
  return (
    '=IF(COUNTIFS(Scores!$A:$A, $C' + row + ', Scores!$D:$D, ' + colLetter + '$5)=0, "", ' +
    'SUMIFS(Scores!$H:$H, Scores!$A:$A, $C' + row + ', Scores!$D:$D, ' + colLetter + '$5))'
  );
}

function syncSummaryAfterGamesChange_(ss, extraPlayers) {
  var summarySheet = ss.getSheetByName(SUMMARY_SHEET_NAME);
  if (!summarySheet) {
    return;
  }
  var gamesSheet = ss.getSheetByName(GAMES_SHEET_NAME);
  var scoresSheet = ss.getSheetByName(SCORES_SHEET_NAME);
  var numGames = gamesSheet ? Math.max(0, gamesSheet.getLastRow() - 1) : 0;
  var lastScoresRow = scoresSheet ? Math.max(scoresSheet.getLastRow(), 2) : 2;

  var layout = locateSummaryLayout_(summarySheet);

  // 1. Collect any new players from extraPlayers (and Scores tab)
  var existingPlayerMap = {};
  layout.playerCols.forEach(function (pc) { existingPlayerMap[pc.name] = true; });
  var existingLbMap = {};
  layout.leaderboardPlayers.forEach(function (lp) { existingLbMap[lp.name] = true; });

  var candidates = (extraPlayers || []).slice();
  if (scoresSheet && scoresSheet.getLastRow() >= 2) {
    var playerColVals = scoresSheet.getRange(2, 4, scoresSheet.getLastRow() - 1, 1).getValues();
    for (var sc = 0; sc < playerColVals.length; sc++) {
      var pn = String(playerColVals[sc][0] || '').trim();
      if (pn) {
        candidates.push(pn);
      }
    }
  }

  var newPlayers = [];
  candidates.forEach(function (name) {
    var clean = String(name || '').trim();
    if (clean && !existingPlayerMap[clean]) {
      newPlayers.push(clean);
      existingPlayerMap[clean] = true;
    }
  });

  if (newPlayers.length > 0) {
    var oldLastCol = layout.lastPlayerCol;
    var nextCol = oldLastCol + 1;
    for (var np = 0; np < newPlayers.length; np++) {
      var pName = newPlayers[np];
      var headerCell = summarySheet.getRange(GAME_LOG_HEADER_ROW, nextCol);
      headerCell.setValue(pName);
      headerCell.setBackground(COLOR_HEADER_BG);
      headerCell.setFontColor(COLOR_HEADER_FG);
      headerCell.setFontWeight('bold');
      headerCell.setHorizontalAlignment('center');

      layout.playerCols.push({ name: pName, col: nextCol, letter: colIndexToLetter(nextCol) });
      layout.lastPlayerCol = nextCol;
      nextCol += 1;
    }

    if (layout.lastPlayerCol > oldLastCol) {
      setMergeSpan_(summarySheet, 2, 2, layout.lastPlayerCol);
      setMergeSpan_(summarySheet, 4, 2, layout.lastPlayerCol);
    }

    // Append missing players to Career Leaderboard
    if (layout.leaderboardTitleRow > 0) {
      newPlayers.forEach(function (newP) {
        if (!existingLbMap[newP]) {
          var lbRow = layout.lbLastDataRow + 1;
          var nameCell = summarySheet.getRange(lbRow, 2);
          nameCell.setValue(newP);
          nameCell.setFontWeight('normal');
          nameCell.setFontColor('#000000');
          summarySheet.getRange(lbRow, 2, 1, 9).setBackground(
            lbRow % 2 === 0 ? COLOR_ROW_ALT : COLOR_ROW_PLAIN
          );
          layout.leaderboardPlayers.push({ name: newP, row: lbRow });
          layout.lbLastDataRow = lbRow;
          existingLbMap[newP] = true;
        }
      });
    }
  }

  // Also ensure any existing Game Log column players missing from Leaderboard are appended
  if (layout.leaderboardTitleRow > 0) {
    layout.playerCols.forEach(function (pc) {
      if (!existingLbMap[pc.name]) {
        var lbRow = layout.lbLastDataRow + 1;
        var nameCell = summarySheet.getRange(lbRow, 2);
        nameCell.setValue(pc.name);
        nameCell.setFontWeight('normal');
        nameCell.setFontColor('#000000');
        layout.leaderboardPlayers.push({ name: pc.name, row: lbRow });
        layout.lbLastDataRow = lbRow;
        existingLbMap[pc.name] = true;
      }
    });
  }

  // 2. Reconcile Game Log row count to match Games rows 2..(1+numGames)
  var currentRows = layout.gameLogRowCount;
  if (numGames > currentRows) {
    var toInsert = numGames - currentRows;
    for (var ins = 0; ins < toInsert; ins++) {
      summarySheet.insertRowBefore(GAME_LOG_FIRST_DATA_ROW);
    }
  } else if (numGames < currentRows) {
    var toDelete = currentRows - numGames;
    for (var del = 0; del < toDelete; del++) {
      summarySheet.deleteRow(GAME_LOG_FIRST_DATA_ROW);
    }
  }

  // Re-locate after row insertions/deletions
  layout = locateSummaryLayout_(summarySheet);
  var lastPlayerCol = Math.max(layout.lastPlayerCol, GAME_LOG_FIRST_PLAYER_COL);
  var lastPlayerLetter = colIndexToLetter(lastPlayerCol);
  var targetLastGameRow = numGames > 0 ? (GAME_LOG_FIRST_DATA_ROW + numGames - 1) : GAME_LOG_FIRST_DATA_ROW;

  // 3. Rewrite all Game Log formulas for rows 6..(5+numGames)
  if (numGames > 0 && layout.playerCols.length > 0) {
    var gridWidth = lastPlayerCol - 1; // B..lastPlayerCol
    var formulaRows = [];
    for (var i = 0; i < numGames; i++) {
      var r = GAME_LOG_FIRST_DATA_ROW + i;
      var gRow = 2 + i;
      var rowFormulas = [
        '=IF(Games!B' + gRow + '="", "", Games!B' + gRow + ')',
        '=Games!A' + gRow,
        '=Games!D' + gRow,
        '=Games!C' + gRow,
        '=IF(COUNT(H' + r + ':' + lastPlayerLetter + r + ')=0, "N/A", IF(COUNTIF(H' + r + ':' + lastPlayerLetter + r + ', G' + r + ')>1, "Draw!", INDEX($H$5:$' + lastPlayerLetter + '$5, 1, MATCH(G' + r + ', H' + r + ':' + lastPlayerLetter + r + ', 0))))',
        '=IF(COUNT(H' + r + ':' + lastPlayerLetter + r + ')=0, 0, MAX(H' + r + ':' + lastPlayerLetter + r + '))'
      ];
      for (var pCol = GAME_LOG_FIRST_PLAYER_COL; pCol <= lastPlayerCol; pCol++) {
        rowFormulas.push(buildSummaryPlayerFormula_(r, colIndexToLetter(pCol)));
      }
      formulaRows.push(rowFormulas);

      var rowBg = r % 2 === 0 ? COLOR_ROW_ALT : COLOR_ROW_PLAIN;
      resetDataRowStyle_(summarySheet, r, 2, gridWidth, rowBg);
    }

    summarySheet.getRange(GAME_LOG_FIRST_DATA_ROW, 2, numGames, gridWidth).setFormulas(formulaRows);
    summarySheet.getRange(GAME_LOG_FIRST_DATA_ROW, 2, numGames, 1).setNumberFormat('YYYY-MM-DD');
    summarySheet.getRange(GAME_LOG_FIRST_DATA_ROW, 3, numGames, 2).setNumberFormat('@');
    summarySheet.getRange(GAME_LOG_FIRST_DATA_ROW, 7, numGames, lastPlayerCol - 6).setNumberFormat('#,##0');
  }

  // 4. Rewrite Career Leaderboard header & formulas (C..J, including Bid Accuracy %)
  if (layout.leaderboardTitleRow > 0) {
    setMergeSpan_(summarySheet, layout.leaderboardTitleRow, 2, 10);
    if (layout.lbHeaderRow > 0) {
      var accHeader = summarySheet.getRange(layout.lbHeaderRow, 10);
      accHeader.setValue('Bid Accuracy %');
      accHeader.setBackground(COLOR_HEADER_BG);
      accHeader.setFontColor(COLOR_HEADER_FG);
      accHeader.setFontWeight('bold');
      accHeader.setHorizontalAlignment('center');
    }

    if (layout.leaderboardPlayers.length > 0) {
      var scoreGrid = '$H$6:$' + lastPlayerLetter + '$' + targetLastGameRow;
      var headerRowRef = '$H$5:$' + lastPlayerLetter + '$5';
      var winnerColRef = '$F$6:$F$' + targetLastGameRow;
      var sPlayerRef = 'Scores!$D$2:$D' + lastScoresRow;
      var sBidRef = 'Scores!$E$2:$E' + lastScoresRow;
      var sWonRef = 'Scores!$F$2:$F' + lastScoresRow;

      var lbFormulas = [];
      for (var li = 0; li < layout.leaderboardPlayers.length; li++) {
        var lr = layout.leaderboardPlayers[li].row;
        lbFormulas.push([
          '=COUNT(INDEX(' + scoreGrid + ',0,MATCH($B' + lr + ',' + headerRowRef + ',0)))',
          '=COUNTIF(' + winnerColRef + ',$B' + lr + ')',
          '=IFERROR(D' + lr + '/C' + lr + ',0)',
          '=IFERROR(AVERAGE(INDEX(' + scoreGrid + ',0,MATCH($B' + lr + ',' + headerRowRef + ',0))),0)',
          '=IFERROR(MAX(INDEX(' + scoreGrid + ',0,MATCH($B' + lr + ',' + headerRowRef + ',0))),0)',
          '=IFERROR(MIN(INDEX(' + scoreGrid + ',0,MATCH($B' + lr + ',' + headerRowRef + ',0))),0)',
          '=SUM(INDEX(' + scoreGrid + ',0,MATCH($B' + lr + ',' + headerRowRef + ',0)))',
          '=IFERROR(SUMPRODUCT((' + sPlayerRef + '=$B' + lr + ')*(' + sBidRef + '<>"")*(' + sWonRef + '<>"")*(' + sBidRef + '=' + sWonRef + '))/SUMPRODUCT((' + sPlayerRef + '=$B' + lr + ')*(' + sBidRef + '<>"")*(' + sWonRef + '<>"")),0)'
        ]);
      }

      var lbCount = layout.leaderboardPlayers.length;
      summarySheet.getRange(layout.lbFirstDataRow, 3, lbCount, 8).setFormulas(lbFormulas);
      summarySheet.getRange(layout.lbFirstDataRow, 3, lbCount, 2).setNumberFormat('#,##0');
      summarySheet.getRange(layout.lbFirstDataRow, 5, lbCount, 1).setNumberFormat('0.0%');
      summarySheet.getRange(layout.lbFirstDataRow, 6, lbCount, 1).setNumberFormat('0.0');
      summarySheet.getRange(layout.lbFirstDataRow, 7, lbCount, 3).setNumberFormat('#,##0');
      summarySheet.getRange(layout.lbFirstDataRow, 10, lbCount, 1).setNumberFormat('0.0%');
      applyAlternatingFills_(summarySheet, layout.lbFirstDataRow, layout.lbLastDataRow, 2, 10);
    }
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
  return buildGameObject_(meta, data.scoresByGame[gameId] || []);
}

function getAppData() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var data = readGamesAndScores_(ss);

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

  // Build game summaries & leaderboard directly from Games + Scores so sheet formula errors never break the app
  for (var i = 0; i < data.gamesMeta.length; i++) {
    var meta = data.gamesMeta[i];
    var game = buildGameObject_(meta, data.scoresByGame[meta.gameId] || []);
    var scoresByPlayer = {};

    for (var p = 0; p < game.players.length; p++) {
      var pName = game.players[p];
      var sc = toSafeNumber_(game.totals.scores[p], 0);
      scoresByPlayer[pName] = sc;
      ensurePlayer(pName);

      stats[pName].games += 1;
      stats[pName].total += sc;
      if (sc > stats[pName].high) stats[pName].high = sc;
      if (sc < stats[pName].low) stats[pName].low = sc;
      stats[pName].exactBids += toSafeNumber_(game.totals.exactBids[p], 0);
      stats[pName].playedRounds += toSafeNumber_(game.totals.completedPlayerRounds[p], 0);
    }

    if (game.winner && game.winner !== 'Draw!' && game.winner !== 'N/A' && stats[game.winner]) {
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
      scoringSystem: game.scoringSystem,
      playerCount: game.playerCount,
      winner: game.winner,
      winningScore: toSafeNumber_(maxScore, 0),
      scoresByPlayer: scoresByPlayer,
      completedRounds: game.completedRounds,
      bidsEnteredRounds: game.bidsEnteredRounds,
      totalRounds: game.totalRounds,
      inProgress: game.inProgress
    };
    games.push(entry);

    if (game.inProgress) {
      activeGames.push({
        gameId: game.gameId,
        tabName: game.gameId,
        dateStr: game.dateStr,
        format: game.format,
        scoringSystem: game.scoringSystem,
        playerCount: game.playerCount,
        players: game.players.slice(),
        scoresByPlayer: scoresByPlayer,
        leader: game.winner,
        winningScore: toSafeNumber_(maxScore, 0),
        completedRounds: game.completedRounds,
        bidsEnteredRounds: game.bidsEnteredRounds,
        totalRounds: game.totalRounds,
        nextRoundIndex: game.nextRoundIndex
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
    activeGames: activeGames
  };
}

function insertGameRecords_(ss, gameId, dateParts, scoringSystem, formatSpec, players, firstLeadIndex, rawRounds, cleanNotes) {
  var sheets = getRequiredSheets_(ss);
  var gamesSheet = sheets.gamesSheet;
  var scoresSheet = sheets.scoresSheet;

  ensureScoresScoreFormula_(scoresSheet);

  // 1. Insert new game at Row 2 of Games (newest first)
  gamesSheet.insertRowBefore(2);
  resetDataRowStyle_(gamesSheet, 2, 1, 7, COLOR_ROW_PLAIN);
  gamesSheet.getRange(2, 1).setNumberFormat('@');
  gamesSheet.getRange(2, 2).setNumberFormat('YYYY-MM-DD');
  gamesSheet.getRange(2, 4).setNumberFormat('@');
  gamesSheet.getRange(2, 1, 1, 7).setValues([[
    String(gameId),
    dateParts.iso,
    scoringSystem,
    formatSpec.format,
    players.length,
    formatSpec.cards.length,
    joinNotesLines_(cleanNotes)
  ]]);

  // 2. Build all Scores rows (cols A..G only; NEVER overwrite col H formula!)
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
    scoresSheet.insertRowsBefore(2, scoreRows.length);
    var insertRange = scoresSheet.getRange(2, 1, scoreRows.length, 7);
    insertRange.setBackground(COLOR_ROW_PLAIN);
    insertRange.setFontColor('#000000');
    insertRange.setFontWeight('normal');
    scoresSheet.getRange(2, 1, scoreRows.length, 1).setNumberFormat('@');
    insertRange.setValues(scoreRows);
  }

  // 3. Reconcile Summary Game Log + Career Leaderboard
  syncSummaryAfterGamesChange_(ss, players);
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

    insertGameRecords_(ss, gameId, dateParts, scoringSystem, formatSpec, players, firstLeadIndex, [], []);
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

    insertGameRecords_(ss, gameId, dateParts, scoringSystem, formatSpec, players, firstLeadIndex, rawRounds, cleanNotes);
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
    if (!data.gamesMetaById[gameId]) {
      throw new Error('Game not found: ' + gameId);
    }
    var gameRows = data.scoresByGame[gameId] || [];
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

    SpreadsheetApp.flush();
    return {
      ok: true,
      game: getGame(gameId)
    };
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
    var game = buildGameObject_(meta, gameRows);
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
    if (gameId === SUMMARY_SHEET_NAME || gameId === GAMES_SHEET_NAME || gameId === SCORES_SHEET_NAME) {
      throw new Error('Cannot delete system sheet: ' + gameId);
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var data = readGamesAndScores_(ss);
    var meta = data.gamesMetaById[gameId];
    if (!meta) {
      throw new Error('Game not found: ' + gameId);
    }

    var game = buildGameObject_(meta, data.scoresByGame[gameId] || []);
    if (!game.inProgress) {
      throw new Error('Completed games cannot be deleted.');
    }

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

    // Delete game row from Games
    data.gamesSheet.deleteRow(meta.rowNumber);

    // Reconcile Summary sheet
    syncSummaryAfterGamesChange_(ss, []);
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
    computeRoundScore: computeRoundScore,
    computeWinner: computeWinner,
    toNullableNumber_: toNullableNumber_,
    toSafeNumber_: toSafeNumber_,
    getAppData: getAppData,
    getGame: getGame,
    createGame: createGame,
    importGame: importGame,
    saveRound: saveRound,
    updateFirstLead: updateFirstLead,
    updateFirstDealer: updateFirstDealer,
    addGameNote: addGameNote,
    deleteGame: deleteGame
  };
}
