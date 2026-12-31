// Pure JS Josekipedia / OGS Joseki Explorer engine (coordinates, board replay, symmetries, markdown)
import { COLS_HUMAN, GoRules, transformXY, invTransformXY } from './tsumego-engine.js';

export const JOSEKI_CATEGORIES = {
  IDEAL: { label: 'Ideal', short: '●', color: '#1f7a53', badge: 'jos-cat-ideal', order: 0 },
  GOOD: { label: 'Good', short: '○', color: '#2b7a9b', badge: 'jos-cat-good', order: 1 },
  QUESTION: { label: 'Questionable', short: '?', color: '#b86b11', badge: 'jos-cat-question', order: 2 },
  TRICK: { label: 'Trick', short: '▲', color: '#7b4ca0', badge: 'jos-cat-trick', order: 3 },
  MISTAKE: { label: 'Mistake', short: '×', color: '#c0483e', badge: 'jos-cat-mistake', order: 4 },
};

export const CLASSIC_JOSEKI = [
  { id: 'root', label: 'Empty Board', coord: '' },
  { id: '15422', label: '4-4 Star Point', coord: 'Q16' },
  { id: '24140', label: '3-4 Komoku', coord: 'R16' },
  { id: '31230', label: '3-3 San-San', coord: 'R17' },
  { id: '30712', label: '4-5 Takamoku', coord: 'Q15' },
  { id: '31394', label: '3-5 Mokuhazushi', coord: 'R15' },
];

export function getCategoryMeta(cat) {
  return JOSEKI_CATEGORIES[String(cat || '').toUpperCase()] || {
    label: String(cat || 'Other'),
    short: '·',
    color: '#666c68',
    badge: 'jos-cat-other',
    order: 9,
  };
}

export function parseOjeCoord(str, size = 19) {
  if (!str) return null;
  const s = String(str).trim();
  if (!s || s.toLowerCase() === 'pass' || s.toLowerCase() === 'root') return null;
  const col = COLS_HUMAN.indexOf(s[0].toUpperCase());
  const rowNum = Number(s.slice(1));
  if (col < 0 || !Number.isInteger(rowNum) || rowNum < 1 || rowNum > size) return null;
  return [col, size - rowNum];
}

export function formatOjeCoord(x, y, size = 19) {
  if (x < 0 || y < 0 || x >= size || y >= size) return 'Tenuki';
  return `${COLS_HUMAN[x] || '?'}${size - y}`;
}

export function parseOjePlay(playStr) {
  if (!playStr) return [];
  const parts = String(playStr).split('.').filter(Boolean);
  const moves = [];
  let color = 1; // Black moves first in OJE
  for (const token of parts) {
    if (token === 'root') continue;
    if (token.toLowerCase() === 'pass') {
      moves.push({ pass: true, x: -1, y: -1, color, placement: 'pass', num: moves.length + 1 });
      color = 3 - color;
      continue;
    }
    const xy = parseOjeCoord(token, 19);
    if (xy) {
      moves.push({ pass: false, x: xy[0], y: xy[1], color, placement: token, num: moves.length + 1 });
      color = 3 - color;
    }
  }
  return moves;
}

export function toDisplayCoord(coordStr, sym = 0, size = 19) {
  const xy = parseOjeCoord(coordStr, size);
  if (!xy) return null;
  return transformXY(xy[0], xy[1], sym, size);
}

export function toCanonicalCoord(gx, gy, sym = 0, size = 19) {
  const [cx, cy] = invTransformXY(gx, gy, sym, size);
  return formatOjeCoord(cx, cy, size);
}

export function cornerCropForSym(sym = 0, size = 19) {
  // Canonical OJE lives in the top-right corner (x: 8..18, y: 0..10).
  // Transform the two corner anchors so rotating corners stays cleanly framed.
  const [ax, ay] = transformXY(8, 0, sym, size);
  const [bx, by] = transformXY(18, 10, sym, size);
  return {
    x1: Math.min(ax, bx),
    x2: Math.max(ax, bx),
    y1: Math.min(ay, by),
    y2: Math.max(ay, by),
  };
}

