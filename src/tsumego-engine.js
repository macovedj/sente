// Pure Go rules, SGF mainline parser, coordinate symmetries, and interactive tsumego solver

export const COLS_HUMAN = 'ABCDEFGHJKLMNOPQRST';

export function ptToXY(pt) {
  if (!pt || pt.length !== 2) return null;
  const x = pt.charCodeAt(0) - 97;
  const y = pt.charCodeAt(1) - 97;
  if (x < 0 || y < 0 || x >= 19 || y >= 19) return null;
  return [x, y];
}

export function xyToPt(x, y) {
  return String.fromCharCode(97 + x) + String.fromCharCode(97 + y);
}

export function xyToHuman(x, y, size = 19) {
  if (x < 0 || y < 0) return 'Pass';
  return `${COLS_HUMAN[x] || '?'}${size - y}`;
}

export function transformXY(x, y, sym, size = 19) {
  let tx = x;
  let ty = y;
  if (sym & 4) { const t = tx; tx = ty; ty = t; }
  const r = sym & 3;
  if (r === 1) { const t = tx; tx = size - 1 - ty; ty = t; }
  else if (r === 2) { tx = size - 1 - tx; ty = size - 1 - ty; }
  else if (r === 3) { const t = tx; tx = ty; ty = size - 1 - t; }
  return [tx, ty];
}

export function invTransformXY(x, y, sym, size = 19) {
  let tx = x;
  let ty = y;
  const r = sym & 3;
  if (r === 1) { const t = tx; tx = ty; ty = size - 1 - t; }
  else if (r === 2) { tx = size - 1 - tx; ty = size - 1 - ty; }
  else if (r === 3) { const t = tx; tx = size - 1 - ty; ty = t; }
  if (sym & 4) { const t = tx; tx = ty; ty = t; }
  return [tx, ty];
}

let audioCtx = null;
export function playStoneSound(type = 'move') {
  if (typeof window === 'undefined') return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    if (type === 'ok') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.12);
      gain.gain.setValueAtTime(0.07, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    } else if (type === 'fail') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(140, now + 0.16);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    } else {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(340 + Math.random() * 60, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.045);
      gain.gain.setValueAtTime(0.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    }
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.26);
  } catch { /* ignore audio restrictions */ }
}

export class GoRules {
  constructor(size = 19) {
    this.size = size;
    this.grid = new Int8Array(size * size);
  }

  clone() {
    const g = new GoRules(this.size);
    g.grid.set(this.grid);
    return g;
  }

  get(x, y) {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return -1;
    return this.grid[y * this.size + x];
  }

  set(x, y, c) {
    if (x >= 0 && y >= 0 && x < this.size && y < this.size) {
      this.grid[y * this.size + x] = c;
    }
  }

  neighbors(x, y) {
    const res = [];
    if (x > 0) res.push([x - 1, y]);
    if (x + 1 < this.size) res.push([x + 1, y]);
    if (y > 0) res.push([x, y - 1]);
    if (y + 1 < this.size) res.push([x, y + 1]);
    return res;
  }

  groupInfo(sx, sy) {
    const c = this.get(sx, sy);
    if (c <= 0) return { stones: [], liberties: 0 };
    const n = this.size;
    const visited = new Uint8Array(n * n);
    const libSeen = new Uint8Array(n * n);
    const start = sy * n + sx;
    visited[start] = 1;
    const stack = [start];
    const stones = [];
    let liberties = 0;
    while (stack.length) {
      const cur = stack.pop();
      const x = cur % n;
      const y = (cur - x) / n;
      stones.push([x, y]);
      if (x > 0) {
        const ni = cur - 1;
        const v = this.grid[ni];
        if (v === 0) { if (!libSeen[ni]) { libSeen[ni] = 1; liberties++; } }
        else if (v === c && !visited[ni]) { visited[ni] = 1; stack.push(ni); }
      }
      if (x + 1 < n) {
        const ni = cur + 1;
        const v = this.grid[ni];
        if (v === 0) { if (!libSeen[ni]) { libSeen[ni] = 1; liberties++; } }
        else if (v === c && !visited[ni]) { visited[ni] = 1; stack.push(ni); }
      }
      if (y > 0) {
        const ni = cur - n;
        const v = this.grid[ni];
        if (v === 0) { if (!libSeen[ni]) { libSeen[ni] = 1; liberties++; } }
        else if (v === c && !visited[ni]) { visited[ni] = 1; stack.push(ni); }
      }
      if (y + 1 < n) {
        const ni = cur + n;
        const v = this.grid[ni];
        if (v === 0) { if (!libSeen[ni]) { libSeen[ni] = 1; liberties++; } }
        else if (v === c && !visited[ni]) { visited[ni] = 1; stack.push(ni); }
      }
    }
    return { stones, liberties };
  }

