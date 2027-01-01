// Pure JS KataGo -> Conceptual Fact Sheet bridge
// Turns KataGo analysis JSON + GoRules simulation into deterministic, hallucination-proof Go concepts.
import { COLS_HUMAN, GoRules, parseSgfMainline, ptToXY } from './tsumego-engine.js';

export function gtpToXY(gtp, size = 19) {
  if (!gtp || typeof gtp !== 'string') return null;
  const s = gtp.trim().toUpperCase();
  if (!s || s === 'PASS' || s === 'RESIGN') return null;
  const x = COLS_HUMAN.indexOf(s[0]);
  const row = Number(s.slice(1));
  if (x < 0 || !Number.isInteger(row) || row < 1 || row > size) return null;
  return [x, size - row];
}

export function xyToGtp(x, y, size = 19) {
  if (x < 0 || y < 0 || x >= size || y >= size) return 'pass';
  return `${COLS_HUMAN[x] || '?'}${size - y}`;
}

export function chebyshev(a, b) {
  if (!a || !b) return Infinity;
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
}

export function regionName(x, y, size = 19) {
  const lo = Math.floor(size * 0.32); // 6 on 19x19
  const hi = size - 1 - lo;           // 12 on 19x19
  const horiz = x <= lo ? 'Left' : x >= hi ? 'Right' : 'Center';
  const vert = y <= lo ? 'Top' : y >= hi ? 'Bottom' : 'Center';
  if (horiz === 'Center' && vert === 'Center') return 'Center';
  if (horiz === 'Center') return `${vert} side`;
  if (vert === 'Center') return `${horiz} side`;
  return `${vert}-${horiz} corner`;
}

export function gamePhase(moveNum) {
  if (moveNum <= 50) return 'Opening';
  if (moveNum <= 150) return 'Middlegame';
  return 'Endgame';
}

export function parseSgfGame(sgfText) {
  const szMatch = String(sgfText || '').match(/SZ\[(\d+)\]/);
  const size = szMatch && Number.isInteger(Number(szMatch[1])) ? Number(szMatch[1]) : 19;
  const parsed = parseSgfMainline(sgfText, size);
  const komiMatch = String(sgfText || '').match(/KM\[([^\]]+)\]/);
  const komi = komiMatch && Number.isFinite(Number(komiMatch[1])) ? Number(komiMatch[1]) : 6.5;
  const blackMatch = String(sgfText || '').match(/PB\[([^\]]*)\]/);
  const whiteMatch = String(sgfText || '').match(/PW\[([^\]]*)\]/);
  const brMatch = String(sgfText || '').match(/BR\[([^\]]*)\]/);
  const wrMatch = String(sgfText || '').match(/WR\[([^\]]*)\]/);
  const reMatch = String(sgfText || '').match(/RE\[([^\]]*)\]/);
  const dtMatch = String(sgfText || '').match(/DT\[([^\]]*)\]/);
  const ruMatch = String(sgfText || '').match(/RU\[([^\]]*)\]/);

  const moves = [];
  for (const [col, x, y] of parsed.moves) {
    const color = col === 'W' ? 2 : 1;
    const xy = x >= 0 && y >= 0 ? [x, y] : null;
    moves.push({
      color,
      colorStr: col === 'W' ? 'W' : 'B',
      xy,
      gtp: xy ? xyToGtp(xy[0], xy[1], size) : 'pass',
    });
  }

  return {
    size,
    komi,
    rules: ruMatch ? ruMatch[1].toLowerCase() : 'japanese',
    black: blackMatch ? blackMatch[1] : 'Black',
    white: whiteMatch ? whiteMatch[1] : 'White',
    blackRank: brMatch ? brMatch[1] : '',
    whiteRank: wrMatch ? wrMatch[1] : '',
    result: reMatch ? reMatch[1] : '',
    date: dtMatch ? dtMatch[1] : '',
    initialStones: [
      ...(parsed.ab || []).map(([x, y]) => ['B', xyToGtp(x, y, size)]),
      ...(parsed.aw || []).map(([x, y]) => ['W', xyToGtp(x, y, size)]),
    ],
    moves,
  };
}