export function buildJosekiState(position, { sym = 0, colorSwapped = false, fullBoard = false, quizMode = false, showNumbers = true } = {}) {
  const size = 19;
  const board = new GoRules(size);
  const rawMoves = parseOjePlay(position?.play || '.root');
  const played = [];
  let nextColor = colorSwapped ? 2 : 1;

  for (const m of rawMoves) {
    const col = colorSwapped ? 3 - m.color : m.color;
    nextColor = 3 - col;
    if (m.pass) {
      played.push({ pass: true, color: col, num: m.num, placement: 'Tenuki' });
      continue;
    }
    const [dx, dy] = transformXY(m.x, m.y, sym, size);
    board.play(dx, dy, col);
    played.push({ pass: false, xy: [dx, dy], color: col, num: m.num, placement: formatOjeCoord(dx, dy, size) });
  }

  const markers = [];
  const nextMoveMap = new Map(); // "gx,gy" -> next_move object
  let tenukiMove = null;

  for (const nm of position?.next_moves || []) {
    if (String(nm.placement).toLowerCase() === 'pass') {
      tenukiMove = nm;
      continue;
    }
    const xy = toDisplayCoord(nm.placement, sym, size);
    if (!xy) continue;
    if (board.get(xy[0], xy[1]) !== 0) continue;
    nextMoveMap.set(`${xy[0]},${xy[1]}`, nm);
    if (!quizMode) {
      const meta = getCategoryMeta(nm.category);
      const lbl = nm.variation_label && nm.variation_label !== '_' ? nm.variation_label : meta.short;
      markers.push({
        kind: 'joseki',
        xy,
        color: meta.color,
        label: lbl,
        alpha: nm.category === 'IDEAL' ? 0.94 : 0.84,
      });
    }
  }

  if (!quizMode) {
    for (const mk of position?.marks || []) {
      const xy = toDisplayCoord(mk.position, sym, size);
      if (!xy) continue;
      if (nextMoveMap.has(`${xy[0]},${xy[1]}`)) continue;
      markers.push({ kind: 'label', xy, label: mk.label });
    }
  }

  const stoneMoves = played.filter(m => !m.pass);
  const lastMoveXY = stoneMoves.length ? stoneMoves[stoneMoves.length - 1].xy : null;

  // Compute crop bounds: start from the transformed upper-right corner, expand if any played stone or candidate goes outside
  let cropBounds = fullBoard ? null : cornerCropForSym(sym, size);
  if (cropBounds) {
    for (const m of stoneMoves) {
      if (m.xy[0] < cropBounds.x1) cropBounds.x1 = Math.max(0, m.xy[0] - 1);
      if (m.xy[0] > cropBounds.x2) cropBounds.x2 = Math.min(size - 1, m.xy[0] + 1);
      if (m.xy[1] < cropBounds.y1) cropBounds.y1 = Math.max(0, m.xy[1] - 1);
      if (m.xy[1] > cropBounds.y2) cropBounds.y2 = Math.min(size - 1, m.xy[1] + 1);
    }
    // Keep square aspect
    const span = Math.max(cropBounds.x2 - cropBounds.x1 + 1, cropBounds.y2 - cropBounds.y1 + 1);
    if (span >= 16) cropBounds = null;
  }

  return {
    renderState: {
      size,
      board,
      fullBoard: fullBoard || !cropBounds,
      cropBounds,
      interactive: true,
      nextColor,
      moveNumbers: showNumbers ? stoneMoves.map(m => ({ xy: m.xy, num: m.num })) : [],
      lastMoveXY,
      markers,
    },
    played,
    nextColor,
    nextMoveMap,
    tenukiMove,
  };
}

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderJosekiMarkdown(md) {
  if (!md || !String(md).trim()) return '<p class="jos-muted">No commentary for this position yet.</p>';
  const lines = String(md).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inList = false;

  const inline = (raw) => {
    let s = escapeHtml(raw);
    // Internal OJE position references: <position:12345>
    s = s.replace(/&lt;position:\s*([1-9]\d{0,9})&gt;/gi, '<button type="button" class="jos-inline-ref" data-jos-node="$1">Position #$1</button>');
    // OJE inline board-mark tags: <A:O17> -> bold label A (rotation-safe)
    s = s.replace(/&lt;([A-Za-z0-9]{1,3}):([A-HJ-T](?:1[0-9]|[1-9]))&gt;/g, '<strong>$1</strong>');
    // Bold & italic
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    return s;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (inList) { out.push('</ul>'); inList = false; }
      continue;
    }
    const hMatch = trimmed.match(/^(#{1,4})\s*([^#\s].*)$/);
    if (hMatch) {
      if (inList) { out.push('</ul>'); inList = false; }
      const lvl = Math.min(4, Math.max(2, hMatch[1].length + 1));
      out.push(`<h${lvl}>${inline(hMatch[2])}</h${lvl}>`);
      continue;
    }
    const liMatch = trimmed.match(/^[-*]\s+(.+)$/);
    if (liMatch) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${inline(liMatch[1])}</li>`);
      continue;
    }
    if (inList) { out.push('</ul>'); inList = false; }
    out.push(`<p>${inline(trimmed)}</p>`);
  }
  if (inList) out.push('</ul>');
  return out.join('');
}
