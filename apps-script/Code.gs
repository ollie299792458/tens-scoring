/**
 * Tens (Contract Whist) — Google Apps Script Backend
 *
 * Attach this script (with Index.html) to your Tens Google Sheet via
 * Extensions -> Apps Script, then deploy as a Web App:
 *   Execute as: Me
 *   Who has access: Only myself
 */

var SUMMARY_SHEET_NAME = 'Summary';
var TEMPLATE_SHEET_NAME = 'Template';
var DEFAULT_FORMAT = '10-1-10 Quadratic';
var LINEAR_FORMAT = '1-10-1 Linear';
var TOTAL_ROUNDS = 19;
var FIRST_ROUND_ROW = 4;
var LAST_ROUND_ROW = FIRST_ROUND_ROW + TOTAL_ROUNDS - 1; // 22
var GAME_LOG_HEADER_ROW = 5;
var GAME_LOG_FIRST_DATA_ROW = 6;
var GAME_LOG_FIRST_PLAYER_COL = 7; // Column G

var COLOR_HEADER_BG = '#306A42';
var COLOR_HEADER_FG = '#FFFFFF';
var COLOR_ROW_ALT = '#F6FAF3';
var COLOR_ROW_PLAIN = '#FFFFFF';

// 1-based column indices matching Template & existing game sheets
var PLAYER_SLOTS = [
  { score: 3, bid: 4, won: 5, dealer: 6 },     // C, D, E, F
  { score: 7, bid: 8, won: 9, dealer: 10 },    // G, H, I, J
  { score: 11, bid: 12, won: 13, dealer: 14 }, // K, L, M, N
  { score: 15, bid: 16, won: 17, dealer: 18 }, // O, P, Q, R
  { score: 19, bid: 20, won: 21, dealer: 22 }  // S, T, U, V
];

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