export function buildBoardAtMove(game, moveIndex) {
  const board = new GoRules(game.size || 19);
  for (const [col, gtp] of game.initialStones || []) {
    const xy = gtpToXY(gtp, game.size || 19);
    if (xy) board.set(xy[0], xy[1], col === 'W' ? 2 : 1);
  }
  const limit = Math.min(moveIndex, game.moves.length);
  for (let i = 0; i < limit; i++) {
    const m = game.moves[i];
    if (m.xy) board.play(m.xy[0], m.xy[1], m.color);
  }
  return board;
}

/**
 * Replays a GTP principal variation on a GoRules clone and computes exact captures,
 * liberties, ataris, and sente/gote tenuki behavior without any LLM guessing.
 */
export function simulatePv(boardBefore, pvGtp, firstColor, { maxPlies = 8, anchorXY = null } = {}) {
  const size = boardBefore.size;
  const board = boardBefore.clone();
  const steps = [];
  const totalCaptures = { B: [], W: [] };
  let color = firstColor;
  let prevXY = anchorXY;
  let endedInTenuki = false;
  let tenukiBy = null;

  const limit = Math.min(Array.isArray(pvGtp) ? pvGtp.length : 0, maxPlies);
  for (let i = 0; i < limit; i++) {
    const gtp = String(pvGtp[i] || 'pass');
    const xy = gtpToXY(gtp, size);
    const colorStr = color === 2 ? 'W' : 'B';

    if (!xy) {
      steps.push({ ply: i + 1, color: colorStr, gtp: 'pass', xy: null, captured: [], groupLiberties: null, putInAtari: [], isTenuki: false });
      color = 3 - color;
      continue;
    }

    const oppColor = 3 - color;
    const res = board.play(xy[0], xy[1], color);
    if (!res.ok) break;

    const captured = (res.captured || []).map(([ox, oy]) => {
      const cg = xyToGtp(ox, oy, size);
      totalCaptures[oppColor === 2 ? 'W' : 'B'].push(cg);
      return cg;
    });

    const { liberties } = board.groupInfo(xy[0], xy[1]);
    const putInAtari = [];
    const seenOpp = new Set();
    for (const [nx, ny] of board.neighbors(xy[0], xy[1])) {
      if (board.get(nx, ny) !== oppColor) continue;
      const key = `${nx},${ny}`;
      if (seenOpp.has(key)) continue;
      const og = board.groupInfo(nx, ny);
      for (const [gx, gy] of og.stones) seenOpp.add(`${gx},${gy}`);
      if (og.liberties === 1) {
        putInAtari.push({
          stones: og.stones.length,
          sample: xyToGtp(og.stones[0][0], og.stones[0][1], size),
        });
      }
    }

    const dist = prevXY ? chebyshev(xy, prevXY) : 0;
    const isTenuki = Boolean(prevXY && dist >= 7);
    if (i >= 1 && isTenuki && !endedInTenuki) {
      endedInTenuki = true;
      tenukiBy = colorStr;
    }

    steps.push({
      ply: i + 1,
      color: colorStr,
      gtp: xyToGtp(xy[0], xy[1], size),
      xy,
      captured,
      groupLiberties: liberties,
      selfAtari: liberties === 1,
      putInAtari,
      distFromPrev: dist,
      isTenuki,
    });

    prevXY = xy;
    color = 3 - color;
  }

  return { boardAfter: board, steps, totalCaptures, endedInTenuki, tenukiBy };
}

/**
 * Computes clustered ownership swings between KataGo's best move and the actually played move.
 * Both ownership arrays must be in BLACK's perspective (+1 = Black owns, -1 = White owns).
 * Positive pointSwing means the mover LOST points here by playing the actual move instead of best.
 */
