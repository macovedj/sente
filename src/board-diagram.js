// Crisp SVG side-by-side Go board diagram renderer for KataGo conceptual reviews
// Shows "Played + Refutation" next to "Wiser Continuation" with numbered stones and ownership-swing shading.
import { COLS_HUMAN } from './tsumego-engine.js';
import { gtpToXY, chebyshev } from './katago-bridge.js';

function computeCrop(size, points, forceFull) {
  if (forceFull || !points.length) return { x1: 0, y1: 0, x2: size - 1, y2: size - 1, full: true };
  let x1 = size - 1, y1 = size - 1, x2 = 0, y2 = 0;
  for (const [x, y] of points) {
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

  // Snap near edges cleanly
  if (x1 <= 2) x1 = 0;
  if (y1 <= 2) y1 = 0;
  if (x2 >= size - 3) x2 = size - 1;
  if (y2 >= size - 3) y2 = size - 1;

  // Keep minimum 10x10 window and square aspect
  const span = Math.max(10, x2 - x1 + 1, y2 - y1 + 1);
  if (span >= 16) return { x1: 0, y1: 0, x2: size - 1, y2: size - 1, full: true };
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
  return { x1, y1, x2, y2, full: false };
}

function renderSingleBoardSvg({
  board,
  crop,
  title,
  subtitle,
  overlayMoves = [], // [{ xy, color: 'B'|'W', num, ringColor }]
  shadingCells = [], // [[x, y, delta]]
  highlightPlayedXY = null,
  ox = 0,
  oy = 0,
  width = 400,
}) {
  const size = board.size;
  const cols = crop.x2 - crop.x1 + 1;
  const rows = crop.y2 - crop.y1 + 1;
  const padTop = 64;
  const padSide = 36;
  const padBottom = 30;
  const gridW = width - padSide * 2;
  const cell = gridW / Math.max(1, cols - 1);
  const gridH = cell * Math.max(1, rows - 1);
  const bx = ox + padSide + cell * 0.25;
  const by = oy + padTop + cell * 0.35;

  const px = (x) => bx + (x - crop.x1) * cell;
  const py = (y) => by + (y - crop.y1) * cell;
  const r = cell * 0.455;

  const parts = [];
  // Card header
  parts.push(`<text x="${ox + 16}" y="${oy + 22}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="14" font-weight="700" fill="#1e2421">${escapeXml(title)}</text>`);
  parts.push(`<text x="${ox + 16}" y="${oy + 38}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="11.5" fill="#5e6862">${escapeXml(subtitle)}</text>`);

  // Kaya wood board background
  parts.push(`<rect x="${bx - cell * 0.62}" y="${by - cell * 0.62}" width="${gridW + cell * 1.24}" height="${gridH + cell * 1.24}" rx="6" fill="#dfb572" stroke="#9b723b" stroke-width="1.2"/>`);

  // Ownership swing shading underneath lines
  for (const [sx, sy, d] of shadingCells) {
    if (sx < crop.x1 || sx > crop.x2 || sy < crop.y1 || sy > crop.y2) continue;
    const alpha = Math.min(0.42, Math.abs(d) * 0.28);
    const fill = d > 0 ? `rgba(192,72,62,${alpha.toFixed(2)})` : `rgba(31,122,83,${alpha.toFixed(2)})`;
    parts.push(`<rect x="${px(sx) - cell * 0.48}" y="${py(sy) - cell * 0.48}" width="${cell * 0.96}" height="${cell * 0.96}" rx="2" fill="${fill}"/>`);
  }

  // Grid lines
  for (let x = crop.x1; x <= crop.x2; x++) {
    parts.push(`<line x1="${px(x)}" y1="${by}" x2="${px(x)}" y2="${by + gridH}" stroke="#3e2d18" stroke-width="0.85" opacity="0.72"/>`);
  }
  for (let y = crop.y1; y <= crop.y2; y++) {
    parts.push(`<line x1="${bx}" y1="${py(y)}" x2="${bx + gridW}" y2="${py(y)}" stroke="#3e2d18" stroke-width="0.85" opacity="0.72"/>`);
  }

  // Star points
  const stars = size === 19 ? [3, 9, 15] : size === 13 ? [3, 6, 9] : [2, 4, 6];
  for (const sy of stars) {
    for (const sx of stars) {
      if (sx < crop.x1 || sx > crop.x2 || sy < crop.y1 || sy > crop.y2) continue;
      parts.push(`<circle cx="${px(sx)}" cy="${py(sy)}" r="${Math.max(2.2, cell * 0.1)}" fill="#3e2d18"/>`);
    }
  }

  // Coordinate labels
  const labelSize = cols > 15 ? 8.5 : 9.5;
  for (let x = crop.x1; x <= crop.x2; x++) {
    parts.push(`<text x="${px(x)}" y="${by + gridH + cell * 0.56 + 6}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="${labelSize}" fill="#5c4b34">${COLS_HUMAN[x]}</text>`);
  }
  for (let y = crop.y1; y <= crop.y2; y++) {
    parts.push(`<text x="${bx - cell * 0.62 - 6}" y="${py(y) + 3}" text-anchor="end" font-family="ui-monospace, monospace" font-size="${labelSize}" fill="#5c4b34">${size - y}</text>`);
  }

  // Base stones
  const overlayAt = new Set(overlayMoves.filter(m => m.xy).map(m => `${m.xy[0]},${m.xy[1]}`));
  for (let y = crop.y1; y <= crop.y2; y++) {
    for (let x = crop.x1; x <= crop.x2; x++) {
      const st = board.get(x, y);
      if (!st || overlayAt.has(`${x},${y}`)) continue;
      const cx = px(x), cy = py(y);
      if (st === 1) {
        parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="#1b1f1d" stroke="#0c0e0d" stroke-width="0.8"/>`);
      } else {
        parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="#f8f6f0" stroke="#7c776c" stroke-width="0.9"/>`);
      }
    }
  }

  // Overlay variation stones (numbered)
  const seenPos = new Set();
  for (const m of overlayMoves) {
    if (!m.xy) continue;
    const [mx, my] = m.xy;
    if (mx < crop.x1 || mx > crop.x2 || my < crop.y1 || my > crop.y2) continue;
    const key = `${mx},${my}`;
    if (seenPos.has(key)) continue;
    seenPos.add(key);
    const cx = px(mx), cy = py(my);
    const isB = m.color === 'B';
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${isB ? '#1b1f1d' : '#fffdf7'}" stroke="${m.ringColor || (isB ? '#0c0e0d' : '#6f6a60')}" stroke-width="${m.ringColor ? 2.4 : 0.9}"/>`);
    if (m.label) {
      parts.push(`<text x="${cx}" y="${cy + r * 0.34}" text-anchor="middle" font-family="-apple-system, sans-serif" font-size="${Math.max(9.5, r * 0.95)}" font-weight="800" fill="${m.textColor || (isB ? '#fffdf7' : '#1b1f1d')}">${escapeXml(m.label)}</text>`);
    }
  }

  // Optional dashed ring on played move
  if (highlightPlayedXY) {
    const [hx, hy] = highlightPlayedXY;
    if (hx >= crop.x1 && hx <= crop.x2 && hy >= crop.y1 && hy <= crop.y2) {
      parts.push(`<circle cx="${px(hx)}" cy="${py(hy)}" r="${r * 1.16}" fill="none" stroke="#c0483e" stroke-width="2" stroke-dasharray="3,2"/>`);
    }
  }

  const totalH = padTop + cell * 0.35 + gridH + padBottom + cell * 0.65;
  return { svg: parts.join('\n'), height: totalH };
}

