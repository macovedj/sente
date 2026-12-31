// Joseki Radar: scans 19x19 corner sequences against OGS Online Joseki Explorer (OJE)
// to identify suboptimal joseki moves (Mistake, Questionable, Trick, Premature Tenuki, or Off-Book)
// and suggest wiser IDEAL/GOOD continuations in the game's exact orientation and colors.
import { invTransformXY, transformXY, xyToHuman } from './tsumego-engine.js';
import { formatOjeCoord, getCategoryMeta, parseOjeCoord } from './joseki-engine.js';

export const CORNERS = [
  {
    key: 'NE',
    label: 'Top-Right',
    syms: [0, 6],
    inCore: (x, y) => x >= 10 && y <= 8,
    inExt: (x, y) => x >= 7 && y <= 11,
    bbox: [9, 0, 18, 9],
  },
  {
    key: 'SE',
    label: 'Bottom-Right',
    syms: [1, 7],
    inCore: (x, y) => x >= 10 && y >= 10,
    inExt: (x, y) => x >= 7 && y >= 7,
    bbox: [9, 9, 18, 18],
  },
  {
    key: 'SW',
    label: 'Bottom-Left',
    syms: [2, 4],
    inCore: (x, y) => x <= 8 && y >= 10,
    inExt: (x, y) => x <= 11 && y >= 7,
    bbox: [0, 9, 9, 18],
  },
  {
    key: 'NW',
    label: 'Top-Left',
    syms: [3, 5],
    inCore: (x, y) => x <= 8 && y <= 8,
    inExt: (x, y) => x <= 11 && y <= 11,
    bbox: [0, 0, 9, 9],
  },
];

const SEVERITY_ORDER = {
  MISTAKE: 0,
  TENUKI_MISTAKE: 1,
  QUESTION: 2,
  TENUKI_QUESTION: 3,
  TRICK: 4,
  OFF_BOOK: 5,
};

export function createJosekiFetcher(fetchImpl = null) {
  const cache = new Map();
  const inflight = new Map();
  const doFetch = fetchImpl || (async (nodeId) => {
    const res = await fetch(`/api/ogs/joseki?id=${encodeURIComponent(String(nodeId))}`);
    if (!res.ok) return null;
    return res.json();
  });

  async function fetchPosition(nodeId) {
    const key = String(nodeId || 'root');
    if (cache.has(key)) return cache.get(key);
    if (inflight.has(key)) return inflight.get(key);
    const p = Promise.resolve()
      .then(() => doFetch(key))
      .then((data) => {
        inflight.delete(key);
        if (data && typeof data === 'object') {
          cache.set(key, data);
          if (data.node_id) cache.set(String(data.node_id), data);
          return data;
        }
        return null;
      })
      .catch(() => {
        inflight.delete(key);
        return null;
      });
    inflight.set(key, p);
    return p;
  }
  fetchPosition.has = (nodeId) => cache.has(String(nodeId || 'root'));
  return fetchPosition;
}

export function extractCornerTimelines(moves, { maxMove = 72 } = {}) {
  const timelines = Object.fromEntries(CORNERS.map(c => [c.key, []]));
  const limit = Math.min(Array.isArray(moves) ? moves.length : 0, maxMove);

  for (let i = 0; i < limit; i++) {
    const mv = moves[i];
    const x = Array.isArray(mv) ? Number(mv[0]) : Number(mv?.x);
    const y = Array.isArray(mv) ? Number(mv[1]) : Number(mv?.y);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= 19 || y >= 19) continue;

    const moveNum = i + 1;
    const color = typeof mv?.color === 'number' ? mv.color : (moveNum % 2 === 1 ? 1 : 2);

    // 1) Strict core corner check (mutually disjoint quadrants excluding 10-line)
    let targetCorner = CORNERS.find(c => c.inCore(x, y)) || null;

    // 2) Extended corner zone only for corners already started and within Chebyshev distance <= 4
    if (!targetCorner) {
      let bestDist = Infinity;
      let bestRecency = -1;
      for (const c of CORNERS) {
        const list = timelines[c.key];
        if (!list.length || !c.inExt(x, y)) continue;
        let minD = Infinity;
        for (const prev of list) {
          const d = Math.max(Math.abs(prev.x - x), Math.abs(prev.y - y));
          if (d < minD) minD = d;
        }
        const recency = list[list.length - 1].moveNum;
        if (minD <= 4 && (minD < bestDist || (minD === bestDist && recency > bestRecency))) {
          bestDist = minD;
          bestRecency = recency;
          targetCorner = c;
        }
      }
    }

    if (targetCorner) {
      timelines[targetCorner.key].push({ moveNum, x, y, color });
    }
  }

  return timelines;
}