  isLegal(x, y, color) {
    if (this.get(x, y) !== 0) return false;
    const opp = 3 - color;
    for (const [nx, ny] of this.neighbors(x, y)) {
      if (this.get(nx, ny) === 0) return true;
    }
    this.set(x, y, color);
    let legal = false;
    for (const [nx, ny] of this.neighbors(x, y)) {
      if (this.get(nx, ny) === opp && this.groupInfo(nx, ny).liberties === 0) {
        legal = true;
        break;
      }
    }
    if (!legal) legal = this.groupInfo(x, y).liberties > 0;
    this.set(x, y, 0);
    return legal;
  }

  play(x, y, color) {
    if (this.get(x, y) !== 0) return { ok: false, captured: [] };
    const opp = 3 - color;
    this.set(x, y, color);
    const captured = [];
    for (const [nx, ny] of this.neighbors(x, y)) {
      if (this.get(nx, ny) === opp) {
        const info = this.groupInfo(nx, ny);
        if (info.liberties === 0) {
          for (const [cx, cy] of info.stones) {
            this.set(cx, cy, 0);
            captured.push([cx, cy]);
          }
        }
      }
    }
    const own = this.groupInfo(x, y);
    if (own.liberties === 0) {
      this.set(x, y, 0);
      return { ok: false, captured: [] };
    }
    return { ok: true, captured };
  }
}

export function parseSgfMainline(sgfText, size = 19) {
  const ab = [];
  const aw = [];
  const firstMove = sgfText.search(/;[BW]\[/);
  const header = firstMove >= 0 ? sgfText.slice(0, firstMove) : sgfText;
  for (const m of header.matchAll(/AB((?:\[[a-s]{2}\])+)/g)) {
    for (const c of m[1].matchAll(/\[([a-s]{2})\]/g)) {
      const xy = ptToXY(c[1]);
      if (xy) ab.push(xy);
    }
  }
  for (const m of header.matchAll(/AW((?:\[[a-s]{2}\])+)/g)) {
    for (const c of m[1].matchAll(/\[([a-s]{2})\]/g)) {
      const xy = ptToXY(c[1]);
      if (xy) aw.push(xy);
    }
  }

  // Strip comments C[...] safely so brackets inside comments never break parsing
  const cleaned = sgfText.replace(/C\[(?:\\.|[^\]])*\]/g, '');
  const moves = [];
  let depth = 0;
  let i = 0;
  const L = cleaned.length;
  const branchTaken = new Map();

  while (i < L) {
    const ch = cleaned[i];
    if (ch === '(') {
      if (branchTaken.get(depth)) {
        let skip = 1;
        i++;
        while (i < L && skip > 0) {
          const c = cleaned[i];
          if (c === '(') skip++;
          else if (c === ')') skip--;
          else if (c === '[') {
            i++;
            while (i < L && cleaned[i] !== ']') {
              if (cleaned[i] === '\\') i++;
              i++;
            }
          }
          i++;
        }
        continue;
      }
      branchTaken.set(depth, true);
      depth++;
      branchTaken.set(depth, false);
      i++;
    } else if (ch === ')') {
      depth--;
      i++;
    } else if (ch === ';') {
      let j = i + 1;
      while (j < L && cleaned[j] !== ';' && cleaned[j] !== '(' && cleaned[j] !== ')') {
        if (cleaned[j] === '[') {
          j++;
          while (j < L && cleaned[j] !== ']') {
            if (cleaned[j] === '\\') j++;
            j++;
          }
        }
        j++;
      }
      const nodeStr = cleaned.slice(i + 1, j);
      const m = nodeStr.match(/(?:^|[^A-Z])([BW])\[([a-z]{0,2})\]/);
      if (m) {
        const col = m[1];
        const coord = m[2];
        if (coord.length === 2 && coord !== 'tt') {
          const xy = ptToXY(coord);
          if (xy && xy[0] < size && xy[1] < size) moves.push([col, xy[0], xy[1]]);
        } else {
          moves.push([col, -1, -1]);
        }
      }
      i = j;
    } else {
      i++;
    }
  }
  return { ab, aw, moves };
}