function buildUniqueTabName(dateStr, existingNames) {
  var parts = parseDateParts(dateStr);
  var base = parts.compact;
  var existingSet = {};
  (existingNames || []).forEach(function (name) {
    existingSet[String(name)] = true;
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

function computeRoundScore(bid, won, format) {
  if (bid === null || bid === undefined || bid === '' ||
      won === null || won === undefined || won === '') {
    return 0;
  }
  var b = Number(bid);
  var w = Number(won);
  if (!isFinite(b) || !isFinite(w)) {
    return 0;
  }
  var isLinear = String(format || DEFAULT_FORMAT).toLowerCase().indexOf('linear') !== -1;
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

function buildWinnerFormula(playerCount) {
  var count = Math.max(1, Math.min(PLAYER_SLOTS.length, Number(playerCount) || 5));
  var nameRefs = [];
  var scoreRefs = [];
  for (var i = 0; i < count; i++) {
    var colLetter = colIndexToLetter(PLAYER_SLOTS[i].score);
    nameRefs.push(colLetter + '1');
    scoreRefs.push(colLetter + '3');
  }
  return (
    '=let(\n' +
    '    names, {' + nameRefs.join(', ') + '},\n' +
    '    scores, {' + scoreRefs.join(', ') + '},\n' +
    '    maxscore, MAX(scores),\n' +
    '\n' +
    '    IF(maxscore = 0, \n' +
    '        "N/A", \n' +
    '        IF(COUNTIF(scores, maxscore) > 1, \n' +
    '            "Draw!", \n' +
    '            INDEX(names, MATCH(maxscore, scores, 0))\n' +
    '        )\n' +
    '    )\n' +
    ')'
  );
}

function toNullableNumber_(val) {
  if (val === '' || val === null || val === undefined) {
    return null;
  }
  var n = Number(val);
  return isFinite(n) ? n : null;
}

function formatDateValue_(val, tabName) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    var y = val.getFullYear();
    var m = String(val.getMonth() + 1).padStart(2, '0');
    var d = String(val.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }
  var s = String(val || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s;
  }
  var tabMatch = /^(\d{4})(\d{2})(\d{2})/.exec(String(tabName || ''));
  if (tabMatch) {
    return tabMatch[1] + '-' + tabMatch[2] + '-' + tabMatch[3];
  }
  return s;
}

function inferFormatFromCards_(firstRoundCards) {
  return Number(firstRoundCards) === 1 ? LINEAR_FORMAT : DEFAULT_FORMAT;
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
// Internal Summary Helpers
// ---------------------------------------------------------------------------

function locateSummaryLayout_(summarySheet) {
  var lastRow = Math.max(summarySheet.getLastRow(), 23);
  var lastCol = Math.max(summarySheet.getLastColumn(), 14);
  var values = summarySheet.getRange(1, 1, lastRow, lastCol).getValues();

  // Game Log player columns on row 5 (G5..)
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
    var cellB = String(values[r][1] || '').trim();
    if (cellB === 'Player Career Leaderboard') {
      leaderboardTitleRow = r + 1; // 1-based
      break;
    }
  }

  // Last Game Log row: last row with non-empty Tab (col C) between row 6 and leaderboardTitleRow - 1
  var gameSearchEnd = leaderboardTitleRow > 0 ? leaderboardTitleRow - 1 : values.length;
  var lastGameRow = GAME_LOG_FIRST_DATA_ROW - 1;
  for (var gr = GAME_LOG_FIRST_DATA_ROW; gr <= gameSearchEnd; gr++) {
    var tabCell = String((values[gr - 1] || [])[2] || '').trim();
    if (tabCell) {
      lastGameRow = gr;
    }
  }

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
    lastGameRow: lastGameRow,
    leaderboardTitleRow: leaderboardTitleRow,
    lbHeaderRow: lbHeaderRow,
    lbFirstDataRow: lbFirstDataRow,
    lbLastDataRow: lbLastDataRow,
    leaderboardPlayers: leaderboardPlayers
  };
}

function buildGameLogPlayerFormula_(row, colLetter) {
  return (
    '=IFERROR(INDEX(INDIRECT("\'" & $C' + row + ' & "\'!C3:S3"), 1, ' +
    'MATCH(' + colLetter + '$5, INDIRECT("\'" & $C' + row + ' & "\'!C1:S1"), 0)), "")'
  );
}

function setMergeSpan_(sheet, row, startCol, endCol) {
  var width = endCol - startCol + 1;
  if (width < 1) {
    return;
  }
  try {
    var existing = sheet.getRange(row, startCol, 1, Math.max(width, sheet.getLastColumn() - startCol + 1));
    existing.breakApart();
  } catch (e) {
    // ignore if unmerged
  }
  sheet.getRange(row, startCol, 1, width).merge();
}

function rewriteLeaderboardFormulas_(summarySheet, layout) {
  if (layout.leaderboardTitleRow <= 0 || layout.leaderboardPlayers.length === 0) {
    return;
  }
  var lastGameRow = Math.max(layout.lastGameRow, GAME_LOG_FIRST_DATA_ROW);
  var lastPlayerLetter = colIndexToLetter(Math.max(layout.lastPlayerCol, GAME_LOG_FIRST_PLAYER_COL));
  var scoreGrid = '$G$6:$' + lastPlayerLetter + '$' + lastGameRow;
  var headerRowRef = '$G$5:$' + lastPlayerLetter + '$5';
  var winnerColRef = '$E$6:$E$' + lastGameRow;

  for (var i = 0; i < layout.leaderboardPlayers.length; i++) {
    var r = layout.leaderboardPlayers[i].row;
    var formulas = [[
      '=COUNT(INDEX(' + scoreGrid + ',0,MATCH($B' + r + ',' + headerRowRef + ',0)))',
      '=COUNTIF(' + winnerColRef + ',$B' + r + ')',
      '=IFERROR(D' + r + '/C' + r + ',0)',
      '=IFERROR(AVERAGE(INDEX(' + scoreGrid + ',0,MATCH($B' + r + ',' + headerRowRef + ',0))),0)',
      '=IFERROR(MAX(INDEX(' + scoreGrid + ',0,MATCH($B' + r + ',' + headerRowRef + ',0))),0)',
      '=IFERROR(MIN(INDEX(' + scoreGrid + ',0,MATCH($B' + r + ',' + headerRowRef + ',0))),0)',
      '=SUM(INDEX(' + scoreGrid + ',0,MATCH($B' + r + ',' + headerRowRef + ',0)))'
    ]];
    var targetRange = summarySheet.getRange(r, 3, 1, 7); // C..I
    targetRange.setFormulas(formulas);
    summarySheet.getRange(r, 3, 1, 2).setNumberFormat('#,##0');
    summarySheet.getRange(r, 5, 1, 1).setNumberFormat('0.0%');
    summarySheet.getRange(r, 6, 1, 1).setNumberFormat('0.0');
    summarySheet.getRange(r, 7, 1, 3).setNumberFormat('#,##0');
  }
}

function applyAlternatingFills_(summarySheet, firstRow, lastRow, startCol, endCol) {
  if (lastRow < firstRow || endCol < startCol) {
    return;
  }
  var numCols = endCol - startCol + 1;
  for (var r = firstRow; r <= lastRow; r++) {
    var bg = r % 2 === 0 ? COLOR_ROW_ALT : COLOR_ROW_PLAIN;
    summarySheet.getRange(r, startCol, 1, numCols).setBackground(bg);
  }
}

function registerGameInSummary_(ss, tabName, dateStr, format, players) {
  var summarySheet = ss.getSheetByName(SUMMARY_SHEET_NAME);
  if (!summarySheet) {
    return;
  }
  var dateParts = parseDateParts(dateStr);
  var layout = locateSummaryLayout_(summarySheet);

  // 1. Add any brand-new players to Game Log columns + Career Leaderboard
  var existingPlayerMap = {};
  layout.playerCols.forEach(function (pc) {
    existingPlayerMap[pc.name] = true;
  });
  var existingLbMap = {};
  layout.leaderboardPlayers.forEach(function (lp) {
    existingLbMap[lp.name] = true;
  });

  var newPlayers = [];
  players.forEach(function (name) {
    var clean = String(name || '').trim();
    if (clean && !existingPlayerMap[clean]) {
      newPlayers.push(clean);
      existingPlayerMap[clean] = true;
    }
  });

  if (newPlayers.length > 0) {
    var nextCol = layout.lastPlayerCol + 1;
    var oldLastCol = layout.lastPlayerCol;
    for (var np = 0; np < newPlayers.length; np++) {
      var pName = newPlayers[np];
      var colLetter = colIndexToLetter(nextCol);
      var headerCell = summarySheet.getRange(GAME_LOG_HEADER_ROW, nextCol);
      headerCell.setValue(pName);
      headerCell.setBackground(COLOR_HEADER_BG);
      headerCell.setFontColor(COLOR_HEADER_FG);
      headerCell.setFontWeight('bold');
      headerCell.setHorizontalAlignment('center');

      // Copy formula for existing game rows
      for (var gr = GAME_LOG_FIRST_DATA_ROW; gr <= layout.lastGameRow; gr++) {
        var cell = summarySheet.getRange(gr, nextCol);
        cell.setFormula(buildGameLogPlayerFormula_(gr, colLetter));
        cell.setNumberFormat('#,##0');
        cell.setBackground(gr % 2 === 0 ? COLOR_ROW_ALT : COLOR_ROW_PLAIN);
        cell.setFontColor('#000000');
        cell.setFontWeight('normal');
      }

      layout.playerCols.push({ name: pName, col: nextCol, letter: colLetter });
      layout.lastPlayerCol = nextCol;
      nextCol += 1;
    }

    // Update merged title/section banners (B2 and B4)
    if (layout.lastPlayerCol > oldLastCol) {
      setMergeSpan_(summarySheet, 2, 2, layout.lastPlayerCol);
      setMergeSpan_(summarySheet, 4, 2, layout.lastPlayerCol);
    }

    // Update Winning Score MAX formulas on existing game rows
    var newLastLetter = colIndexToLetter(layout.lastPlayerCol);
    for (var fr = GAME_LOG_FIRST_DATA_ROW; fr <= layout.lastGameRow; fr++) {
      summarySheet.getRange(fr, 6).setFormula('=MAX(G' + fr + ':' + newLastLetter + fr + ')');
    }

    // Append any missing player rows to Career Leaderboard
    if (layout.leaderboardTitleRow > 0) {
      newPlayers.forEach(function (pName) {
        if (!existingLbMap[pName]) {
          var lbRow = layout.lbLastDataRow + 1;
          var nameCell = summarySheet.getRange(lbRow, 2);
          nameCell.setValue(pName);
          nameCell.setFontWeight('normal');
          nameCell.setFontColor('#000000');
          summarySheet.getRange(lbRow, 2, 1, 8).setBackground(
            lbRow % 2 === 0 ? COLOR_ROW_ALT : COLOR_ROW_PLAIN
          );
          layout.leaderboardPlayers.push({ name: pName, row: lbRow });
          layout.lbLastDataRow = lbRow;
          existingLbMap[pName] = true;
        }
      });
    }
  }

  // 2. Insert new game row at Row 6 (newest first)
  var lastPlayerCol = layout.lastPlayerCol;
  var lastPlayerLetter = colIndexToLetter(lastPlayerCol);
  summarySheet.insertRowBefore(GAME_LOG_FIRST_DATA_ROW);

  // Re-locate after row insertion so leaderboard row indices reflect the shift
  layout = locateSummaryLayout_(summarySheet);
  var newRow = GAME_LOG_FIRST_DATA_ROW;

  // Reset row 6 formatting so it never inherits row 5's dark green header style
  var row6Range = summarySheet.getRange(newRow, 2, 1, lastPlayerCol - 1);
  row6Range.setBackground(COLOR_ROW_ALT);
  row6Range.setFontColor('#000000');
  row6Range.setFontWeight('normal');

  var dateCell = summarySheet.getRange(newRow, 2);
  dateCell.setFormula('=DATE(' + dateParts.year + ',' + dateParts.month + ',' + dateParts.day + ')');
  dateCell.setNumberFormat('YYYY-MM-DD');

  var tabCell = summarySheet.getRange(newRow, 3);
  tabCell.setNumberFormat('@');
  tabCell.setValue(String(tabName));

  summarySheet.getRange(newRow, 4).setValue(format || DEFAULT_FORMAT);
  summarySheet.getRange(newRow, 5).setFormula('=INDIRECT("\'" & $C' + newRow + ' & "\'!B3")');

  var winScoreCell = summarySheet.getRange(newRow, 6);
  winScoreCell.setFormula('=MAX(G' + newRow + ':' + lastPlayerLetter + newRow + ')');
  winScoreCell.setNumberFormat('#,##0');

  for (var pc = GAME_LOG_FIRST_PLAYER_COL; pc <= lastPlayerCol; pc++) {
    var colLet = colIndexToLetter(pc);
    var pScoreCell = summarySheet.getRange(newRow, pc);
    pScoreCell.setFormula(buildGameLogPlayerFormula_(newRow, colLet));
    pScoreCell.setNumberFormat('#,##0');
  }

  // Keep alternating row fills consistent across all Game Log rows
  applyAlternatingFills_(summarySheet, GAME_LOG_FIRST_DATA_ROW, layout.lastGameRow, 2, lastPlayerCol);

  // Keep alternating fills on Leaderboard rows
  if (layout.lbFirstDataRow > 0 && layout.lbLastDataRow >= layout.lbFirstDataRow) {
    applyAlternatingFills_(summarySheet, layout.lbFirstDataRow, layout.lbLastDataRow, 2, 9);
  }

  // 3. Rewrite all Career Leaderboard formulas to include Row 6 through lastGameRow
  rewriteLeaderboardFormulas_(summarySheet, layout);
}

function removeGameFromSummary_(ss, tabName) {
  var summarySheet = ss.getSheetByName(SUMMARY_SHEET_NAME);
  if (!summarySheet) {
    return;
  }
  var layout = locateSummaryLayout_(summarySheet);
  var targetRow = -1;
  var targetTab = String(tabName || '').trim();
  for (var gr = GAME_LOG_FIRST_DATA_ROW; gr <= layout.lastGameRow; gr++) {
    var rowTab = String((layout.values[gr - 1] || [])[2] || '').trim();
    if (rowTab === targetTab) {
      targetRow = gr;
      break;
    }
  }
  if (targetRow === -1) {
    return;
  }

  summarySheet.deleteRow(targetRow);
  layout = locateSummaryLayout_(summarySheet);

  var lastPlayerCol = layout.lastPlayerCol;
  var lastPlayerLetter = colIndexToLetter(lastPlayerCol);

  if (layout.lastGameRow >= GAME_LOG_FIRST_DATA_ROW && lastPlayerCol >= GAME_LOG_FIRST_PLAYER_COL) {
    for (var r = GAME_LOG_FIRST_DATA_ROW; r <= layout.lastGameRow; r++) {
      summarySheet.getRange(r, 5).setFormula('=INDIRECT("\'" & $C' + r + ' & "\'!B3")');
      summarySheet.getRange(r, 6).setFormula('=MAX(G' + r + ':' + lastPlayerLetter + r + ')');
      for (var pc = GAME_LOG_FIRST_PLAYER_COL; pc <= lastPlayerCol; pc++) {
        var colLet = colIndexToLetter(pc);
        summarySheet.getRange(r, pc).setFormula(buildGameLogPlayerFormula_(r, colLet));
      }
    }
    applyAlternatingFills_(summarySheet, GAME_LOG_FIRST_DATA_ROW, layout.lastGameRow, 2, lastPlayerCol);
  }

  if (layout.lbFirstDataRow > 0 && layout.lbLastDataRow >= layout.lbFirstDataRow) {
    applyAlternatingFills_(summarySheet, layout.lbFirstDataRow, layout.lbLastDataRow, 2, 9);
  }

  if (layout.lastGameRow >= GAME_LOG_FIRST_DATA_ROW) {
    rewriteLeaderboardFormulas_(summarySheet, layout);
  }
}

// ---------------------------------------------------------------------------
// Public API Functions (called via google.script.run)
// ---------------------------------------------------------------------------

function getGame(tabName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(String(tabName || ''));
  if (!sheet) {
    throw new Error('Game sheet not found: ' + tabName);
  }

  var maxRow = Math.max(sheet.getLastRow(), 30);
  var readRows = Math.min(maxRow, 100);
  var values = sheet.getRange(1, 1, readRows, 25).getValues(); // A..Y

  var headerRow = values[0] || [];
  var totalRow = values[2] || [];

  var players = [];
  var activeSlotIndices = [];
  for (var i = 0; i < PLAYER_SLOTS.length; i++) {
    var name = String(headerRow[PLAYER_SLOTS[i].score - 1] || '').trim();
    if (name) {
      players.push(name);
      activeSlotIndices.push(i);
    }
  }

  var firstCards = values[FIRST_ROUND_ROW - 1] ? values[FIRST_ROUND_ROW - 1][0] : 10;
  var format = inferFormatFromCards_(firstCards);

  // Check Summary for explicit format & date if available
  var dateStr = formatDateValue_('', tabName);
  var summarySheet = ss.getSheetByName(SUMMARY_SHEET_NAME);
  if (summarySheet) {
    var layout = locateSummaryLayout_(summarySheet);
    for (var gr = GAME_LOG_FIRST_DATA_ROW; gr <= layout.lastGameRow; gr++) {
      var rVals = layout.values[gr - 1] || [];
      if (String(rVals[2] || '').trim() === String(tabName)) {
        dateStr = formatDateValue_(rVals[1], tabName);
        if (String(rVals[3] || '').trim()) {
          format = String(rVals[3]).trim();
        }
        break;
      }
    }
  }

  var rounds = [];
  var totalScores = players.map(function () { return 0; });
  var totalBids = players.map(function () { return 0; });
  var totalWons = players.map(function () { return 0; });
  var completedRounds = 0;
  var bidsEnteredRounds = 0;
  var wonMismatchCount = 0;
  var nextRoundIndex = -1;

  for (var ri = 0; ri < TOTAL_ROUNDS; ri++) {
    var rowVals = values[FIRST_ROUND_ROW - 1 + ri] || [];
    var cards = Number(rowVals[0] || 0);
    var bids = [];
    var wons = [];
    var scores = [];
    var dealerIndex = -1;
    var allBidsPresent = players.length > 0;
    var allWonsPresent = players.length > 0;
    var bidSum = 0;
    var wonSum = 0;

    for (var p = 0; p < activeSlotIndices.length; p++) {
      var slot = PLAYER_SLOTS[activeSlotIndices[p]];
      var bVal = toNullableNumber_(rowVals[slot.bid - 1]);
      var wVal = toNullableNumber_(rowVals[slot.won - 1]);
      var dVal = Number(rowVals[slot.dealer - 1] || 0);
      var sVal = toNullableNumber_(rowVals[slot.score - 1]);
      if (sVal === null) {
        sVal = computeRoundScore(bVal, wVal, format);
      }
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
      if (dVal === 1 && dealerIndex === -1) {
        dealerIndex = p;
      }
      bids.push(bVal);
      wons.push(wVal);
      scores.push(sVal);
      totalScores[p] += sVal;
    }

    if (dealerIndex === -1 && players.length > 0) {
      dealerIndex = ri % players.length;
    }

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
    var isOneCardRound = cards === 1;
    var bidCheck = isOneCardRound ? 0 : (leftToCall === 0 ? 1 : 0);

    rounds.push({
      roundIndex: ri,
      cards: cards,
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

  // Prefer sheet's computed total row if populated (stays 100% faithful to sheet formulas)
  var sheetTotals = [];
  var useSheetTotals = true;
  for (var tp = 0; tp < activeSlotIndices.length; tp++) {
    var tSlot = PLAYER_SLOTS[activeSlotIndices[tp]];
    var tScore = toNullableNumber_(totalRow[tSlot.score - 1]);
    if (tScore === null) {
      useSheetTotals = false;
      break;
    }
    sheetTotals.push(tScore);
  }
  var finalTotals = useSheetTotals && sheetTotals.length === players.length ? sheetTotals : totalScores;

  var rawWinner = String(totalRow[1] || '').trim();
  var winner = (!rawWinner || rawWinner.indexOf('#') === 0 || rawWinner.indexOf('Err:') === 0)
    ? computeWinner(players, finalTotals)
    : rawWinner;

  var notes = [];
  for (var nr = LAST_ROUND_ROW + 1; nr < readRows; nr++) {
    var noteText = String((values[nr] || [])[0] || '').trim();
    if (noteText) {
      notes.push(noteText);
    }
  }

  var firstDealerIndex = rounds.length > 0 ? rounds[0].dealerIndex : 0;

  return {
    tabName: String(tabName),
    dateStr: dateStr,
    format: format,
    players: players,
    firstDealerIndex: firstDealerIndex,
    rounds: rounds,
    totals: {
      scores: finalTotals,
      bids: totalBids,
      wons: totalWons,
      wonMismatchCount: wonMismatchCount
    },
    winner: winner,
    notes: notes,
    completedRounds: completedRounds,
    bidsEnteredRounds: bidsEnteredRounds,
    totalRounds: TOTAL_ROUNDS,
    nextRoundIndex: nextRoundIndex === -1 ? TOTAL_ROUNDS - 1 : nextRoundIndex,
    inProgress: completedRounds < TOTAL_ROUNDS
  };
}

function getAppData() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var summarySheet = ss.getSheetByName(SUMMARY_SHEET_NAME);
  var knownPlayers = [];
  var knownPlayerSet = {};
  var games = [];
  var gamesByTab = {};
  var leaderboard = [];

  if (summarySheet) {
    var layout = locateSummaryLayout_(summarySheet);

    layout.playerCols.forEach(function (pc) {
      if (!knownPlayerSet[pc.name]) {
        knownPlayers.push(pc.name);
        knownPlayerSet[pc.name] = true;
      }
    });
    layout.leaderboardPlayers.forEach(function (lp) {
      if (!knownPlayerSet[lp.name]) {
        knownPlayers.push(lp.name);
        knownPlayerSet[lp.name] = true;
      }
    });

    for (var gr = GAME_LOG_FIRST_DATA_ROW; gr <= layout.lastGameRow; gr++) {
      var rVals = layout.values[gr - 1] || [];
      var tabName = String(rVals[2] || '').trim();
      if (!tabName) {
        continue;
      }
      var scoresByPlayer = {};
      layout.playerCols.forEach(function (pc) {
        var s = toNullableNumber_(rVals[pc.col - 1]);
        if (s !== null) {
          scoresByPlayer[pc.name] = s;
        }
      });
      var rawWinner = String(rVals[4] || '').trim();
      var gameEntry = {
        dateStr: formatDateValue_(rVals[1], tabName),
        tabName: tabName,
        format: String(rVals[3] || DEFAULT_FORMAT).trim(),
        winner: (!rawWinner || rawWinner.indexOf('#') === 0 || rawWinner.indexOf('Err:') === 0) ? '' : rawWinner,
        winningScore: toNullableNumber_(rVals[5]) || 0,
        scoresByPlayer: scoresByPlayer,
        completedRounds: TOTAL_ROUNDS,
        bidsEnteredRounds: TOTAL_ROUNDS,
        totalRounds: TOTAL_ROUNDS,
        inProgress: false
      };
      games.push(gameEntry);
      gamesByTab[tabName] = gameEntry;
    }

    layout.leaderboardPlayers.forEach(function (lp) {
      var lVals = layout.values[lp.row - 1] || [];
      leaderboard.push({
        player: lp.name,
        gamesPlayed: Number(lVals[2] || 0),
        wins: Number(lVals[3] || 0),
        winRate: Number(lVals[4] || 0),
        avgScore: Number(lVals[5] || 0),
        highScore: Number(lVals[6] || 0),
        lowScore: Number(lVals[7] || 0),
        totalScore: Number(lVals[8] || 0)
      });
    });
  }

  // Inspect actual game tabs for progress status, winner fallback, and any unlisted tabs
  var allSheets = ss.getSheets();
  var activeGames = [];

  for (var si = 0; si < allSheets.length; si++) {
    var sh = allSheets[si];
    var shName = sh.getName();
    if (shName === SUMMARY_SHEET_NAME || shName === TEMPLATE_SHEET_NAME) {
      continue;
    }
    var vals = sh.getRange(1, 1, LAST_ROUND_ROW, 22).getValues(); // A1:V22
    var hRow = vals[0] || [];
    var tRow = vals[2] || [];
    var pNames = [];
    var pSlots = [];
    for (var pi = 0; pi < PLAYER_SLOTS.length; pi++) {
      var pName = String(hRow[PLAYER_SLOTS[pi].score - 1] || '').trim();
      if (pName) {
        pNames.push(pName);
        pSlots.push(PLAYER_SLOTS[pi]);
        if (!knownPlayerSet[pName]) {
          knownPlayers.push(pName);
          knownPlayerSet[pName] = true;
        }
      }
    }
    if (pNames.length === 0) {
      continue;
    }

    var completed = 0;
    var bidsEntered = 0;
    var firstCards = vals[FIRST_ROUND_ROW - 1] ? vals[FIRST_ROUND_ROW - 1][0] : 10;
    var shFormat = inferFormatFromCards_(firstCards);
    var liveTotals = pNames.map(function () { return 0; });

    for (var ri = 0; ri < TOTAL_ROUNDS; ri++) {
      var row = vals[FIRST_ROUND_ROW - 1 + ri] || [];
      var allB = true;
      var allW = true;
      for (var k = 0; k < pSlots.length; k++) {
        var bVal = toNullableNumber_(row[pSlots[k].bid - 1]);
        var wVal = toNullableNumber_(row[pSlots[k].won - 1]);
        if (bVal === null) allB = false;
        if (wVal === null) allW = false;
        liveTotals[k] += computeRoundScore(bVal, wVal, shFormat);
      }
      if (allB) bidsEntered += 1;
      if (allB && allW) completed += 1;
    }

    // Prefer sheet formula totals if available
    var scoresMap = {};
    var calcTotals = [];
    for (var sp = 0; sp < pNames.length; sp++) {
      var sCell = toNullableNumber_(tRow[pSlots[sp].score - 1]);
      var finalS = sCell !== null ? sCell : liveTotals[sp];
      scoresMap[pNames[sp]] = finalS;
      calcTotals.push(finalS);
    }
    var computedWin = computeWinner(pNames, calcTotals);
    var maxScore = calcTotals.length ? Math.max.apply(null, calcTotals) : 0;

    var entry = gamesByTab[shName];
    if (!entry) {
      entry = {
        dateStr: formatDateValue_('', shName),
        tabName: shName,
        format: shFormat,
        winner: computedWin,
        winningScore: maxScore,
        scoresByPlayer: scoresMap,
        completedRounds: completed,
        bidsEnteredRounds: bidsEntered,
        totalRounds: TOTAL_ROUNDS,
        inProgress: completed < TOTAL_ROUNDS
      };
      games.unshift(entry);
      gamesByTab[shName] = entry;
    } else {
      entry.completedRounds = completed;
      entry.bidsEnteredRounds = bidsEntered;
      entry.totalRounds = TOTAL_ROUNDS;
      entry.inProgress = completed < TOTAL_ROUNDS;
      if (!entry.winner) {
        entry.winner = computedWin;
      }
      if (Object.keys(entry.scoresByPlayer).length === 0) {
        entry.scoresByPlayer = scoresMap;
        entry.winningScore = maxScore;
      }
    }

    if (entry.inProgress) {
      activeGames.push({
        tabName: entry.tabName,
        dateStr: entry.dateStr,
        format: entry.format,
        players: pNames,
        scoresByPlayer: scoresMap,
        leader: computedWin,
        winningScore: maxScore,
        completedRounds: completed,
        bidsEnteredRounds: bidsEntered,
        totalRounds: TOTAL_ROUNDS,
        nextRoundIndex: Math.min(completed, TOTAL_ROUNDS - 1)
      });
    }
  }

  return {
    spreadsheetName: ss.getName(),
    knownPlayers: knownPlayers,
    games: games,
    leaderboard: leaderboard,
    activeGames: activeGames
  };
}

function createGame(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    if (!payload) {
      throw new Error('Missing payload for createGame.');
    }
    var dateParts = parseDateParts(payload.dateStr);
    var rawPlayers = payload.players || [];
    var players = [];
    var seen = {};
    for (var i = 0; i < rawPlayers.length; i++) {
      var clean = String(rawPlayers[i] || '').trim();
      if (!clean) {
        continue;
      }
      if (seen[clean]) {
        throw new Error('Duplicate player name: ' + clean);
      }
      seen[clean] = true;
      players.push(clean);
    }
    if (players.length < 3 || players.length > 5) {
      throw new Error('Tens requires 3 to 5 players (got ' + players.length + ').');
    }

    var firstDealerIndex = Number(payload.firstDealerIndex || 0);
    if (!isFinite(firstDealerIndex) || firstDealerIndex < 0 || firstDealerIndex >= players.length) {
      firstDealerIndex = 0;
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var templateSheet = ss.getSheetByName(TEMPLATE_SHEET_NAME);
    if (!templateSheet) {
      throw new Error('Template sheet not found. Expected a tab named "' + TEMPLATE_SHEET_NAME + '".');
    }

    var existingNames = ss.getSheets().map(function (s) { return s.getName(); });
    var tabName = buildUniqueTabName(dateParts.iso, existingNames);

    var newSheet = templateSheet.copyTo(ss);
    newSheet.setName(tabName);
    ss.setActiveSheet(newSheet);
    ss.moveActiveSheet(templateSheet.getIndex() + 1);

    // Populate player names in C1, G1, K1, O1, S1 and clear unused slots
    for (var p = 0; p < PLAYER_SLOTS.length; p++) {
      var slot = PLAYER_SLOTS[p];
      var nameCell = newSheet.getRange(1, slot.score);
      nameCell.setValue(p < players.length ? players[p] : '');
    }

    // Set initial dealer row 4 (F4, J4, N4, R4, V4)
    for (var d = 0; d < PLAYER_SLOTS.length; d++) {
      newSheet.getRange(FIRST_ROUND_ROW, PLAYER_SLOTS[d].dealer).setValue(
        d === firstDealerIndex ? 1 : 0
      );
    }

    // If fewer than 5 players, adapt B3 Winner formula and dealer rotation wrap
    if (players.length < PLAYER_SLOTS.length) {
      newSheet.getRange(3, 2).setFormula(buildWinnerFormula(players.length));
      var lastActiveDealerCol = colIndexToLetter(PLAYER_SLOTS[players.length - 1].dealer);
      for (var r = FIRST_ROUND_ROW + 1; r <= LAST_ROUND_ROW; r++) {
        // First player receives dealer token from the last active player
        newSheet.getRange(r, PLAYER_SLOTS[0].dealer).setFormula(
          '=IF(' + lastActiveDealerCol + (r - 1) + '=1,1,0)'
        );
        // Zero out unused dealer columns so rotation never lands on an empty seat
        for (var unused = players.length; unused < PLAYER_SLOTS.length; unused++) {
          newSheet.getRange(r, PLAYER_SLOTS[unused].dealer).setValue(0);
        }
      }
    }

    registerGameInSummary_(ss, tabName, dateParts.iso, DEFAULT_FORMAT, players);
    SpreadsheetApp.flush();

    return {
      tabName: tabName,
      game: getGame(tabName)
    };
  } finally {
    lock.releaseLock();
  }
}

function saveRound(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    if (!payload || !payload.tabName) {
      throw new Error('Missing tabName for saveRound.');
    }
    var roundIndex = Number(payload.roundIndex);
    if (!isFinite(roundIndex) || roundIndex < 0 || roundIndex >= TOTAL_ROUNDS) {
      throw new Error('Invalid roundIndex: ' + payload.roundIndex);
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(String(payload.tabName));
    if (!sheet) {
      throw new Error('Game sheet not found: ' + payload.tabName);
    }

    var row = FIRST_ROUND_ROW + roundIndex;
    var headerRow = sheet.getRange(1, 1, 1, 22).getValues()[0];
    var activeSlots = [];
    for (var i = 0; i < PLAYER_SLOTS.length; i++) {
      var h = String(headerRow[PLAYER_SLOTS[i].score - 1] || '').trim();
      if (h) {
        activeSlots.push(PLAYER_SLOTS[i]);
      }
    }

    var bids = payload.bids || [];
    var wons = payload.wons || [];

    // Write ONLY Bid and Won cells; never touch Score, Dealer, or Check formulas
    for (var p = 0; p < activeSlots.length; p++) {
      var slot = activeSlots[p];
      var bVal = bids[p];
      var wVal = wons[p];
      var bidToWrite = (bVal === null || bVal === undefined || bVal === '') ? '' : Number(bVal);
      var wonToWrite = (wVal === null || wVal === undefined || wVal === '') ? '' : Number(wVal);
      sheet.getRange(row, slot.bid, 1, 2).setValues([[bidToWrite, wonToWrite]]);
    }

    SpreadsheetApp.flush();
    return {
      ok: true,
      game: getGame(payload.tabName)
    };
  } finally {
    lock.releaseLock();
  }
}

function updateFirstDealer(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    if (!payload || !payload.tabName) {
      throw new Error('Missing tabName for updateFirstDealer.');
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(String(payload.tabName));
    if (!sheet) {
      throw new Error('Game sheet not found: ' + payload.tabName);
    }
    var headerRow = sheet.getRange(1, 1, 1, 22).getValues()[0];
    var activeCount = 0;
    for (var i = 0; i < PLAYER_SLOTS.length; i++) {
      if (String(headerRow[PLAYER_SLOTS[i].score - 1] || '').trim()) {
        activeCount += 1;
      }
    }
    var idx = Number(payload.firstDealerIndex || 0);
    if (!isFinite(idx) || idx < 0 || idx >= activeCount) {
      throw new Error('Invalid firstDealerIndex: ' + payload.firstDealerIndex);
    }
    for (var d = 0; d < PLAYER_SLOTS.length; d++) {
      sheet.getRange(FIRST_ROUND_ROW, PLAYER_SLOTS[d].dealer).setValue(d === idx ? 1 : 0);
    }
    SpreadsheetApp.flush();
    return {
      ok: true,
      game: getGame(payload.tabName)
    };
  } finally {
    lock.releaseLock();
  }
}

function addGameNote(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    if (!payload || !payload.tabName) {
      throw new Error('Missing tabName for addGameNote.');
    }
    var note = String(payload.note || '').trim();
    if (!note) {
      throw new Error('Note cannot be empty.');
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(String(payload.tabName));
    if (!sheet) {
      throw new Error('Game sheet not found: ' + payload.tabName);
    }

    var notesStartRow = LAST_ROUND_ROW + 2; // Row 24
    var existingHeader = String(sheet.getRange(notesStartRow, 1).getValue() || '').trim();
    var targetRow;
    if (!existingHeader) {
      sheet.getRange(notesStartRow, 1).setValue('Notes:').setFontWeight('bold');
      targetRow = notesStartRow + 1;
    } else {
      var checkLast = Math.max(sheet.getLastRow(), notesStartRow);
      targetRow = checkLast + 1;
      for (var r = notesStartRow + 1; r <= checkLast; r++) {
        if (!String(sheet.getRange(r, 1).getValue() || '').trim()) {
          targetRow = r;
          break;
        }
      }
    }
    sheet.getRange(targetRow, 1).setValue('- ' + note);
    SpreadsheetApp.flush();
    return {
      ok: true,
      game: getGame(payload.tabName)
    };
  } finally {
    lock.releaseLock();
  }
}

function deleteGame(payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    var tabName = typeof payload === 'string'
      ? String(payload).trim()
      : String((payload && payload.tabName) || '').trim();
    if (!tabName) {
      throw new Error('Missing tabName for deleteGame.');
    }
    if (tabName === SUMMARY_SHEET_NAME || tabName === TEMPLATE_SHEET_NAME) {
      throw new Error('Cannot delete system sheet: ' + tabName);
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(tabName);
    if (!sheet) {
      throw new Error('Game sheet not found: ' + tabName);
    }

    var game = getGame(tabName);
    if (!game.inProgress) {
      throw new Error('Completed games cannot be deleted.');
    }

    removeGameFromSummary_(ss, tabName);
    ss.deleteSheet(sheet);
    SpreadsheetApp.flush();

    return {
      ok: true,
      deletedTab: tabName,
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
    TEMPLATE_SHEET_NAME: TEMPLATE_SHEET_NAME,
    DEFAULT_FORMAT: DEFAULT_FORMAT,
    LINEAR_FORMAT: LINEAR_FORMAT,
    TOTAL_ROUNDS: TOTAL_ROUNDS,
    FIRST_ROUND_ROW: FIRST_ROUND_ROW,
    LAST_ROUND_ROW: LAST_ROUND_ROW,
    PLAYER_SLOTS: PLAYER_SLOTS,
    colIndexToLetter: colIndexToLetter,
    parseDateParts: parseDateParts,
    buildUniqueTabName: buildUniqueTabName,
    computeRoundScore: computeRoundScore,
    computeWinner: computeWinner,
    buildWinnerFormula: buildWinnerFormula,
    getAppData: getAppData,
    getGame: getGame,
    createGame: createGame,
    saveRound: saveRound,
    updateFirstDealer: updateFirstDealer,
    addGameNote: addGameNote,
    deleteGame: deleteGame
  };
}
