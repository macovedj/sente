// Deterministic tactical categorization & motif tagging for 101weiqi tsumego problems
import { GoRules, ptToXY } from './tsumego-engine.js';

export const TSUMEGO_CATEGORIES = [
  {
    id: 'ld-kill',
    label: 'Life & Death · Kill',
    shortLabel: 'L&D Kill',
    description: 'Attacking an enclosed group to reduce eye space and deny two eyes.',
  },
  {
    id: 'ld-live',
    label: 'Life & Death · Live',
    shortLabel: 'L&D Live',
    description: 'Defending an enclosed group to make two eyes or escape.',
  },
  {
    id: 'ko-seki',
    label: 'Ko & Snapback',
    shortLabel: 'Ko / Snapback',
    description: 'Positions whose best tactical line turns on a ko fight or snapback.',
  },
  {
    id: 'semeai',
    label: 'Capturing Race',
    shortLabel: 'Semeai',
    description: 'Liberty races (semeai) where timing and eye-vs-no-eye decide survival.',
  },
  {
    id: 'capture',
    label: 'Capture & Net',
    shortLabel: 'Capture',
    description: 'Ladders, nets (geta), squeezes, and clean tactical captures.',
  },
  {
    id: 'connect-cut',
    label: 'Connect & Cut',
    shortLabel: 'Connect / Cut',
    description: 'Bridging separated friendly groups or splitting weak opponent shapes.',
  },
  {
    id: 'shape-tesuji',
    label: 'Shape & Tesuji',
    shortLabel: 'Shape Tesuji',
    description: 'Vital points, clamps, wedges, throw-ins, and local fighting tesuji.',
  },
  {
    id: 'endgame',
    label: 'Endgame (Yose)',
    shortLabel: 'Endgame',
    description: 'First- and second-line endgame tesuji, monkey jumps, and sente reductions.',
  },
];

export const TSUMEGO_CATEGORY_MAP = Object.fromEntries(
  TSUMEGO_CATEGORIES.map((c) => [c.id, c]),
);

export const MOTIF_LABELS = {
  'throw-in': 'Throw-in / Sacrifice',
  'ko-snapback': 'Ko / Snapback',
  'cut': 'Cut / Split',
  'connect': 'Bridge / Connect',
  'capture': 'Capture',
  'edge-vital': '1st/2nd Line Vital',
  'trap-prone': 'Trap-Prone',
};

function countComponents(board, color, pts) {
  const seen = new Set();
  let comps = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    const k = y * 19 + x;
    if (seen.has(k) || board.get(x, y) !== color) continue;
    comps++;
    const stones = board.groupInfo(x, y).stones;
    for (let j = 0; j < stones.length; j++) {
      seen.add(stones[j][1] * 19 + stones[j][0]);
    }
  }
  return comps;
}

function edgeDist(x, y, size = 19) {
  return Math.min(x, size - 1 - x, y, size - 1 - y);
}

/**
 * Deterministically classify a 101weiqi problem into one of 8 primary tactical categories,
 * board zone, reading depth, and tactical motif tags.
 */