export class TsumegoSession {
  constructor(problem, opts = {}) {
    this.problem = problem;
    this.andata = opts.andata || problem.andata || null;
    this.size = problem.lu || 19;
    this.sym = opts.sym ?? 0;
    this.dx = opts.dx ?? 0;
    this.dy = opts.dy ?? 0;
    this.colorSwapped = Boolean(opts.colorSwapped);
    this.fullBoard = Boolean(opts.fullBoard);
    this.gameContext = opts.gameContext || null;
    this.showGameContext = Boolean(opts.showGameContext);
    this.showActualMove = Boolean(opts.showActualMove);
    this.onFinish = opts.onFinish || null;
    this.soundEnabled = opts.soundEnabled ?? true;

    this.hintLevel = 0;
    this.startedAt = Date.now();
    this.recorded = false;
    this.reset();
  }

  get firstColor() {
    const base = this.problem.blackfirst ? 1 : 2;
    return this.colorSwapped ? 3 - base : base;
  }

  toDisplay(pt) {
    const xy = ptToXY(pt);
    if (!xy) return null;
    const [tx, ty] = transformXY(xy[0], xy[1], this.sym, this.size);
    const nx = tx + this.dx;
    const ny = ty + this.dy;
    if (nx < 0 || ny < 0 || nx >= this.size || ny >= this.size) return null;
    return [nx, ny];
  }

  toCanonicalPt(gx, gy) {
    const rx = gx - this.dx;
    const ry = gy - this.dy;
    if (rx < 0 || ry < 0 || rx >= this.size || ry >= this.size) return null;
    const [cx, cy] = invTransformXY(rx, ry, this.sym, this.size);
    return xyToPt(cx, cy);
  }

  reset() {
    this.board = new GoRules(this.size);
    if (this.showGameContext && this.gameContext) {
      for (const pt of this.gameContext.game_B || []) {
        const xy = ptToXY(pt);
        if (xy) this.board.set(xy[0], xy[1], 1);
      }
      for (const pt of this.gameContext.game_W || []) {
        const xy = ptToXY(pt);
        if (xy) this.board.set(xy[0], xy[1], 2);
      }
    } else {
      for (const pt of this.problem.B || []) {
        const xy = this.toDisplay(pt);
        if (xy) this.board.set(xy[0], xy[1], this.colorSwapped ? 2 : 1);
      }
      for (const pt of this.problem.W || []) {
        const xy = this.toDisplay(pt);
        if (xy) this.board.set(xy[0], xy[1], this.colorSwapped ? 1 : 2);
      }
    }
    this.nodeId = '0';
    this.movesPlayed = [];
    this.status = 'playing';
    this.statusMsg = `${this.firstColor === 1 ? 'Black' : 'White'} to play — find the vital point.`;
    this.nextColor = this.firstColor;
    this.hintLevel = 0;
    this.startedAt = Date.now();
  }

  _getNode(id) {
    return this.andata?.[String(id)] || null;
  }

  playUserMove(gx, gy) {
    if (this.status !== 'playing') return false;
    const res = this.board.play(gx, gy, this.nextColor);
    if (!res.ok) return false;

    const pt = this.toCanonicalPt(gx, gy);
    this.movesPlayed.push({ xy: [gx, gy], color: this.nextColor, num: this.movesPlayed.length + 1 });
    if (this.soundEnabled) playStoneSound('move');

    const curNode = this._getNode(this.nodeId);
    const subs = curNode ? curNode.subs || [] : [];

    let matched = null;
    let matchedId = null;
    for (const sid of subs) {
      const child = this._getNode(sid);
      if (child && child.pt === pt) {
        matched = child;
        matchedId = String(sid);
        break;
      }
    }

    if (!curNode && this.problem.best_line?.length > 0) {
      const idx = this.movesPlayed.length - 1;
      if (this.problem.best_line[idx] === pt) {
        this.nextColor = 3 - this.nextColor;
        if (idx + 1 >= this.problem.best_line.length) {
          return this._finish('ok', 'Correct! You solved the problem.');
        }
        const oppXY = this.toDisplay(this.problem.best_line[idx + 1]);
        if (oppXY) {
          this.board.play(oppXY[0], oppXY[1], this.nextColor);
          this.movesPlayed.push({ xy: oppXY, color: this.nextColor, num: this.movesPlayed.length + 1 });
          this.nextColor = 3 - this.nextColor;
        }
        return true;
      }
      return this._finish('fail', 'Off the solution path. Click Retry or view the solution.');
    }

    if (!matched) {
      return this._finish('fail', 'Not the vital point — off-tree move. Click Retry to try again.');
    }

    this.nodeId = matchedId;
    this.nextColor = 3 - this.nextColor;

    const nextSubs = matched.subs || [];
    if (nextSubs.length === 0) {
      if (matched.o === 1) return this._finish('ok', 'Correct! Textbook solution.');
      if (matched.c === 1) return this._finish('variation', 'Acceptable variation / ko — try finding the main line too.');
      return this._finish('fail', 'Refuted — that fails against best defense.');
    }

    const childNodes = nextSubs
      .map(id => ({ id: String(id), node: this._getNode(id) }))
      .filter(x => x.node && x.node.pt);

    let reply = null;
    if (matched.o === 1) {
      const okReplies = childNodes.filter(x => x.node.o === 1);
      reply = okReplies.length ? okReplies[Math.floor(Math.random() * okReplies.length)] : childNodes[0];
    } else if (matched.f === 1) {
      const failReplies = childNodes.filter(x => x.node.f === 1);
      reply = failReplies.length ? failReplies[0] : childNodes[0];
    } else {
      reply = childNodes[0];
    }

    if (reply) {
      const rxy = this.toDisplay(reply.node.pt);
      if (rxy) {
        this.board.play(rxy[0], rxy[1], this.nextColor);
        this.movesPlayed.push({ xy: rxy, color: this.nextColor, num: this.movesPlayed.length + 1 });
        this.nodeId = reply.id;
        this.nextColor = 3 - this.nextColor;

        const afterSubs = reply.node.subs || [];
        if (afterSubs.length === 0) {
          if (reply.node.o === 1) return this._finish('ok', 'Correct! You solved it cleanly.');
          if (reply.node.c === 1) return this._finish('variation', 'Variation / ko reached.');
          return this._finish('fail', 'Refuted — opponent punishes that sequence.');
        }
      }
    }
    return true;
  }