export function analyzeOwnershipDelta(boardBefore, ownBest, ownPlayed, moverColor, { threshold = 0.25, minClusterPts = 1.4 } = {}) {
  const size = boardBefore.size;
  if (!Array.isArray(ownBest) || !Array.isArray(ownPlayed) || ownBest.length !== size * size || ownPlayed.length !== size * size) {
    return [];
  }

  const sign = moverColor === 2 ? -1 : 1; // Flip so +delta always favors mover
  const delta = new Float64Array(size * size);
  for (let i = 0; i < size * size; i++) {
    delta[i] = (ownBest[i] - ownPlayed[i]) * sign;
  }

  const visited = new Uint8Array(size * size);
  const clusters = [];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      if (visited[idx] || Math.abs(delta[idx]) < threshold) continue;
      const isLoss = delta[idx] > 0;
      const queue = [[x, y]];
      visited[idx] = 1;
      const cells = [];

      while (queue.length) {
        const [cx, cy] = queue.pop();
        const cIdx = cy * size + cx;
        cells.push({ x: cx, y: cy, d: delta[cIdx], bestOwn: ownBest[cIdx], playedOwn: ownPlayed[cIdx] });
        for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
          if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
          const nIdx = ny * size + nx;
          if (visited[nIdx]) continue;
          if ((isLoss && delta[nIdx] >= threshold) || (!isLoss && delta[nIdx] <= -threshold)) {
            visited[nIdx] = 1;
            queue.push([nx, ny]);
          }
        }
      }

      const rawSum = cells.reduce((acc, c) => acc + c.d, 0);
      // Note: ownership goes from -1 to +1, so a full flip of 1 intersection from neutral (0) to owned (1) is 1 pt,
      // and flipping from opponent (+1) to yours (-1) is 2 pts (territory + capture/loss). Dividing by 1 directly
      // reflects the expected ownership swing in points (with dead stones worth ~2 pts per stone).
      const absPts = Math.abs(rawSum);
      if (absPts < minClusterPts) continue;

      let sx = 0, sy = 0, x1 = size - 1, y1 = size - 1, x2 = 0, y2 = 0;
      const blackStones = [];
      const whiteStones = [];
      let blackFlippedDead = 0;
      let whiteFlippedDead = 0;

      for (const c of cells) {
        const w = Math.abs(c.d);
        sx += c.x * w;
        sy += c.y * w;
        if (c.x < x1) x1 = c.x;
        if (c.y < y1) y1 = c.y;
        if (c.x > x2) x2 = c.x;
        if (c.y > y2) y2 = c.y;

        const stone = boardBefore.get(c.x, c.y);
        if (stone === 1) {
          blackStones.push(xyToGtp(c.x, c.y, size));
          // Black stone alive under best (>= +0.30) but dead under played (<= -0.25)
          if (c.bestOwn >= 0.30 && c.playedOwn <= -0.25) blackFlippedDead++;
          // Or alive under played but dead under best
          if (c.playedOwn >= 0.30 && c.bestOwn <= -0.25) blackFlippedDead--;
        } else if (stone === 2) {
          whiteStones.push(xyToGtp(c.x, c.y, size));
          // White stone dead under best (>= +0.25 Black own) but alive under played (<= -0.30)
          if (c.bestOwn >= 0.25 && c.playedOwn <= -0.30) whiteFlippedDead++;
          if (c.playedOwn >= 0.25 && c.bestOwn <= -0.30) whiteFlippedDead--;
        }
      }

      const totalW = cells.reduce((acc, c) => acc + Math.abs(c.d), 0) || 1;
      const cx = Math.round(sx / totalW);
      const cy = Math.round(sy / totalW);

      let statusFlip = null;
      if (moverColor === 1 && blackFlippedDead >= 1) statusFlip = 'MOVER_GROUP_DIED';
      else if (moverColor === 2 && whiteFlippedDead <= -1) statusFlip = 'MOVER_GROUP_DIED';
      else if (moverColor === 1 && whiteFlippedDead >= 1) statusFlip = 'MISSED_KILL_OPPONENT';
      else if (moverColor === 2 && blackFlippedDead <= -1) statusFlip = 'MISSED_KILL_OPPONENT';

      clusters.push({
        region: regionName(cx, cy, size),
        kind: isLoss ? 'loss' : 'tradeoff',
        pointSwing: Number(rawSum.toFixed(1)),
        cellCount: cells.length,
        affectedBlackStones: blackStones.slice(0, 8),
        affectedWhiteStones: whiteStones.slice(0, 8),
        statusFlip,
        bbox: [x1, y1, x2, y2],
        cells: cells.map(c => [c.x, c.y, Number(c.d.toFixed(2))]),
      });
    }
  }

  clusters.sort((a, b) => Math.abs(b.pointSwing) - Math.abs(a.pointSwing));
  return clusters.slice(0, 4);
}