function escapeXml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

/**
 * Generates a side-by-side comparison SVG for a key moment:
 * Left = Played move + KataGo's refutation (red tint on lost areas)
 * Right = KataGo's wiser continuation (green tint on saved/gained areas)
 */
export function renderComparisonSvg(boardBefore, fact, { panelWidth = 410 } = {}) {
  const size = boardBefore.size;
  const focusPts = [];
  if (fact.played.xy) focusPts.push(fact.played.xy);
  if (fact.best.xy) focusPts.push(fact.best.xy);
  for (const s of (fact.played.refutationSteps || []).slice(0, 4)) {
    const xy = gtpToXY(s.gtp, size);
    if (xy) focusPts.push(xy);
  }
  for (const s of (fact.best.steps || []).slice(0, 5)) {
    const xy = gtpToXY(s.gtp, size);
    if (xy) focusPts.push(xy);
  }

  const forceFull = Boolean(fact.played.xy && fact.best.xy && chebyshev(fact.played.xy, fact.best.xy) >= 9);
  const crop = computeCrop(size, focusPts, forceFull);

  const lossCells = (fact.ownershipClusters || [])
    .filter(c => c.kind === 'loss')
    .flatMap(c => c.cells || []);
  const gainCells = lossCells.map(([x, y, d]) => [x, y, -Math.abs(d)]); // Negative renders green

  const moverShort = fact.mover === 'White' ? 'W' : 'B';
  const playedOverlays = [];
  if (fact.played.xy) {
    playedOverlays.push({ xy: fact.played.xy, color: moverShort, label: '×', ringColor: '#c0483e', textColor: '#f6a29a' });
  }
  (fact.played.refutationSteps || []).slice(0, 5).forEach((s, i) => {
    const xy = gtpToXY(s.gtp, size);
    if (xy) playedOverlays.push({ xy, color: s.color, label: String(i + 1) });
  });

  const bestOverlays = (fact.best.steps || []).slice(0, 6).map((s, i) => ({
    xy: gtpToXY(s.gtp, size),
    color: s.color,
    label: String(i + 1),
    ringColor: i === 0 ? '#1f7a53' : undefined,
  }));

  const left = renderSingleBoardSvg({
    board: boardBefore,
    crop,
    title: `Move ${fact.moveNum} Played: ${fact.mover} ${fact.played.gtp} (−${fact.scoreLoss} pts)`,
    subtitle: fact.played.refutationPv?.length ? `Refutation: ${fact.played.refutationPv.slice(0, 5).join(' → ')}` : 'Played continuation',
    overlayMoves: playedOverlays,
    shadingCells: lossCells,
    highlightPlayedXY: fact.played.xy,
    ox: 0,
    oy: 0,
    width: panelWidth,
  });

  const gap = 16;
  const right = renderSingleBoardSvg({
    board: boardBefore,
    crop,
    title: `Wiser Choice: ${fact.mover} ${fact.best.gtp}`,
    subtitle: fact.best.pv?.length ? `Best line: ${fact.best.pv.slice(0, 5).join(' → ')}` : 'KataGo top continuation',
    overlayMoves: bestOverlays,
    shadingCells: gainCells,
    ox: panelWidth + gap,
    oy: 0,
    width: panelWidth,
  });

  const totalW = panelWidth * 2 + gap;
  const totalH = Math.ceil(Math.max(left.height, right.height) + 10);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}">
  <rect width="${totalW}" height="${totalH}" rx="12" fill="#fbfaf6" stroke="#dedbd2" stroke-width="1"/>
  ${left.svg}
  ${right.svg}
</svg>`;
}