export function summarizeJosekiCommentary(md, maxLen = 155) {
  if (!md || typeof md !== 'string') return '';
  const cleaned = md
    .replace(/\r\n/g, '\n')
    .replace(/^#{1,4}\s*/gm, '')
    .replace(/<position:\s*\d+>/gi, 'related variation')
    .replace(/<([A-Za-z0-9]{1,3}):[A-HJ-T](?:1[0-9]|[1-9])>/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[-*]\s+/gm, '')
    .replace(/\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  const cut = cleaned.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

function pickWiserMoves(nextMoves, sym, { includePass = false, maxCount = 3 } = {}) {
  const candidates = [];
  for (const nm of nextMoves || []) {
    const cat = String(nm.category || '').toUpperCase();
    if (cat !== 'IDEAL' && cat !== 'GOOD') continue;
    const isPass = String(nm.placement || '').toLowerCase() === 'pass';
    if (isPass && !includePass) continue;
    if (isPass) {
      candidates.push({
        coord: 'Tenuki',
        xy: null,
        category: cat,
        node_id: String(nm.node_id),
        label: nm.variation_label && nm.variation_label !== '_' ? nm.variation_label : '●',
        order: cat === 'IDEAL' ? 0 : 1,
      });
      continue;
    }
    const ojeXY = parseOjeCoord(nm.placement, 19);
    if (!ojeXY) continue;
    const [gx, gy] = transformXY(ojeXY[0], ojeXY[1], sym, 19);
    candidates.push({
      coord: formatOjeCoord(gx, gy, 19),
      xy: [gx, gy],
      category: cat,
      node_id: String(nm.node_id),
      label: nm.variation_label && nm.variation_label !== '_' ? nm.variation_label : (cat === 'IDEAL' ? '●' : '○'),
      order: cat === 'IDEAL' ? 0 : 1,
    });
  }
  candidates.sort((a, b) =>
    a.order - b.order ||
    (a.xy ? 0 : 1) - (b.xy ? 0 : 1) ||
    a.label.localeCompare(b.label) ||
    a.coord.localeCompare(b.coord)
  );
  // Prefer IDEAL moves; include GOOD moves only if fewer than 2 IDEAL options exist
  const ideals = candidates.filter(c => c.category === 'IDEAL');
  const picked = ideals.length >= 2 ? ideals.slice(0, maxCount) : candidates.slice(0, maxCount);
  return picked.map(({ order, ...rest }) => rest);
}

function computeCornerBbox(stones, wiserMoves, fallbackBbox) {
  let x1 = 18, y1 = 18, x2 = 0, y2 = 0;
  let count = 0;
  for (const s of stones) {
    if (s.x < x1) x1 = s.x;
    if (s.y < y1) y1 = s.y;
    if (s.x > x2) x2 = s.x;
    if (s.y > y2) y2 = s.y;
    count++;
  }
  for (const w of wiserMoves) {
    if (!w.xy) continue;
    if (w.xy[0] < x1) x1 = w.xy[0];
    if (w.xy[1] < y1) y1 = w.xy[1];
    if (w.xy[0] > x2) x2 = w.xy[0];
    if (w.xy[1] > y2) y2 = w.xy[1];
    count++;
  }
  if (!count) return fallbackBbox;
  return [
    Math.max(0, x1 - 1),
    Math.max(0, y1 - 1),
    Math.min(18, x2 + 1),
    Math.min(18, y2 + 1),
  ];
}

export function josekiCategoryLabel(cat) {
  switch (String(cat || '').toUpperCase()) {
    case 'MISTAKE': return 'Joseki mistake';
    case 'TENUKI_MISTAKE': return 'Premature tenuki';
    case 'QUESTION': return 'Questionable joseki';
    case 'TENUKI_QUESTION': return 'Questionable tenuki';
    case 'TRICK': return 'Trick move';
    case 'OFF_BOOK': return 'Off-book deviation';
    default: return getCategoryMeta(cat).label;
  }
}

export function josekiSeverity(cat) {
  const key = String(cat || '').toUpperCase();
  return key in SEVERITY_ORDER ? SEVERITY_ORDER[key] : 9;
}

export async function scanCornerJoseki(corner, localMoves, fetchPosition, { maxFetches = 14, counter = { count: 0 } } = {}) {
  if (!localMoves || localMoves.length < 2) return [];

  const safeFetch = async (id) => {
    const cached = typeof fetchPosition.has === 'function' && fetchPosition.has(id);
    if (!cached) {
      if (counter.count >= maxFetches) return null;
      counter.count++;
    }
    return fetchPosition(id);
  };

  const root = await safeFetch('root');
  if (!root || !Array.isArray(root.next_moves)) return [];

  const first = localMoves[0];
  const colorSwapped = first.color === 2;

  // Match first stone against root under either of this corner's 2 symmetries
  let branches = [];
  for (const sym of corner.syms) {
    const [cx, cy] = invTransformXY(first.x, first.y, sym, 19);
    const coord = formatOjeCoord(cx, cy, 19);
    const hit = root.next_moves.find(m => String(m.placement).toUpperCase() === coord);
    if (hit) {
      branches.push({ sym, nodeId: String(hit.node_id), pos: null });
    }
  }
  if (!branches.length) return [];

  const findings = [];
  const stonesSoFar = [first];
  let prevColor = first.color;
  let prevMoveNum = first.moveNum;

  for (let i = 1; i < localMoves.length; i++) {
    const mv = localMoves[i];

    // Ensure each active branch has its current OJE node loaded
    for (const br of branches) {
      if (!br.pos) br.pos = await safeFetch(br.nodeId);
    }
    branches = branches.filter(br => br.pos);
    if (!branches.length) break;

    // Same color played twice in this corner => opponent tenuki'd between prevMoveNum and mv.moveNum
    if (mv.color === prevColor) {
      const passedBranches = [];
      let reportedTenuki = false;
      for (const br of branches) {
        const passChild = (br.pos.next_moves || []).find(m => String(m.placement).toLowerCase() === 'pass');
        if (!passChild) continue;
        const passCat = String(passChild.category || '').toUpperCase();
        const passPos = await safeFetch(passChild.node_id);
        if (!passPos) continue;

        if (!reportedTenuki && (passCat === 'MISTAKE' || passCat === 'QUESTION')) {
          const wiser = pickWiserMoves(br.pos.next_moves, br.sym, { includePass: false });
          if (wiser.length) {
            reportedTenuki = true;
            const tenukiColor = 3 - prevColor;
            findings.push({
              kind: 'joseki',
              id: `jos_${corner.key}_${prevMoveNum + 1}_${br.pos.node_id}`,
              corner: corner.label,
              corner_key: corner.key,
              move_num: prevMoveNum + 1,
              player_color: tenukiColor === 2 ? 'W' : 'B',
              played_move: 'Tenuki',
              played_xy: null,
              played_category: `TENUKI_${passCat}`,
              played_node_id: String(passChild.node_id),
              parent_node_id: String(br.pos.node_id),
              sym: br.sym,
              color_swapped: colorSwapped,
              wiser_moves: wiser,
              summary: summarizeJosekiCommentary(passPos.description || br.pos.description),
              bbox: computeCornerBbox(stonesSoFar, wiser, corner.bbox),
              depth: i,
            });
          }
        }
        passedBranches.push({ sym: br.sym, nodeId: String(passChild.node_id), pos: passPos });
      }
      branches = passedBranches;
      if (!branches.length) break;
    }

    // Now match mv against each active branch's next_moves
    const nextBranches = [];
    const matchedEntries = [];

    for (const br of branches) {
      const [cx, cy] = invTransformXY(mv.x, mv.y, br.sym, 19);
      const coord = formatOjeCoord(cx, cy, 19);
      const hit = (br.pos.next_moves || []).find(m => String(m.placement).toUpperCase() === coord);
      if (hit) {
        matchedEntries.push({ br, hit });
      }
    }

    if (matchedEntries.length) {
      let recordedForMove = false;
      for (const { br, hit } of matchedEntries) {
        const cat = String(hit.category || 'GOOD').toUpperCase();
        const childPos = await safeFetch(hit.node_id);
        if (!recordedForMove && (cat === 'MISTAKE' || cat === 'QUESTION' || cat === 'TRICK')) {
          const wiser = pickWiserMoves(br.pos.next_moves, br.sym, { includePass: true });
          if (wiser.length) {
            recordedForMove = true;
            findings.push({
              kind: 'joseki',
              id: `jos_${corner.key}_${mv.moveNum}_${br.pos.node_id}`,
              corner: corner.label,
              corner_key: corner.key,
              move_num: mv.moveNum,
              player_color: mv.color === 2 ? 'W' : 'B',
              played_move: xyToHuman(mv.x, mv.y, 19),
              played_xy: [mv.x, mv.y],
              played_category: cat,
              played_node_id: String(hit.node_id),
              parent_node_id: String(br.pos.node_id),
              sym: br.sym,
              color_swapped: colorSwapped,
              wiser_moves: wiser,
              summary: summarizeJosekiCommentary(childPos?.description || br.pos.description),
              bbox: computeCornerBbox([...stonesSoFar, mv], wiser, corner.bbox),
              depth: i + 1,
            });
          }
        }
        if (childPos) {
          nextBranches.push({ sym: br.sym, nodeId: String(hit.node_id), pos: childPos });
        }
      }
      stonesSoFar.push(mv);
      prevColor = mv.color;
      prevMoveNum = mv.moveNum;
      branches = nextBranches;
      if (!branches.length) break;
    } else {
      // Off-book local move: flag only when mid-joseki (depth >= 2), IDEAL local moves exist,
      // tenuki is NOT marked IDEAL/GOOD (so the joseki wasn't already finished), and move is local (Chebyshev <= 4).
      const br = branches[0];
      const nextMoves = br.pos.next_moves || [];
      const passAllowed = nextMoves.some(
        m => String(m.placement).toLowerCase() === 'pass' && ['IDEAL', 'GOOD'].includes(String(m.category || '').toUpperCase())
      );
      const localDist = Math.min(...stonesSoFar.map(s => Math.max(Math.abs(s.x - mv.x), Math.abs(s.y - mv.y))));
      const idealLocal = nextMoves.some(
        m => String(m.placement).toLowerCase() !== 'pass' && String(m.category || '').toUpperCase() === 'IDEAL'
      );
      if (i >= 2 && !passAllowed && idealLocal && localDist <= 4) {
        const wiser = pickWiserMoves(nextMoves, br.sym, { includePass: false });
        if (wiser.length) {
          findings.push({
            kind: 'joseki',
            id: `jos_${corner.key}_${mv.moveNum}_${br.pos.node_id}`,
            corner: corner.label,
            corner_key: corner.key,
            move_num: mv.moveNum,
            player_color: mv.color === 2 ? 'W' : 'B',
            played_move: xyToHuman(mv.x, mv.y, 19),
            played_xy: [mv.x, mv.y],
            played_category: 'OFF_BOOK',
            played_node_id: null,
            parent_node_id: String(br.pos.node_id),
            sym: br.sym,
            color_swapped: colorSwapped,
            wiser_moves: wiser,
            summary: summarizeJosekiCommentary(br.pos.description),
            bbox: computeCornerBbox([...stonesSoFar, mv], wiser, corner.bbox),
            depth: i + 1,
          });
        }
      }
      // Corner has left the joseki tree; stop walking this corner
      break;
    }
  }

  return findings;
}

export async function scanGameJoseki(moves, fetchPosition, { maxMove = 72, maxFetches = 48 } = {}) {
  if (!Array.isArray(moves) || moves.length < 2) return [];
  const timelines = extractCornerTimelines(moves, { maxMove });
  const counter = { count: 0 };

  const results = await Promise.all(
    CORNERS.map(c => scanCornerJoseki(c, timelines[c.key], fetchPosition, { maxFetches, counter }))
  );

  const merged = results.flat();
  merged.sort((a, b) => a.move_num - b.move_num || josekiSeverity(a.played_category) - josekiSeverity(b.played_category));
  return merged;
}
