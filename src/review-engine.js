// Interactive Variation Player & Branching Engine for Conceptual Game Reviews
// Reproduces the exact board state before any teachable moment, steps through engine/game variations,
// and lets the user freely play & branch their own "what-if" variations without leaving the page.
import { GoRules } from './tsumego-engine.js';
import { buildBoardAtMove, gtpToXY, xyToGtp, chebyshev } from './katago-bridge.js';

export function buildMomentBranches(game, moment) {
  const size = game.size || 19;
  const moveNum = moment.moveNum;
  const branches = [];

  const bestPv = (moment.best?.pv || []).filter(Boolean);
  if (bestPv.length) {
    branches.push({
      id: 'best',
      label: `Wiser: ${moment.best.gtp}`,
      shortLabel: 'Wiser Choice',
      kind: 'best',
      scoreNote: `Best (+${moment.scoreLoss} pts vs played)`,
      moves: bestPv,
    });
  }

  const refMoves = [moment.played?.gtp, ...(moment.played?.refutationPv || [])].filter(Boolean);
  if (refMoves.length) {
    branches.push({
      id: 'refutation',
      label: `Played: ${moment.played.gtp} + Refutation`,
      shortLabel: 'Played + Refutation',
      kind: 'refutation',
      scoreNote: `−${moment.scoreLoss} pts`,
      moves: refMoves,
    });
  }

  (moment.best?.alternatives || []).forEach((alt, idx) => {
    const pv = (alt.pv && alt.pv.length) ? alt.pv : (alt.move ? [alt.move] : []);
    if (!pv.length) return;
    branches.push({
      id: `alt_${idx + 1}`,
      label: `Alt: ${alt.move}`,
      shortLabel: `Alt ${alt.move}`,
      kind: 'alt',
      scoreNote: `${alt.scoreDiffFromBest >= 0 ? '+' : ''}${alt.scoreDiffFromBest} pts vs best`,
      moves: pv,
    });
  });

  // Actual continuation from the real game (up to 10 moves starting at moveNum)
  const gameSlice = game.moves.slice(moveNum - 1, moveNum - 1 + 10).map(m => m.gtp).filter(Boolean);
  if (gameSlice.length) {
    branches.push({
      id: 'game',
      label: `Actual Game (m${moveNum}–m${moveNum + gameSlice.length - 1})`,
      shortLabel: 'Actual Game',
      kind: 'game',
      scoreNote: 'What was played in the game',
      moves: gameSlice,
    });
  }

  return branches;
}

function computeVariationCrop(size, focusPts) {
  if (!focusPts.length) return null;
  let x1 = size - 1, y1 = size - 1, x2 = 0, y2 = 0;
  for (const [x, y] of focusPts) {
    if (x < x1) x1 = x;
    if (y < y1) y1 = y;
    if (x > x2) x2 = x;
    if (y > y2) y2 = y;
  }
  const margin = 3;
  x1 = Math.max(0, x1 - margin);
  y1 = Math.max(0, y1 - margin);
  x2 = Math.min(size - 1, x2 + margin);
  y2 = Math.min(size - 1, y2 + margin);
  if (x1 <= 2) x1 = 0;
  if (y1 <= 2) y1 = 0;
  if (x2 >= size - 3) x2 = size - 1;
  if (y2 >= size - 3) y2 = size - 1;

  const span = Math.max(11, x2 - x1 + 1, y2 - y1 + 1);
  if (span >= 16) return null;
  while (x2 - x1 + 1 < span) {
    if (x1 > 0 && (x2 === size - 1 || x1 > size - 1 - x2)) x1--;
    else if (x2 < size - 1) x2++;
    else break;
  }
  while (y2 - y1 + 1 < span) {
    if (y1 > 0 && (y2 === size - 1 || y1 > size - 1 - y2)) y1--;
    else if (y2 < size - 1) y2++;
    else break;
  }
  return { x1, y1, x2, y2 };
}