export function classifyProblem(prob) {
  const size = prob.lu || 19;
  const bXY = (prob.B || []).map(ptToXY).filter(Boolean);
  const wXY = (prob.W || []).map(ptToXY).filter(Boolean);
  const lineXY = (prob.best_line || []).map(ptToXY).filter(Boolean);
  const allPts = [...bXY, ...wXY, ...lineXY.slice(0, 1)];

  let minX = size - 1, maxX = 0, minY = size - 1, maxY = 0;
  let sumX = 0, sumY = 0;
  for (const [x, y] of allPts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    sumX += x;
    sumY += y;
  }

  const hEdge = (minX <= 3 ? 1 : 0) + (maxX >= size - 4 ? 1 : 0);
  const vEdge = (minY <= 3 ? 1 : 0) + (maxY >= size - 4 ? 1 : 0);
  const zone = hEdge >= 1 && vEdge >= 1 ? 'corner' : hEdge + vEdge === 1 ? 'side' : 'center';

  const lineLen = lineXY.length;
  const depth = lineLen <= 3 ? 'quick' : lineLen <= 5 ? 'medium' : 'deep';

  const board = new GoRules(size);
  for (const [x, y] of bXY) board.set(x, y, 1);
  for (const [x, y] of wXY) board.set(x, y, 2);

  const firstColor = prob.blackfirst ? 1 : 2;
  const oppColor = 3 - firstColor;
  const myPts = prob.blackfirst ? bXY : wXY;
  const oppPts = prob.blackfirst ? wXY : bXY;
  const compsBefore = countComponents(board, firstColor, myPts);

  let isThrowIn = false;
  let isKoSnapback = false;
  let solverCaptured = 0;
  let connects = false;
  let isCut = false;
  let edgeVital = false;

  if (lineXY.length) {
    const [fx, fy] = lineXY[0];
    if (edgeDist(fx, fy, size) <= 1) edgeVital = true;

    const adjOpp = board.neighbors(fx, fy).filter(([nx, ny]) => board.get(nx, ny) === oppColor);
    const oppRoots = new Set(adjOpp.map(([nx, ny]) => {
      const stones = board.groupInfo(nx, ny).stones;
      let minIdx = 9999;
      for (const [sx, sy] of stones) {
        const idx = sy * size + sx;
        if (idx < minIdx) minIdx = idx;
      }
      return minIdx;
    }));
    if (oppRoots.size >= 2) isCut = true;

    const res0 = board.play(fx, fy, firstColor);
    if (res0.ok) {
      solverCaptured += res0.captured.length;
      const g0 = board.groupInfo(fx, fy);
      if (g0.liberties === 1 && res0.captured.length === 0) isThrowIn = true;
      if (res0.captured.length === 1 && g0.stones.length === 1 && g0.liberties === 1) {
        isKoSnapback = true;
      }
      const compsAfter = countComponents(board, firstColor, [...myPts, [fx, fy]]);
      if (compsAfter < compsBefore) connects = true;

      let turn = oppColor;
      for (let i = 1; i < lineXY.length; i++) {
        const [mx, my] = lineXY[i];
        const r = board.play(mx, my, turn);
        if (r.ok) {
          if (turn === firstColor) solverCaptured += r.captured.length;
          if (r.captured.length === 1) {
            const g = board.groupInfo(mx, my);
            if (g.stones.length === 1 && g.liberties === 1) isKoSnapback = true;
          }
          if (turn === oppColor && i === 1 && r.captured.some(([cx, cy]) => cx === fx && cy === fy)) {
            isThrowIn = true;
          }
        }
        turn = 3 - turn;
      }
    }
  }

  // Primary tactical category
  const qt = prob.qtype || '';
  let category = 'shape-tesuji';
  if (qt === 'Endgame') {
    category = 'endgame';
  } else if (qt === 'Capturing Race') {
    category = 'semeai';
  } else if (isKoSnapback && (qt === 'Life & Death' || qt === 'Classic Study' || qt === 'Tesuji')) {
    category = 'ko-seki';
  } else if (qt === 'Capture') {
    category = 'capture';
  } else if (qt === 'Life & Death' || qt === 'Classic Study') {
    // Distinguish Defend/Live (solver stones enclosed nearer corner/edge) vs Attack/Kill (surrounding)
    const nAll = Math.max(1, allPts.length);
    const cx = sumX / nAll < (size - 1) / 2 ? 0 : size - 1;
    const cy = sumY / nAll < (size - 1) / 2 ? 0 : size - 1;
    const avgCorner = (pts) => pts.length
      ? pts.reduce((s, [x, y]) => s + Math.hypot(x - cx, y - cy), 0) / pts.length
      : 99;
    const avgEdge = (pts) => pts.length
      ? pts.reduce((s, [x, y]) => s + edgeDist(x, y, size), 0) / pts.length
      : 99;
    const myCorner = avgCorner(myPts);
    const oppCorner = avgCorner(oppPts);
    if (myCorner + 0.35 < oppCorner) category = 'ld-live';
    else if (oppCorner + 0.35 < myCorner) category = 'ld-kill';
    else category = avgEdge(myPts) < avgEdge(oppPts) ? 'ld-live' : 'ld-kill';
  } else if (connects || isCut) {
    category = 'connect-cut';
  } else if (solverCaptured >= 2) {
    category = 'capture';
  } else {
    category = 'shape-tesuji';
  }

  const motifs = [];
  if (isThrowIn) motifs.push('throw-in');
  if (isKoSnapback) motifs.push('ko-snapback');
  if (connects) motifs.push('connect');
  if (isCut) motifs.push('cut');
  if (solverCaptured > 0) motifs.push('capture');
  if (edgeVital) motifs.push('edge-vital');
  if ((prob.wrong_first?.length || 0) >= 2) motifs.push('trap-prone');

  return {
    id: prob.id,
    category,
    categoryLabel: TSUMEGO_CATEGORY_MAP[category]?.label || category,
    categoryShort: TSUMEGO_CATEGORY_MAP[category]?.shortLabel || category,
    zone,
    depth,
    lineLength: lineLen,
    motifs,
  };
}

/**
 * Classify an entire library array and return a Map<problemId, classification>.
 */
export function classifyProblemLibrary(problems = []) {
  const map = new Map();
  for (let i = 0; i < problems.length; i++) {
    const p = problems[i];
    if (p && p.id !== undefined) map.set(p.id, classifyProblem(p));
  }
  return map;
}