/**
 * Selects the top non-overlapping mistakes from a full-game fast sweep.
 * sweep[turn] = { turnNumber, scoreLead (BLACK perspective), winrate (BLACK perspective), topMove, topPv }
 */
export function selectKeyMoments(sweepByTurn, game, { targetColor = null, maxMoments = 5, minLoss = 2.5, minMoveGap = 6, maxMove = 240 } = {}) {
  const candidates = [];
  const totalMoves = Math.min(game.moves.length, maxMove);

  for (let m = 1; m <= totalMoves; m++) {
    const mv = game.moves[m - 1];
    if (targetColor && mv.color !== targetColor) continue;
    const before = sweepByTurn.get(m - 1);
    const after = sweepByTurn.get(m);
    if (!before || !after) continue;

    const sign = mv.color === 2 ? -1 : 1;
    const scoreBefore = before.scoreLead * sign;
    const scoreAfter = after.scoreLead * sign;
    const scoreLoss = Number((scoreBefore - scoreAfter).toFixed(2));
    const winrateBefore = mv.color === 2 ? (1 - before.winrate) : before.winrate;
    const winrateAfter = mv.color === 2 ? (1 - after.winrate) : after.winrate;
    const winrateLoss = Number(((winrateBefore - winrateAfter) * 100).toFixed(1));

    if (scoreLoss >= minLoss) {
      candidates.push({
        moveNum: m,
        color: mv.color,
        colorStr: mv.colorStr,
        phase: gamePhase(m),
        playedMove: mv.gtp,
        bestMove: before.topMove || '',
        scoreLoss,
        winrateLoss,
        scoreBefore: Number(scoreBefore.toFixed(1)),
        scoreAfter: Number(scoreAfter.toFixed(1)),
        winrateBefore: Number((winrateBefore * 100).toFixed(1)),
        winrateAfter: Number((winrateAfter * 100).toFixed(1)),
      });
    }
  }

  candidates.sort((a, b) => b.scoreLoss - a.scoreLoss);
  const selected = [];
  for (const c of candidates) {
    if (selected.length >= maxMoments) break;
    if (selected.some(s => Math.abs(s.moveNum - c.moveNum) < minMoveGap)) continue;
    selected.push(c);
  }
  selected.sort((a, b) => a.moveNum - b.moveNum);
  return { selected, allMistakes: candidates };
}

/**
 * Summarizes points lost per game phase for the target player.
 */
export function summarizeGamePhases(sweepByTurn, game, targetColor) {
  const phases = {
    Opening: { moves: 0, totalLoss: 0, bigMistakes: 0 },
    Middlegame: { moves: 0, totalLoss: 0, bigMistakes: 0 },
    Endgame: { moves: 0, totalLoss: 0, bigMistakes: 0 },
  };
  for (let m = 1; m <= game.moves.length; m++) {
    const mv = game.moves[m - 1];
    if (targetColor && mv.color !== targetColor) continue;
    const before = sweepByTurn.get(m - 1);
    const after = sweepByTurn.get(m);
    if (!before || !after) continue;
    const sign = mv.color === 2 ? -1 : 1;
    const loss = Math.max(0, (before.scoreLead - after.scoreLead) * sign);
    const p = phases[gamePhase(m)];
    p.moves++;
    p.totalLoss += loss;
    if (loss >= 3.0) p.bigMistakes++;
  }
  for (const k of Object.keys(phases)) {
    phases[k].totalLoss = Number(phases[k].totalLoss.toFixed(1));
    phases[k].avgLoss = phases[k].moves ? Number((phases[k].totalLoss / phases[k].moves).toFixed(2)) : 0;
  }
  return phases;
}