  _finish(status, msg) {
    this.status = status;
    this.statusMsg = msg;
    if (status === 'ok' && this.soundEnabled) playStoneSound('ok');
    if (status === 'fail' && this.soundEnabled) playStoneSound('fail');
    if (!this.recorded && (status === 'ok' || status === 'fail')) {
      this.recorded = true;
      if (this.onFinish) {
        this.onFinish(this.problem.id, status === 'ok' ? 'ok' : 'fail', Date.now() - this.startedAt);
      }
    }
    return true;
  }

  showSolution() {
    this.reset();
    this.status = 'showing_solution';
    let col = this.firstColor;
    for (const pt of this.problem.best_line || []) {
      const xy = this.toDisplay(pt);
      if (!xy) break;
      const r = this.board.play(xy[0], xy[1], col);
      if (!r.ok) break;
      this.movesPlayed.push({ xy, color: col, num: this.movesPlayed.length + 1 });
      col = 3 - col;
    }
    const firstXY = this.toDisplay(this.problem.best_line?.[0]);
    const h = firstXY ? xyToHuman(firstXY[0], firstXY[1], this.size) : '';
    this.statusMsg = `Main line solution (${this.problem.best_line.length} moves, starting at ${h}).`;
  }

  triggerHint() {
    this.hintLevel = Math.min(2, this.hintLevel + 1);
  }

  toRenderState() {
    const sol0 = this.toDisplay(this.problem.best_line?.[0]);
    const focusPoints = [];
    for (const pt of this.problem.B || []) { const xy = this.toDisplay(pt); if (xy) focusPoints.push(xy); }
    for (const pt of this.problem.W || []) { const xy = this.toDisplay(pt); if (xy) focusPoints.push(xy); }
    if (sol0) focusPoints.push(sol0);

    const markers = [];
    if (this.gameContext && this.showGameContext && this.gameContext.prev_pt) {
      const pxy = ptToXY(this.gameContext.prev_pt);
      if (pxy) markers.push({ kind: 'prev', xy: pxy });
    }
    if (this.gameContext && (this.showActualMove || this.status !== 'playing') && this.gameContext.actual_pt) {
      const axy = ptToXY(this.gameContext.actual_pt);
      if (axy) {
        const isCorrect = this.gameContext.outcome_tag === 'PLAYED_CORRECT';
        markers.push({
          kind: 'actual',
          xy: axy,
          color: isCorrect ? '#2f855a' : '#c0483e',
          label: 'You',
        });
      }
    }

    let hintXY = null;
    if (this.hintLevel > 0 && sol0 && this.status === 'playing') {
      hintXY = sol0;
    }

    return {
      size: this.size,
      board: this.board,
      fullBoard: this.fullBoard || this.showGameContext,
      focusPoints,
      zoneBox: this.showGameContext && this.gameContext ? this.gameContext.bbox : null,
      interactive: this.status === 'playing',
      nextColor: this.nextColor,
      moveNumbers: this.movesPlayed,
      lastMoveXY: this.movesPlayed.length ? this.movesPlayed[this.movesPlayed.length - 1].xy : null,
      hintXY,
      hintExact: this.hintLevel >= 2,
      markers,
    };
  }
}
