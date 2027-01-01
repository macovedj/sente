// Kaya-wood HTML5 Canvas Goban renderer for GoTogether Tsumego Studio
import { COLS_HUMAN } from './tsumego-engine.js';

export class TsumegoBoard {
  constructor(canvas, onIntersectClick) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onIntersectClick = onIntersectClick;
    this.hoverXY = null;
    this.state = null;
    this.layout = null;

    this._onMove = (e) => {
      const xy = this._eventToXY(e);
      if (!xy && !this.hoverXY) return;
      if (xy && this.hoverXY && xy[0] === this.hoverXY[0] && xy[1] === this.hoverXY[1]) return;
      this.hoverXY = xy;
      this.draw();
    };
    this._onLeave = () => {
      if (this.hoverXY) { this.hoverXY = null; this.draw(); }
    };
    this._onClick = (e) => {
      const xy = this._eventToXY(e);
      if (xy && this.onIntersectClick) this.onIntersectClick(xy[0], xy[1]);
    };

    canvas.addEventListener('mousemove', this._onMove);
    canvas.addEventListener('mouseleave', this._onLeave);
    canvas.addEventListener('click', this._onClick);

    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(() => this.draw());
      this._ro.observe(canvas);
    }
  }

  destroy() {
    this.canvas.removeEventListener('mousemove', this._onMove);
    this.canvas.removeEventListener('mouseleave', this._onLeave);
    this.canvas.removeEventListener('click', this._onClick);
    this._ro?.disconnect();
  }

  setState(state) {
    this.state = state;
    this.draw();
  }

  _eventToXY(e) {
    if (!this.layout || !this.state) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const px = (e.clientX - rect.left) * (this.canvas.width / rect.width);
    const py = (e.clientY - rect.top) * (this.canvas.height / rect.height);
    const { x1, y1, x2, y2, cell, ox, oy } = this.layout;
    const gx = Math.round((px - ox) / cell) + x1;
    const gy = Math.round((py - oy) / cell) + y1;
    if (gx < x1 || gx > x2 || gy < y1 || gy > y2) return null;
    return [gx, gy];
  }

  _computeBounds(st) {
    const size = st.size || 19;
    if (st.fullBoard || size <= 9) return { x1: 0, y1: 0, x2: size - 1, y2: size - 1 };
    if (st.cropBounds) return st.cropBounds;

    let minX = size - 1, maxX = 0, minY = size - 1, maxY = 0;
    let count = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (st.board.get(x, y) !== 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          count++;
        }
      }
    }
    for (const [x, y] of st.focusPoints || []) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      count++;
    }
    if (!count) return { x1: 0, y1: 0, x2: size - 1, y2: size - 1 };

    let x1 = Math.max(0, minX - 2);
    let x2 = Math.min(size - 1, maxX + 2);
    let y1 = Math.max(0, minY - 2);
    let y2 = Math.min(size - 1, maxY + 2);
    if (x1 <= 2) x1 = 0;
    if (x2 >= size - 3) x2 = size - 1;
    if (y1 <= 2) y1 = 0;
    if (y2 >= size - 3) y2 = size - 1;

    const target = Math.max(9, Math.min(size, Math.max(x2 - x1 + 1, y2 - y1 + 1)));
    while (x2 - x1 + 1 < target) {
      if (x1 > 0 && x2 === size - 1) x1--;
      else if (x2 < size - 1 && x1 === 0) x2++;
      else {
        if (x1 > 0) x1--;
        if (x2 - x1 + 1 < target && x2 < size - 1) x2++;
      }
    }
    while (y2 - y1 + 1 < target) {
      if (y1 > 0 && y2 === size - 1) y1--;
      else if (y2 < size - 1 && y1 === 0) y2++;
      else {
        if (y1 > 0) y1--;
        if (y2 - y1 + 1 < target && y2 < size - 1) y2++;
      }
    }
    return { x1, y1, x2, y2 };
  }

  _starPoints(size) {
    if (size === 19) {
      const pts = [];
      for (const y of [3, 9, 15]) for (const x of [3, 9, 15]) pts.push([x, y]);
      return pts;
    }
    if (size === 13) return [[3, 3], [9, 3], [6, 6], [3, 9], [9, 9]];
    if (size === 9) return [[2, 2], [6, 2], [4, 4], [2, 6], [6, 6]];
    return [];
  }

  draw() {
    const st = this.state;
    if (!st) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const cssSize = Math.max(260, Math.round(rect.width || 520));
    const dim = Math.round(cssSize * dpr);
    if (this.canvas.width !== dim || this.canvas.height !== dim) {
      this.canvas.width = dim;
      this.canvas.height = dim;
    }

    const ctx = this.ctx;
    const size = st.size || 19;
    const { x1, y1, x2, y2 } = this._computeBounds(st);
    const cols = x2 - x1 + 1;
    const rows = y2 - y1 + 1;
    const pad = dim * 0.092;
    const usable = dim - pad * 2;
    const cell = usable / Math.max(cols - 1, rows - 1, 1);
    const ox = (dim - (cols - 1) * cell) / 2;
    const oy = (dim - (rows - 1) * cell) / 2;
    this.layout = { x1, y1, x2, y2, cell, ox, oy };

    // Kaya wood matching GoTogether's warm board palette
    const grad = ctx.createLinearGradient(0, 0, dim, dim);
    grad.addColorStop(0, '#ecc086');
    grad.addColorStop(0.5, '#e4b375');
    grad.addColorStop(1, '#d8a263');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, dim, dim);

    ctx.save();
    ctx.strokeStyle = 'rgba(128, 78, 26, 0.065)';
    ctx.lineWidth = 1 * dpr;
    for (let i = 0; i < dim; i += 8 * dpr) {
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(dim, i + Math.sin(i * 0.018) * 3 * dpr);
      ctx.stroke();
    }
    ctx.restore();

    if (st.shadingCells && st.shadingCells.length) {
      ctx.save();
      for (const [sx, sy, d] of st.shadingCells) {
        if (sx < x1 || sx > x2 || sy < y1 || sy > y2) continue;
        const px = ox + (sx - x1) * cell;
        const py = oy + (sy - y1) * cell;
        const alpha = Math.min(0.42, Math.abs(d) * 0.28);
        ctx.fillStyle = d > 0 ? `rgba(192, 72, 62, ${alpha.toFixed(2)})` : `rgba(31, 122, 83, ${alpha.toFixed(2)})`;
        ctx.fillRect(px - cell * 0.48, py - cell * 0.48, cell * 0.96, cell * 0.96);
      }
      ctx.restore();
    }

    if (st.zoneBox) {
      const [zx1, zy1, zx2, zy2] = st.zoneBox;
      const rx1 = ox + (Math.max(x1, zx1) - x1) * cell - cell * 0.55;
      const ry1 = oy + (Math.max(y1, zy1) - y1) * cell - cell * 0.55;
      const rx2 = ox + (Math.min(x2, zx2) - x1) * cell + cell * 0.55;
      const ry2 = oy + (Math.min(y2, zy2) - y1) * cell + cell * 0.55;
      ctx.save();
      ctx.fillStyle = 'rgba(28, 22, 16, 0.22)';
      ctx.fillRect(0, 0, dim, ry1);
      ctx.fillRect(0, ry2, dim, dim - ry2);
      ctx.fillRect(0, ry1, rx1, ry2 - ry1);
      ctx.fillRect(rx2, ry1, dim - rx2, ry2 - ry1);
      ctx.strokeStyle = 'rgba(255, 250, 238, 0.8)';
      ctx.lineWidth = 2 * dpr;
      ctx.setLineDash([6 * dpr, 4 * dpr]);
      ctx.strokeRect(rx1, ry1, rx2 - rx1, ry2 - ry1);
      ctx.restore();
    }

    // Grid lines
    ctx.strokeStyle = 'rgba(82, 53, 25, 0.85)';
    for (let gx = x1; gx <= x2; gx++) {
      const px = ox + (gx - x1) * cell;
      const isEdge = gx === 0 || gx === size - 1;
      ctx.lineWidth = (isEdge ? 1.9 : 1.0) * dpr;
      const topY = oy + (y1 === 0 ? 0 : -cell * 0.35);
      const botY = oy + (rows - 1) * cell + (y2 === size - 1 ? 0 : cell * 0.35);
      ctx.beginPath();
      ctx.moveTo(px, topY);
      ctx.lineTo(px, botY);
      ctx.stroke();
    }
    for (let gy = y1; gy <= y2; gy++) {
      const py = oy + (gy - y1) * cell;
      const isEdge = gy === 0 || gy === size - 1;
      ctx.lineWidth = (isEdge ? 1.9 : 1.0) * dpr;
      const leftX = ox + (x1 === 0 ? 0 : -cell * 0.35);
      const rightX = ox + (cols - 1) * cell + (x2 === size - 1 ? 0 : cell * 0.35);
      ctx.beginPath();
      ctx.moveTo(leftX, py);
      ctx.lineTo(rightX, py);
      ctx.stroke();
    }

    // Hoshi star points
    ctx.fillStyle = '#523519';
    const starR = Math.max(2.3 * dpr, cell * 0.1);
    for (const [sx, sy] of this._starPoints(size)) {
      if (sx >= x1 && sx <= x2 && sy >= y1 && sy <= y2) {
        ctx.beginPath();
        ctx.arc(ox + (sx - x1) * cell, oy + (sy - y1) * cell, starR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Coordinates
    ctx.fillStyle = 'rgba(88, 62, 37, 0.82)';
    ctx.font = `650 ${Math.max(9 * dpr, Math.min(11.5 * dpr, cell * 0.28))}px "Space Grotesk Variable", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const labelOffset = Math.min(cell * 0.66, pad * 0.72);
    for (let gx = x1; gx <= x2; gx++) {
      const px = ox + (gx - x1) * cell;
      const lbl = COLS_HUMAN[gx] || '';
      if (y1 === 0) ctx.fillText(lbl, px, oy - labelOffset);
      if (y2 === size - 1) ctx.fillText(lbl, px, oy + (rows - 1) * cell + labelOffset);
    }
    for (let gy = y1; gy <= y2; gy++) {
      const py = oy + (gy - y1) * cell;
      const lbl = String(size - gy);
      if (x1 === 0) ctx.fillText(lbl, ox - labelOffset, py);
      if (x2 === size - 1) ctx.fillText(lbl, ox + (cols - 1) * cell + labelOffset, py);
    }

    // Hint glow
    if (st.hintXY) {
      const [hx, hy] = st.hintXY;
      if (hx >= x1 && hx <= x2 && hy >= y1 && hy <= y2) {
        const px = ox + (hx - x1) * cell;
        const py = oy + (hy - y1) * cell;
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, cell * (st.hintExact ? 0.36 : 1.15), 0, Math.PI * 2);
        ctx.fillStyle = st.hintExact ? 'rgba(37, 79, 74, 0.34)' : 'rgba(191, 114, 24, 0.22)';
        ctx.fill();
        ctx.strokeStyle = st.hintExact ? '#254f4a' : '#a85f14';
        ctx.lineWidth = 2.4 * dpr;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Stones
    const stoneR = cell * 0.465;
    for (let gy = y1; gy <= y2; gy++) {
      for (let gx = x1; gx <= x2; gx++) {
        const c = st.board.get(gx, gy);
        if (c === 0) continue;
        this._drawStone(ctx, ox + (gx - x1) * cell, oy + (gy - y1) * cell, stoneR, c, 1.0, dpr);
      }
    }

    // Hover preview
    if (st.interactive && this.hoverXY) {
      const [hx, hy] = this.hoverXY;
      if (st.board.get(hx, hy) === 0) {
        this._drawStone(ctx, ox + (hx - x1) * cell, oy + (hy - y1) * cell, stoneR, st.nextColor, 0.48, dpr);
      }
    }

    // Move numbers
    if (st.moveNumbers) {
      for (const item of st.moveNumbers) {
        const [mx, my] = item.xy;
        if (mx < x1 || mx > x2 || my < y1 || my > y2) continue;
        const c = st.board.get(mx, my);
        if (c === 0) continue;
        const px = ox + (mx - x1) * cell;
        const py = oy + (my - y1) * cell;
        ctx.fillStyle = c === 1 ? '#f7f5ef' : '#1b1d1c';
        ctx.font = `700 ${Math.max(10 * dpr, cell * 0.4)}px "Space Grotesk Variable", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(item.num), px, py + 0.5 * dpr);
      }
    }

    // Last move ring
    if (st.lastMoveXY) {
      const [lx, ly] = st.lastMoveXY;
      if (lx >= x1 && lx <= x2 && ly >= y1 && ly <= y2) {
        const c = st.board.get(lx, ly);
        if (c !== 0) {
          ctx.strokeStyle = c === 1 ? '#8fc7ab' : '#254f4a';
          ctx.lineWidth = 2 * dpr;
          ctx.beginPath();
          ctx.arc(ox + (lx - x1) * cell, oy + (ly - y1) * cell, stoneR * 0.48, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // Special markers (actual played move, opponent previous move)
    for (const mk of st.markers || []) {
      const [mx, my] = mk.xy;
      if (mx < x1 || mx > x2 || my < y1 || my > y2) continue;
      const px = ox + (mx - x1) * cell;
      const py = oy + (my - y1) * cell;
      ctx.save();
      if (mk.kind === 'actual') {
        ctx.beginPath();
        ctx.arc(px, py, stoneR * 0.54, 0, Math.PI * 2);
        ctx.fillStyle = mk.color || '#c0483e';
        ctx.fill();
        ctx.strokeStyle = '#fffefa';
        ctx.lineWidth = 1.6 * dpr;
        ctx.stroke();
        ctx.fillStyle = '#fffefa';
        ctx.font = `800 ${Math.max(8.5 * dpr, cell * 0.31)}px "Plus Jakarta Sans Variable", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(mk.label || 'You', px, py + 0.5 * dpr);
      } else if (mk.kind === 'prev') {
        ctx.strokeStyle = '#c0483e';
        ctx.lineWidth = 2.2 * dpr;
        ctx.strokeRect(px - stoneR * 0.34, py - stoneR * 0.34, stoneR * 0.68, stoneR * 0.68);
      } else if (mk.kind === 'joseki') {
        const r = stoneR * 0.68;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fillStyle = mk.color || '#1f7a53';
        ctx.globalAlpha = mk.alpha ?? 0.9;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#fffefa';
        ctx.lineWidth = 1.6 * dpr;
        ctx.stroke();
        if (mk.label) {
          ctx.fillStyle = '#fffefa';
          ctx.font = `800 ${Math.max(9.5 * dpr, cell * 0.34)}px "Space Grotesk Variable", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(mk.label, px, py + 0.5 * dpr);
        }
      } else if (mk.kind === 'ring') {
        ctx.beginPath();
        ctx.arc(px, py, stoneR * (mk.scale ?? 0.72), 0, Math.PI * 2);
        if (mk.dashed) ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.strokeStyle = mk.color || '#1f7a53';
        ctx.lineWidth = 2.4 * dpr;
        ctx.stroke();
        if (mk.label) {
          ctx.setLineDash([]);
          ctx.fillStyle = mk.color || '#1f7a53';
          ctx.font = `800 ${Math.max(9.5 * dpr, cell * 0.34)}px "Space Grotesk Variable", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(mk.label, px, py + 0.5 * dpr);
        }
      } else if (mk.kind === 'label') {
        const c = st.board.get(mx, my);
        if (c === 0) {
          ctx.beginPath();
          ctx.arc(px, py, stoneR * 0.52, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(232, 183, 119, 0.92)';
          ctx.fill();
        }
        ctx.fillStyle = c === 1 ? '#f7f5ef' : '#2d2113';
        ctx.font = `800 ${Math.max(10 * dpr, cell * 0.38)}px "Space Grotesk Variable", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(mk.label || '', px, py + 0.5 * dpr);
      }
      ctx.restore();
    }
  }

  _drawStone(ctx, px, py, r, color, alpha, dpr) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(px + 1.3 * dpr, py + 1.8 * dpr, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(54, 34, 22, 0.34)';
    ctx.fill();

    const g = ctx.createRadialGradient(px - r * 0.32, py - r * 0.32, r * 0.08, px, py, r);
    if (color === 1) {
      g.addColorStop(0, '#555659');
      g.addColorStop(0.45, '#242629');
      g.addColorStop(1, '#111214');
    } else {
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.55, '#faf8ef');
      g.addColorStop(1, '#d8d2c2');
    }
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fillStyle = g;
    ctx.fill();
    if (color === 2) {
      ctx.strokeStyle = 'rgba(120, 108, 86, 0.38)';
      ctx.lineWidth = 0.8 * dpr;
      ctx.stroke();
    }
    ctx.restore();
  }
}