/**
 * Builds the complete, deterministic Conceptual Fact Sheet for one key moment.
 */
export function buildMomentFactSheet({
  game,
  moveNum,
  beforeAnalysis,  // KataGo analysis at turn = moveNum - 1 (with ownership)
  playedAnalysis,  // KataGo analysis at turn = moveNum (after played move, with ownership)
  bestAnalysis,    // KataGo analysis after best move (with ownership)
  josekiContext = null,
  tsumegoContext = null,
}) {
  const size = game.size || 19;
  const mv = game.moves[moveNum - 1];
  const prevMv = moveNum >= 2 ? game.moves[moveNum - 2] : null;
  const moverColor = mv.color;
  const sign = moverColor === 2 ? -1 : 1;

  const boardBefore = buildBoardAtMove(game, moveNum - 1);
  const boardAfterPlayed = buildBoardAtMove(game, moveNum);

  const topInfo = beforeAnalysis?.moveInfos?.[0] || {};
  const altInfos = (beforeAnalysis?.moveInfos || []).slice(1, 3).map(mi => ({
    move: mi.move,
    scoreDiffFromBest: Number(((mi.scoreLead - topInfo.scoreLead) * sign).toFixed(1)),
    pv: (mi.pv || []).slice(0, 5),
  }));

  const bestMove = topInfo.move || '';
  const bestXY = gtpToXY(bestMove, size);
  const playedXY = mv.xy;
  const prevXY = prevMv?.xy || null;

  const distPlayedToBest = chebyshev(playedXY, bestXY);
  const distPlayedToPrev = chebyshev(playedXY, prevXY);
  const distBestToPrev = chebyshev(bestXY, prevXY);

  // Score and winrate deltas (mover's perspective)
  const scoreBefore = Number(((beforeAnalysis?.rootInfo?.scoreLead ?? 0) * sign).toFixed(1));
  const scoreAfterPlayed = Number(((playedAnalysis?.rootInfo?.scoreLead ?? 0) * sign).toFixed(1));
  const scoreAfterBest = Number(((bestAnalysis?.rootInfo?.scoreLead ?? topInfo.scoreLead ?? 0) * sign).toFixed(1));
  const scoreLoss = Number(Math.max(0, scoreAfterBest - scoreAfterPlayed).toFixed(1));

  const wrBefore = moverColor === 2 ? (1 - (beforeAnalysis?.rootInfo?.winrate ?? 0.5)) : (beforeAnalysis?.rootInfo?.winrate ?? 0.5);
  const wrAfterPlayed = moverColor === 2 ? (1 - (playedAnalysis?.rootInfo?.winrate ?? 0.5)) : (playedAnalysis?.rootInfo?.winrate ?? 0.5);

  // Simulate both PVs deterministically
  const bestPvGtp = (topInfo.pv && topInfo.pv.length) ? topInfo.pv.slice(0, 8) : (bestMove ? [bestMove] : []);
  const refutationFirst = playedAnalysis?.moveInfos?.[0];
  const refutationPvGtp = (refutationFirst?.pv || []).slice(0, 7);

  const bestSim = simulatePv(boardBefore, bestPvGtp, moverColor, { maxPlies: 8, anchorXY: prevXY });
  const playedSim = simulatePv(boardAfterPlayed, refutationPvGtp, 3 - moverColor, { maxPlies: 7, anchorXY: playedXY });

  // Ownership delta clusters (Best vs Played)
  const ownershipClusters = analyzeOwnershipDelta(
    boardBefore,
    bestAnalysis?.ownership || beforeAnalysis?.ownership,
    playedAnalysis?.ownership,
    moverColor,
  );

  // Deterministic conceptual tags
  const tags = [];
  if (ownershipClusters.some(c => c.statusFlip === 'MOVER_GROUP_DIED')) tags.push('LIFE_AND_DEATH');
  if (ownershipClusters.some(c => c.statusFlip === 'MISSED_KILL_OPPONENT')) tags.push('MISSED_KILL');
  const moverKey = moverColor === 2 ? 'W' : 'B';
  const oppKey = moverColor === 2 ? 'B' : 'W';
  if (playedSim.totalCaptures[moverKey].length >= 2) tags.push('TACTICAL_CAPTURE_LOSS');
  if (bestSim.totalCaptures[oppKey].length >= 2) tags.push('MISSED_TACTICAL_CAPTURE');
  if (prevXY && distPlayedToPrev <= 4 && distBestToPrev >= 7) tags.push('OVER_RESPONDED_TENUKI_AVAILABLE');
  else if (prevXY && distPlayedToPrev >= 7 && distBestToPrev <= 4) tags.push('PREMATURE_TENUKI');
  else if (distPlayedToBest >= 7) tags.push('DIRECTION_OF_PLAY');
  if (playedSim.endedInTenuki && playedSim.tenukiBy === oppKey && !bestSim.endedInTenuki) tags.push('GOTE_MISTAKE');
  if (josekiContext) tags.push('JOSEKI_DEVIATION');
  if (tsumegoContext) tags.push('TSUMEGO_PATTERN');
  if (!tags.length) tags.push(distPlayedToBest <= 4 ? 'LOCAL_SHAPE_EFFICIENCY' : 'WHOLE_BOARD_TIMING');

  const playedRegion = playedXY ? regionName(playedXY[0], playedXY[1], size) : 'Pass';
  const bestRegion = bestXY ? regionName(bestXY[0], bestXY[1], size) : 'Pass';

  return {
    moveNum,
    phase: gamePhase(moveNum),
    mover: moverColor === 2 ? 'White' : 'Black',
    moverColor,
    prevMove: prevMv ? { gtp: prevMv.gtp, color: prevMv.colorStr, region: prevXY ? regionName(prevXY[0], prevXY[1], size) : 'Pass' } : null,
    played: {
      gtp: mv.gtp,
      xy: playedXY,
      region: playedRegion,
      distFromPrev: Number.isFinite(distPlayedToPrev) ? distPlayedToPrev : null,
      scoreAfter: scoreAfterPlayed,
      winrateAfterPct: Number((wrAfterPlayed * 100).toFixed(1)),
      refutationPv: refutationPvGtp,
      refutationCaptures: playedSim.totalCaptures,
      refutationSteps: playedSim.steps.map(s => ({
        ply: s.ply, color: s.color, gtp: s.gtp, captured: s.captured, libs: s.groupLiberties, putInAtari: s.putInAtari, isTenuki: s.isTenuki,
      })),
      opponentTookSente: Boolean(playedSim.endedInTenuki && playedSim.tenukiBy === oppKey),
    },
    best: {
      gtp: bestMove,
      xy: bestXY,
      region: bestRegion,
      distFromPrev: Number.isFinite(distBestToPrev) ? distBestToPrev : null,
      distFromPlayed: Number.isFinite(distPlayedToBest) ? distPlayedToBest : null,
      scoreAfter: scoreAfterBest,
      winrateBeforePct: Number((wrBefore * 100).toFixed(1)),
      pv: bestPvGtp,
      captures: bestSim.totalCaptures,
      steps: bestSim.steps.map(s => ({
        ply: s.ply, color: s.color, gtp: s.gtp, captured: s.captured, libs: s.groupLiberties, putInAtari: s.putInAtari, isTenuki: s.isTenuki,
      })),
      alternatives: altInfos,
    },
    scoreLoss,
    winrateLossPct: Number(Math.max(0, (wrBefore - wrAfterPlayed) * 100).toFixed(1)),
    conceptTags: tags,
    ownershipClusters,
    josekiContext,
    tsumegoContext,
  };
}