export function createVariationPlayer({ game, moment, initialBranchId = 'best' }) {
  const size = game.size || 19;
  const moveNum = moment.moveNum;
  const baseBoard = buildBoardAtMove(game, moveNum - 1);
  const startColor = game.moves[moveNum - 1]?.color || (moment.moverColor || 1);
  const prevGameXY = moveNum >= 2 ? (game.moves[moveNum - 2]?.xy || null) : null;
  const branches = buildMomentBranches(game, moment);

  let activeBranchId = branches.some(b => b.id === initialBranchId) ? initialBranchId : (branches[0]?.id || 'custom');
  let step = 0;
  let customBranch = null; // { baseId, forkStep, moves: string[] }

  function activeMoves() {
    if (activeBranchId === 'custom' && customBranch) return customBranch.moves;
    return branches.find(b => b.id === activeBranchId)?.moves || [];
  }

  function activeBranchMeta() {
    if (activeBranchId === 'custom' && customBranch) {
      const base = branches.find(b => b.id === customBranch.baseId);
      return {
        id: 'custom',
        label: 'Your Variation',
        shortLabel: 'Your Variation',
        kind: 'custom',
        scoreNote: base ? `Branched from ${base.shortLabel} at move ${customBranch.forkStep}` : 'Custom exploration',
        moves: customBranch.moves,
      };
    }
    return branches.find(b => b.id === activeBranchId) || branches[0] || {
      id: 'custom', label: 'Explore', shortLabel: 'Explore', kind: 'custom', scoreNote: '', moves: [],
    };
  }

  function selectBranch(branchId, { startAtStep = 0 } = {}) {
    if (branchId === 'custom' && !customBranch) return false;
    if (branchId !== 'custom' && !branches.some(b => b.id === branchId)) return false;
    activeBranchId = branchId;
    const len = activeMoves().length;
    step = Math.max(0, Math.min(len, startAtStep));
    return true;
  }

  function jumpTo(targetStep) {
    const len = activeMoves().length;
    step = Math.max(0, Math.min(len, targetStep));
    return step;
  }

  function first() { return jumpTo(0); }
  function prev() { return jumpTo(step - 1); }
  function next() { return jumpTo(step + 1); }
  function last() { return jumpTo(activeMoves().length); }

  function computeBoardAt(targetStep, movesList) {
    const board = baseBoard.clone();
    const played = [];
    const captures = { B: 0, W: 0 };
    let color = startColor;
    const limit = Math.min(targetStep, movesList.length);

    for (let i = 0; i < limit; i++) {
      const gtp = String(movesList[i] || 'pass');
      const xy = gtpToXY(gtp, size);
      if (!xy) {
        played.push({ num: i + 1, color, gtp: 'Pass', xy: null, captured: 0 });
        color = 3 - color;
        continue;
      }
      const res = board.play(xy[0], xy[1], color);
      if (!res.ok) break;
      const capCount = res.captured?.length || 0;
      if (capCount > 0) captures[color === 2 ? 'B' : 'W'] += capCount;
      played.push({ num: i + 1, color, gtp: xyToGtp(xy[0], xy[1], size), xy, captured: capCount });
      color = 3 - color;
    }

    return { board, played, nextColor: color, captures };
  }

  /**
   * Plays a user move at (gx, gy) on the current variation board.
   * - If (gx, gy) matches the next move of the active preset branch, cleanly advances step!
   * - Otherwise forks into a live Custom Variation from the current step with full GoRules legality.
   */
  function playMove(gx, gy) {
    const movesList = activeMoves();
    const { board, nextColor } = computeBoardAt(step, movesList);
    if (!board.isLegal(gx, gy, nextColor)) {
      return { ok: false, reason: 'Illegal move (occupied or suicide).' };
    }
    const gtp = xyToGtp(gx, gy, size);

    // If user clicked the exact next move in the currently active branch, advance cleanly
    const nextInBranch = movesList[step];
    if (nextInBranch && String(nextInBranch).toUpperCase() === gtp.toUpperCase()) {
      const after = computeBoardAt(step + 1, movesList);
      const lastCap = after.played[after.played.length - 1]?.captured || 0;
      step++;
      return { ok: true, branched: false, gtp, step, captured: lastCap };
    }

    // Otherwise fork into a custom variation starting from the current step
    const prefix = movesList.slice(0, step);
    const baseId = activeBranchId === 'custom' ? (customBranch?.baseId || branches[0]?.id || 'best') : activeBranchId;
    const forkStep = activeBranchId === 'custom' ? (customBranch?.forkStep ?? step) : step;
    customBranch = { baseId, forkStep, moves: [...prefix, gtp] };
    activeBranchId = 'custom';
    step = customBranch.moves.length;

    const after = computeBoardAt(step, customBranch.moves);
    const lastCap = after.played[after.played.length - 1]?.captured || 0;
    return { ok: true, branched: true, gtp, step, captured: lastCap };
  }

  function passMove() {
    const movesList = activeMoves();
    const prefix = movesList.slice(0, step);
    const baseId = activeBranchId === 'custom' ? (customBranch?.baseId || branches[0]?.id || 'best') : activeBranchId;
    const forkStep = activeBranchId === 'custom' ? (customBranch?.forkStep ?? step) : step;
    customBranch = { baseId, forkStep, moves: [...prefix, 'pass'] };
    activeBranchId = 'custom';
    step = customBranch.moves.length;
    return { ok: true, branched: true, gtp: 'Pass', step, captured: 0 };
  }

  function undoCustom() {
    if (activeBranchId !== 'custom' || !customBranch) return prev();
    if (step > 0) {
      customBranch.moves = customBranch.moves.slice(0, step - 1);
      step = customBranch.moves.length;
    }
    return step;
  }

  function clearCustom() {
    const fallback = customBranch?.baseId || branches[0]?.id || 'best';
    customBranch = null;
    activeBranchId = fallback;
    step = 0;
  }

  function appendCoachReply(replyMoves) {
    if (!Array.isArray(replyMoves) || !replyMoves.length) return false;
    const movesList = activeMoves();
    const prefix = movesList.slice(0, step);
    const baseId = activeBranchId === 'custom' ? (customBranch?.baseId || branches[0]?.id || 'best') : activeBranchId;
    const forkStep = activeBranchId === 'custom' ? (customBranch?.forkStep ?? step) : step;
    customBranch = { baseId, forkStep, moves: [...prefix, ...replyMoves] };
    activeBranchId = 'custom';
    // Keep step at the end of the user's moves so clicking Next steps straight into the coach's reply
    step = prefix.length;
    return true;
  }

  function getRenderState({ fullBoard = false, showHeatmap = true, showNextHint = true } = {}) {
    const movesList = activeMoves();
    const meta = activeBranchMeta();
    const { board, played, nextColor, captures } = computeBoardAt(step, movesList);

    // Move numbers for variation stones still on the board (latest move number wins on recaptures)
    const numMap = new Map();
    for (const p of played) {
      if (p.xy && board.get(p.xy[0], p.xy[1]) !== 0) {
        numMap.set(`${p.xy[0]},${p.xy[1]}`, { xy: p.xy, num: p.num });
      }
    }
    const moveNumbers = [...numMap.values()];

    const lastPlayed = [...played].reverse().find(p => p.xy);
    const lastMoveXY = lastPlayed ? lastPlayed.xy : null;

    const markers = [];
    // Mark opponent's preceding game move at step 0 so context is immediate
    if (step === 0 && prevGameXY && board.get(prevGameXY[0], prevGameXY[1]) !== 0) {
      markers.push({ kind: 'prev', xy: prevGameXY });
    }

    // At step 0, show both Wiser Choice (green) and Played Move (red) side by side on the start position!
    if (step === 0) {
      if (moment.best?.xy && board.get(moment.best.xy[0], moment.best.xy[1]) === 0) {
        markers.push({ kind: 'joseki', xy: moment.best.xy, color: '#1f7a53', label: '★', alpha: 0.94 });
      }
      if (moment.played?.xy && board.get(moment.played.xy[0], moment.played.xy[1]) === 0) {
        const same = moment.best?.xy && moment.best.xy[0] === moment.played.xy[0] && moment.best.xy[1] === moment.played.xy[1];
        if (!same) {
          markers.push({ kind: 'actual', xy: moment.played.xy, color: '#c0483e', label: '×' });
        }
      }
    } else if (showNextHint && activeBranchId !== 'custom' && step < movesList.length) {
      const nextXY = gtpToXY(movesList[step], size);
      if (nextXY && board.get(nextXY[0], nextXY[1]) === 0) {
        const col = meta.kind === 'refutation' ? '#c0483e' : '#1f7a53';
        markers.push({ kind: 'ring', xy: nextXY, color: col, dashed: true, label: String(step + 1), scale: 0.62 });
      }
    }

    // Ownership swing shading
    let shadingCells = [];
    if (showHeatmap && Array.isArray(moment.ownershipClusters)) {
      const lossCells = moment.ownershipClusters
        .filter(c => c.kind === 'loss')
        .flatMap(c => c.cells || []);
      // Red tint on played/refutation, green tint on wiser choice
      shadingCells = meta.kind === 'best'
        ? lossCells.map(([x, y, d]) => [x, y, -Math.abs(d)])
        : lossCells;
    }

    // Focus points for smart crop
    const focusPts = [];
    if (moment.played?.xy) focusPts.push(moment.played.xy);
    if (moment.best?.xy) focusPts.push(moment.best.xy);
    for (const gtp of movesList.slice(0, 6)) {
      const xy = gtpToXY(gtp, size);
      if (xy) focusPts.push(xy);
    }
    const forceFull = fullBoard || Boolean(moment.played?.xy && moment.best?.xy && chebyshev(moment.played.xy, moment.best.xy) >= 9);
    const cropBounds = forceFull ? null : computeVariationCrop(size, focusPts);

    return {
      renderState: {
        size,
        board,
        fullBoard: forceFull || !cropBounds,
        cropBounds,
        interactive: true,
        nextColor,
        moveNumbers,
        lastMoveXY,
        markers,
        shadingCells,
      },
      meta,
      step,
      totalSteps: movesList.length,
      moves: movesList,
      played,
      nextColor,
      captures,
      hasCustom: Boolean(customBranch),
      branches,
      activeBranchId,
    };
  }

  return {
    moveNum,
    branches,
    selectBranch,
    jumpTo,
    first,
    prev,
    next,
    last,
    playMove,
    passMove,
    undoCustom,
    clearCustom,
    appendCoachReply,
    getRenderState,
  };
}
