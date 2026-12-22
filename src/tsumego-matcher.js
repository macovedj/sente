// Fast symmetry- and color-invariant OGS game-to-tsumego matcher (zero-allocation 361-bit bitmasks)
import { GoRules, parseSgfMainline, ptToXY, xyToPt, xyToHuman, transformXY } from './tsumego-engine.js';

const N = 19;
const WORDS = 12; // 12 * 32 = 384 >= 361 bits

function popcnt32(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function setBit(arr, x, y) {
  const idx = y * N + x;
  arr[idx >>> 5] |= 1 << (idx & 31);
}

function clearBit(arr, x, y) {
  const idx = y * N + x;
  arr[idx >>> 5] &= ~(1 << (idx & 31));
}

function hasBit(arr, x, y) {
  const idx = y * N + x;
  return (arr[idx >>> 5] & (1 << (idx & 31))) !== 0;
}

function andPopcnt(a, b) {
  let c = 0;
  for (let i = 0; i < WORDS; i++) {
    const v = a[i] & b[i];
    if (v) c += popcnt32(v);
  }
  return c;
}

function intersects(a, b) {
  for (let i = 0; i < WORDS; i++) {
    if (a[i] & b[i]) return true;
  }
  return false;
}

function orInto(a, b, out) {
  for (let i = 0; i < WORDS; i++) out[i] = a[i] | b[i];
}

function andConflictPopcnt(bMe, oppMask, bOpp, meMask) {
  let c = 0;
  for (let i = 0; i < WORDS; i++) {
    const v = (bMe[i] & oppMask[i]) | (bOpp[i] & meMask[i]);
    if (v) c += popcnt32(v);
  }
  return c;
}

export function buildProblemIndex(problems) {
  const cornerByQuad = [[], [], [], []];
  const slideAnchorIndex = new Map();
  const stats = { corner: 0, side: 0, center: 0, skipped: 0 };

  for (let pIdx = 0; pIdx < problems.length; pIdx++) {
    const p = problems[pIdx];
    if (p.lu !== 19 || !p.best_line?.length) {
      stats.skipped++;
      continue;
    }
    const mePts = p.blackfirst ? p.B : p.W;
    const oppPts = p.blackfirst ? p.W : p.B;
    if (mePts.length < 2 || oppPts.length < 2 || mePts.length + oppPts.length < 5 || mePts.length + oppPts.length > 36) {
      stats.skipped++;
      continue;
    }

    const meXY = mePts.map(ptToXY).filter(Boolean);
    const oppXY = oppPts.map(ptToXY).filter(Boolean);
    const sol0XY = ptToXY(p.best_line[0]);
    if (!sol0XY) { stats.skipped++; continue; }
    const correctXY = (p.correct_first || []).map(ptToXY).filter(Boolean);
    const wrongXY = (p.wrong_first || []).map(ptToXY).filter(Boolean);

    let minX = 18, maxX = 0, minY = 18, maxY = 0;
    for (const [x, y] of [...meXY, ...oppXY, sol0XY]) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    const horizEdges = (minX <= 3 ? 1 : 0) + (maxX >= 15 ? 1 : 0);
    const vertEdges = (minY <= 3 ? 1 : 0) + (maxY >= 15 ? 1 : 0);
    let geom = 'center';
    if (horizEdges >= 1 && vertEdges >= 1) { geom = 'corner'; stats.corner++; }
    else if (horizEdges + vertEdges === 1) { geom = 'side'; stats.side++; }
    else stats.center++;

    const [sx0, sy0] = sol0XY;

    if (geom === 'corner') {
      const seenSig = new Set();
      for (let sym = 0; sym < 8; sym++) {
        const tMe = meXY.map(([x, y]) => transformXY(x, y, sym, N));
        const tOpp = oppXY.map(([x, y]) => transformXY(x, y, sym, N));
        const [tsx, tsy] = transformXY(sx0, sy0, sym, N);
        const sig = `${tMe.map(([x, y]) => y * N + x).sort((a, b) => a - b).join(',')}|${tOpp.map(([x, y]) => y * N + x).sort((a, b) => a - b).join(',')}|${tsy * N + tsx}`;
        if (seenSig.has(sig)) continue;
        seenSig.add(sig);

        const meMask = new Uint32Array(WORDS);
        const oppMask = new Uint32Array(WORDS);
        const coreMeMask = new Uint32Array(WORDS);
        const coreOppMask = new Uint32Array(WORDS);
        let coreMeCnt = 0;
        let coreOppCnt = 0;

        for (const [x, y] of tMe) {
          setBit(meMask, x, y);
          if (Math.max(Math.abs(x - tsx), Math.abs(y - tsy)) <= 3) {
            setBit(coreMeMask, x, y);
            coreMeCnt++;
          }
        }
        for (const [x, y] of tOpp) {
          setBit(oppMask, x, y);
          if (Math.max(Math.abs(x - tsx), Math.abs(y - tsy)) <= 3) {
            setBit(coreOppMask, x, y);
            coreOppCnt++;
          }
        }
        const coreTotal = coreMeCnt + coreOppCnt;
        if (coreTotal < 3) continue;

        let bx1 = tsx, bx2 = tsx, by1 = tsy, by2 = tsy;
        for (const [x, y] of tMe) {
          if (x < bx1) bx1 = x; if (x > bx2) bx2 = x;
          if (y < by1) by1 = y; if (y > by2) by2 = y;
        }
        for (const [x, y] of tOpp) {
          if (x < bx1) bx1 = x; if (x > bx2) bx2 = x;
          if (y < by1) by1 = y; if (y > by2) by2 = y;
        }

        const occ = new Uint32Array(WORDS);
        orInto(meMask, oppMask, occ);
        const bboxMask = new Uint32Array(WORDS);
        const tightEmptyMask = new Uint32Array(WORDS);
        const adjEmptyMask = new Uint32Array(WORDS);

        for (let yy = by1; yy <= by2; yy++) {
          for (let xx = bx1; xx <= bx2; xx++) {
            setBit(bboxMask, xx, yy);
            if (!hasBit(occ, xx, yy)) {
              const dManh = Math.abs(xx - tsx) + Math.abs(yy - tsy);
              const dCheb = Math.max(Math.abs(xx - tsx), Math.abs(yy - tsy));
              if (dManh === 1) {
                setBit(adjEmptyMask, xx, yy);
                setBit(tightEmptyMask, xx, yy);
              } else if (dCheb <= 2) {
                setBit(tightEmptyMask, xx, yy);
              }
            }
          }
        }

        const solIdx = tsy * N + tsx;
        const entry = {
          pIdx,
          sym,
          tsx,
          tsy,
          solWord: solIdx >>> 5,
          solBit: 1 << (solIdx & 31),
          meMask,
          oppMask,
          nMe: tMe.length,
          nOpp: tOpp.length,
          coreMeMask,
          coreOppMask,
          coreTotal,
          bboxMask,
          tightEmptyMask,
          adjEmptyMask,
          bbox: [bx1, by1, bx2, by2],
          tCorrect: correctXY.map(([x, y]) => transformXY(x, y, sym, N)),
          tWrong: wrongXY.map(([x, y]) => transformXY(x, y, sym, N)),
        };

        const qx = tsx < 9 ? 0 : 1;
        const qy = tsy < 9 ? 0 : 1;
        cornerByQuad[qy * 2 + qx].push(entry);
        if (tsx >= 7 && tsx <= 11) cornerByQuad[qy * 2 + (1 - qx)].push(entry);
        if (tsy >= 7 && tsy <= 11) cornerByQuad[(1 - qy) * 2 + qx].push(entry);
      }
    } else {
      const coreMeOrig = [...meXY].sort((a, b) => (Math.abs(a[0] - sx0) + Math.abs(a[1] - sy0)) - (Math.abs(b[0] - sx0) + Math.abs(b[1] - sy0))).slice(0, 3);
      const coreOppOrig = [...oppXY].sort((a, b) => (Math.abs(a[0] - sx0) + Math.abs(a[1] - sy0)) - (Math.abs(b[0] - sx0) + Math.abs(b[1] - sy0))).slice(0, 3);
      const pairs = [];
      for (const m of coreMeOrig) {
        for (const o of coreOppOrig) {
          const distMO = Math.abs(m[0] - o[0]) + Math.abs(m[1] - o[1]);
          if (distMO <= 3) {
            const distS = Math.abs(m[0] - sx0) + Math.abs(m[1] - sy0) + Math.abs(o[0] - sx0) + Math.abs(o[1] - sy0);
            pairs.push([distS + distMO, m, o]);
          }
        }
      }
      pairs.sort((a, b) => a[0] - b[0]);
      const topPairs = pairs.slice(0, 2);
      if (!topPairs.length) continue;

      const seenShapes = new Set();
      for (let sym = 0; sym < 8; sym++) {
        const tMe = meXY.map(([x, y]) => transformXY(x, y, sym, N));
        const tOpp = oppXY.map(([x, y]) => transformXY(x, y, sym, N));
        const tSol0 = transformXY(sx0, sy0, sym, N);
        let bx1 = tSol0[0], bx2 = tSol0[0], by1 = tSol0[1], by2 = tSol0[1];
        for (const [x, y] of tMe) {
          if (x < bx1) bx1 = x; if (x > bx2) bx2 = x;
          if (y < by1) by1 = y; if (y > by2) by2 = y;
        }
        for (const [x, y] of tOpp) {
          if (x < bx1) bx1 = x; if (x > bx2) bx2 = x;
          if (y < by1) by1 = y; if (y > by2) by2 = y;
        }
        const fixedX = geom === 'side' && (bx1 <= 3 || bx2 >= 15);
        const fixedY = geom === 'side' && (by1 <= 3 || by2 >= 15);
        const sig = `${tMe.map(([x, y]) => `${x - bx1}:${y - by1}`).sort().join(',')}|${tOpp.map(([x, y]) => `${x - bx1}:${y - by1}`).sort().join(',')}|${tSol0[0] - bx1}:${tSol0[1] - by1}|${fixedX ? bx1 : -1}|${fixedY ? by1 : -1}`;
        if (seenShapes.has(sig)) continue;
        seenShapes.add(sig);

        const tmpl = {
          pIdx,
          sym,
          geom,
          fixedX,
          fixedY,
          tMe,
          tOpp,
          tSol0,
          bbox: [bx1, by1, bx2, by2],
          tCorrect: correctXY.map(([x, y]) => transformXY(x, y, sym, N)),
          tWrong: wrongXY.map(([x, y]) => transformXY(x, y, sym, N)),
        };

        for (const [, m, o] of topPairs) {
          const [tmx, tmy] = transformXY(m[0], m[1], sym, N);
          const [tox, toy] = transformXY(o[0], o[1], sym, N);
          const key = (tox - tmx) * 16 + (toy - tmy);
          let arr = slideAnchorIndex.get(key);
          if (!arr) { arr = []; slideAnchorIndex.set(key, arr); }
          arr.push({ tmx, tmy, tmpl });
        }
      }
    }
  }

  return { cornerByQuad, slideAnchorIndex, stats };
}

function evalShiftedTemplate(boardMe, boardOpp, boardAny, dx, dy, tmpl) {
  const { pIdx, sym, geom, fixedX, fixedY, tMe, tOpp, tSol0, bbox, tCorrect, tWrong } = tmpl;
  if (fixedX && dx !== 0) return null;
  if (fixedY && dy !== 0) return null;

  const nbx1 = bbox[0] + dx, nby1 = bbox[1] + dy;
  const nbx2 = bbox[2] + dx, nby2 = bbox[3] + dy;
  if (nbx1 < 0 || nbx2 >= N || nby1 < 0 || nby2 >= N) return null;

  if (geom === 'center' && (nbx1 < 2 || nbx2 > 16 || nby1 < 2 || nby2 > 16)) return null;
  if (geom === 'side') {
    if (!fixedX && (nbx1 < 2 || nbx2 > 16)) return null;
    if (!fixedY && (nby1 < 2 || nby2 > 16)) return null;
  }

  const sx = tSol0[0] + dx;
  const sy = tSol0[1] + dy;
  if (hasBit(boardAny, sx, sy)) return null;

  let hitMe = 0, hitOpp = 0, conflictAll = 0, coreHits = 0, coreTotal = 0;
  const occSet = new Set();

  for (const [x, y] of tMe) {
    const nx = x + dx, ny = y + dy;
    occSet.add(ny * N + nx);
    const isCore = Math.max(Math.abs(nx - sx), Math.abs(ny - sy)) <= 3;
    if (isCore) coreTotal++;
    if (hasBit(boardMe, nx, ny)) {
      hitMe++;
      if (isCore) coreHits++;
    } else if (hasBit(boardOpp, nx, ny)) {
      conflictAll++;
      if (isCore) return null;
    }
  }
  for (const [x, y] of tOpp) {
    const nx = x + dx, ny = y + dy;
    occSet.add(ny * N + nx);
    const isCore = Math.max(Math.abs(nx - sx), Math.abs(ny - sy)) <= 3;
    if (isCore) coreTotal++;
    if (hasBit(boardOpp, nx, ny)) {
      hitOpp++;
      if (isCore) coreHits++;
    } else if (hasBit(boardMe, nx, ny)) {
      conflictAll++;
      if (isCore) return null;
    }
  }

  if (conflictAll > 1 || hitMe < 2 || hitOpp < 2) return null;
  const totalMatched = hitMe + hitOpp;
  const totalStones = tMe.length + tOpp.length;
  if (totalMatched < 5) return null;
  const recall = totalMatched / totalStones;
  if (recall < 0.65) return null;
  if (coreTotal < 3) return null;
  const coreRecall = coreHits / coreTotal;
  if (coreRecall < 0.75) return null;

  let extraTight = 0, extraAdj = 0, stonesInBbox = 0;
  for (let yy = nby1; yy <= nby2; yy++) {
    for (let xx = nbx1; xx <= nbx2; xx++) {
      if (hasBit(boardAny, xx, yy)) {
        stonesInBbox++;
        if (!occSet.has(yy * N + xx)) {
          const dManh = Math.abs(xx - sx) + Math.abs(yy - sy);
          const dCheb = Math.max(Math.abs(xx - sx), Math.abs(yy - sy));
          if (dManh === 1) { extraAdj++; extraTight++; }
          else if (dCheb <= 2) extraTight++;
        }
      }
    }
  }
  if (extraAdj > 1 || extraTight > 2) return null;
  const bboxPrec = totalMatched / Math.max(1, stonesInBbox);
  if (bboxPrec < 0.50) return null;

  const sCorrect = [];
  for (const [x, y] of tCorrect) {
    const nx = x + dx, ny = y + dy;
    if (nx >= 0 && nx < N && ny >= 0 && ny < N) sCorrect.push([nx, ny]);
  }
  const sWrong = [];
  for (const [x, y] of tWrong) {
    const nx = x + dx, ny = y + dy;
    if (nx >= 0 && nx < N && ny >= 0 && ny < N) sWrong.push([nx, ny]);
  }

  return {
    pIdx,
    sym,
    dx,
    dy,
    geom,
    sol0: [sx, sy],
    totalMatched,
    totalStones,
    recall,
    coreRecall,
    bboxPrec,
    conflictAll,
    extraTight,
    extraAdj,
    bbox: [nbx1, nby1, nbx2, nby2],
    correctFirst: sCorrect,
    wrongFirst: sWrong,
  };
}

function containsXY(list, x, y) {
  for (let i = 0; i < list.length; i++) {
    if (list[i][0] === x && list[i][1] === y) return true;
  }
  return false;
}

function scoreMatch(m, prob, actualXY, prevXY, lostLater, targetRankNum = -8) {
  const [sx, sy] = m.sol0;
  const [ax, ay] = actualXY;
  const [px, py] = prevXY;

  let outcomeTag = '';
  let actionBonus = 0;
  if (ax >= 0 && containsXY(m.correctFirst, ax, ay)) {
    outcomeTag = 'PLAYED_CORRECT';
    actionBonus = 2.0;
  } else if (ax >= 0 && containsXY(m.wrongFirst, ax, ay)) {
    outcomeTag = 'PLAYED_TEXTBOOK_TRAP';
    actionBonus = 14.0;
  } else if (ax >= 0 && Math.max(Math.abs(ax - sx), Math.abs(ay - sy)) <= 4) {
    outcomeTag = 'MISSED_LOCAL';
    actionBonus = 9.0;
  } else if (px >= 0 && Math.max(Math.abs(px - sx), Math.abs(py - sy)) <= 3) {
    outcomeTag = 'TENUKI_MISSED';
    actionBonus = 6.0;
  } else {
    return null;
  }

  let geo =
    40.0 * m.recall +
    30.0 * m.coreRecall +
    15.0 * m.bboxPrec +
    Math.min(18.0, 1.8 * m.totalMatched) -
    20.0 * m.conflictAll -
    8.0 * m.extraTight -
    10.0 * m.extraAdj;

  if (m.coreRecall === 1.0 && m.conflictAll === 0 && m.extraAdj === 0) geo += 5.0;

  let conseqBonus = 0;
  if (outcomeTag !== 'PLAYED_CORRECT' && lostLater > 0) {
    conseqBonus = Math.min(8.0, 3.0 + 1.5 * lostLater);
  }

  const rn = prob.rank_num ?? -8;
  const lo = targetRankNum - 7;
  const hi = targetRankNum + 6;
  const rankBonus = (rn >= lo && rn <= hi) ? 4.0 : (rn >= lo - 5 && rn <= hi + 3 ? 2.0 : 0.0);

  return {
    score: Math.round((geo + actionBonus + conseqBonus + rankBonus) * 100) / 100,
    outcomeTag,
  };
}

export function matchGame(game, sgfText, problems, index, bookBySlug, targetRankNum = -8) {
  const { ab, aw, moves } = parseSgfMainline(sgfText, N);
  if (moves.length < 15) return [];

  const playerColNum = game.player_color === 'B' ? 1 : 2;
  const board = new GoRules(N);
  const bMask = new Uint32Array(WORDS);
  const wMask = new Uint32Array(WORDS);

  for (const [x, y] of ab) { board.set(x, y, 1); setBit(bMask, x, y); }
  for (const [x, y] of aw) { board.set(x, y, 2); setBit(wMask, x, y); }

  const snapshots = [];
  const capturesByMove = [];
  let prevXY = [-100, -100];

  for (let idx = 0; idx < moves.length; idx++) {
    const mNum = idx + 1;
    const [colStr, mx, my] = moves[idx];
    const turnNum = colStr === 'B' ? 1 : 2;
    if (turnNum === playerColNum && mNum >= 12) {
      snapshots.push({
        mNum,
        bMask: new Uint32Array(bMask),
        wMask: new Uint32Array(wMask),
        actualXY: [mx, my],
        prevXY: [prevXY[0], prevXY[1]],
        gridSnap: new Int8Array(board.grid),
      });
    }
    const caps = [];
    if (mx >= 0) {
      const res = board.play(mx, my, turnNum);
      if (res.ok) {
        setBit(turnNum === 1 ? bMask : wMask, mx, my);
        const opp = 3 - turnNum;
        const oppMask = opp === 1 ? bMask : wMask;
        for (const [cx, cy] of res.captured) {
          clearBit(oppMask, cx, cy);
          caps.push([cx, cy, opp]);
        }
      }
      prevXY = [mx, my];
    }
    capturesByMove.push(caps);
  }

  const bestInGame = new Map();
  const boardAny = new Uint32Array(WORDS);
  const tmpBoard = new GoRules(N);

  for (const snap of snapshots) {
    const { mNum, bMask: sb, wMask: sw, actualXY, prevXY: pxy, gridSnap } = snap;
    const boardMe = playerColNum === 1 ? sb : sw;
    const boardOpp = playerColNum === 1 ? sw : sb;
    orInto(boardMe, boardOpp, boardAny);
    const [ax, ay] = actualXY;
    const [px, py] = pxy;

    let gridLoaded = false;
    const checkLegal = (sx, sy) => {
      if (!gridLoaded) { tmpBoard.grid.set(gridSnap); gridLoaded = true; }
      return tmpBoard.isLegal(sx, sy, playerColNum);
    };

    const futureCaptures = (bbox) => {
      const [bx1, by1, bx2, by2] = bbox;
      let lost = 0, won = 0;
      const end = Math.min(capturesByMove.length, mNum + 19);
      for (let fm = mNum - 1; fm < end; fm++) {
        for (const [cx, cy, ccol] of capturesByMove[fm]) {
          if (cx >= bx1 - 1 && cx <= bx2 + 1 && cy >= by1 - 1 && cy <= by2 + 1) {
            if (ccol === playerColNum) lost++;
            else won++;
          }
        }
      }
      return [lost, won];
    };

    // 1) Corner matches
    const activeQuads = new Set();
    if (ax >= 0 && ax < N && ay >= 0 && ay < N) activeQuads.add((ay < 9 ? 0 : 2) + (ax < 9 ? 0 : 1));
    if (px >= 0 && px < N && py >= 0 && py < N) activeQuads.add((py < 9 ? 0 : 2) + (px < 9 ? 0 : 1));

    const seenCorner = new Set();
    for (const q of activeQuads) {
      const list = index.cornerByQuad[q];
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (boardAny[e.solWord] & e.solBit) continue;
        const nearAct = ax >= 0 && Math.max(Math.abs(ax - e.tsx), Math.abs(ay - e.tsy)) <= 4;
        const nearPrev = px >= 0 && Math.max(Math.abs(px - e.tsx), Math.abs(py - e.tsy)) <= 3;
        if (!nearAct && !nearPrev) continue;

        if (intersects(boardMe, e.coreOppMask) || intersects(boardOpp, e.coreMeMask)) continue;
        const coreHits = andPopcnt(boardMe, e.coreMeMask) + andPopcnt(boardOpp, e.coreOppMask);
        if (coreHits * 4 < e.coreTotal * 3) continue;

        const hitMe = andPopcnt(boardMe, e.meMask);
        if (hitMe < 2) continue;
        const hitOpp = andPopcnt(boardOpp, e.oppMask);
        if (hitOpp < 2) continue;
        const totalMatched = hitMe + hitOpp;
        if (totalMatched < 5) continue;
        const totalStones = e.nMe + e.nOpp;
        const recall = totalMatched / totalStones;
        if (recall < 0.65) continue;

        const conflictAll = andConflictPopcnt(boardMe, e.oppMask, boardOpp, e.meMask);
        if (conflictAll > 1) continue;

        const extraAdj = andPopcnt(boardAny, e.adjEmptyMask);
        if (extraAdj > 1) continue;
        const extraTight = andPopcnt(boardAny, e.tightEmptyMask);
        if (extraTight > 2) continue;

        const stonesInBbox = andPopcnt(boardAny, e.bboxMask);
        const bboxPrec = totalMatched / Math.max(1, stonesInBbox);
        if (bboxPrec < 0.50) continue;

        const candKey = e.pIdx * 8 + e.sym;
        if (seenCorner.has(candKey)) continue;
        seenCorner.add(candKey);

        if (!checkLegal(e.tsx, e.tsy)) continue;

        const mObj = {
          pIdx: e.pIdx,
          sym: e.sym,
          dx: 0,
          dy: 0,
          geom: 'corner',
          sol0: [e.tsx, e.tsy],
          totalMatched,
          totalStones,
          recall,
          coreRecall: coreHits / e.coreTotal,
          bboxPrec,
          conflictAll,
          extraTight,
          extraAdj,
          bbox: e.bbox,
          correctFirst: e.tCorrect,
          wrongFirst: e.tWrong,
        };
        const [lostL, capL] = futureCaptures(e.bbox);
        const scored = scoreMatch(mObj, problems[e.pIdx], actualXY, pxy, lostL, targetRankNum);
        if (!scored || scored.score < 88.0) continue;
        const prevBest = bestInGame.get(e.pIdx);
        if (!prevBest || scored.score > prevBest.score) {
          mObj.score = scored.score;
          mObj.outcomeTag = scored.outcomeTag;
          mObj.moveNum = mNum;
          mObj.actualXY = actualXY;
          mObj.prevXY = pxy;
          mObj.lostLater = lostL;
          mObj.capLater = capL;
          mObj.gridSnap = gridSnap;
          bestInGame.set(e.pIdx, mObj);
        }
      }
    }

    // 2) Side & center anchor matches
    const localMe = [];
    const localOpp = [];
    const seenCells = new Uint8Array(N * N);
    const centers = [];
    if (ax >= 0 && ax < N && ay >= 0 && ay < N) centers.push(actualXY);
    if (px >= 0 && px < N && py >= 0 && py < N) centers.push(pxy);

    for (const [cx, cy] of centers) {
      const yStart = Math.max(0, cy - 5), yEnd = Math.min(N - 1, cy + 5);
      const xStart = Math.max(0, cx - 5), xEnd = Math.min(N - 1, cx + 5);
      for (let yy = yStart; yy <= yEnd; yy++) {
        for (let xx = xStart; xx <= xEnd; xx++) {
          const ci = yy * N + xx;
          if (seenCells[ci]) continue;
          seenCells[ci] = 1;
          if (hasBit(boardMe, xx, yy)) localMe.push([xx, yy]);
          else if (hasBit(boardOpp, xx, yy)) localOpp.push([xx, yy]);
        }
      }
    }

    const checkedSlide = new Set();
    for (const [mx, my] of localMe) {
      for (const [ox, oy] of localOpp) {
        if (Math.abs(mx - ox) + Math.abs(my - oy) > 3) continue;
        const entries = index.slideAnchorIndex.get((ox - mx) * 16 + (oy - my));
        if (!entries) continue;
        for (let i = 0; i < entries.length; i++) {
          const { tmx, tmy, tmpl } = entries[i];
          const dx = mx - tmx;
          const dy = my - tmy;
          const skey = `${tmpl.pIdx}:${tmpl.sym}:${dx}:${dy}`;
          if (checkedSlide.has(skey)) continue;
          checkedSlide.add(skey);
          const sx = tmpl.tSol0[0] + dx;
          const sy = tmpl.tSol0[1] + dy;
          if (sx < 0 || sx >= N || sy < 0 || sy >= N) continue;
          const nearAct = ax >= 0 && Math.max(Math.abs(ax - sx), Math.abs(ay - sy)) <= 4;
          const nearPrev = px >= 0 && Math.max(Math.abs(px - sx), Math.abs(py - sy)) <= 3;
          if (!nearAct && !nearPrev) continue;
          const res = evalShiftedTemplate(boardMe, boardOpp, boardAny, dx, dy, tmpl);
          if (!res) continue;
          if (!checkLegal(sx, sy)) continue;
          const [lostL, capL] = futureCaptures(res.bbox);
          const scored = scoreMatch(res, problems[tmpl.pIdx], actualXY, pxy, lostL, targetRankNum);
          if (!scored || scored.score < 88.0) continue;
          const prevBest = bestInGame.get(tmpl.pIdx);
          if (!prevBest || scored.score > prevBest.score) {
            res.score = scored.score;
            res.outcomeTag = scored.outcomeTag;
            res.moveNum = mNum;
            res.actualXY = actualXY;
            res.prevXY = pxy;
            res.lostLater = lostL;
            res.capLater = capL;
            res.gridSnap = gridSnap;
            bestInGame.set(tmpl.pIdx, res);
          }
        }
      }
    }
  }

  if (bestInGame.size === 0) return [];

  const ranked = [...bestInGame.values()].sort((a, b) => b.score - a.score);
  const picked = [];
  const momentCounts = new Map();

  for (const item of ranked) {
    const mKey = `${Math.floor(item.moveNum / 4)}:${Math.floor(item.sol0[0] / 4)}:${Math.floor(item.sol0[1] / 4)}`;
    const cnt = momentCounts.get(mKey) || 0;
    if (cnt >= 2) continue;
    momentCounts.set(mKey, cnt + 1);

    const p = problems[item.pIdx];
    const book = bookBySlug[p.book] || {};
    const gameB = [];
    const gameW = [];
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const v = item.gridSnap[y * N + x];
        if (v === 1) gameB.push(xyToPt(x, y));
        else if (v === 2) gameW.push(xyToPt(x, y));
      }
    }

    picked.push({
      match_uid: `${game.id}_${item.moveNum}_${p.id}`,
      game_id: game.id,
      game_name: game.name,
      game_url: game.url,
      game_date: (game.ended || '').slice(0, 10),
      game_outcome: game.outcome || '',
      game_won: Boolean(game.won),
      player_color: game.player_color,
      move_num: item.moveNum,
      actual_move: item.actualXY[0] >= 0 ? xyToHuman(item.actualXY[0], item.actualXY[1]) : 'Pass',
      actual_pt: item.actualXY[0] >= 0 ? xyToPt(item.actualXY[0], item.actualXY[1]) : '',
      prev_move: item.prevXY[0] >= 0 ? xyToHuman(item.prevXY[0], item.prevXY[1]) : '',
      prev_pt: item.prevXY[0] >= 0 ? xyToPt(item.prevXY[0], item.prevXY[1]) : '',
      sol0_human: xyToHuman(item.sol0[0], item.sol0[1]),
      sol0_pt: xyToPt(item.sol0[0], item.sol0[1]),
      problem_id: p.id,
      problem_url: `https://www.101weiqi.com/q/${p.id}/`,
      book: p.book,
      book_title: book.title || p.book,
      tier: book.tier || '',
      level: p.level,
      rank_num: p.rank_num,
      qtype: p.qtype,
      geom: item.geom,
      sym: item.sym,
      dx: item.dx,
      dy: item.dy,
      color_swapped: Boolean((p.blackfirst && game.player_color === 'W') || (!p.blackfirst && game.player_color === 'B')),
      score: item.score,
      outcome_tag: item.outcomeTag,
      matched_stones: item.totalMatched,
      problem_stones: item.totalStones,
      recall: Math.round(item.recall * 1000) / 1000,
      core_recall: Math.round(item.coreRecall * 1000) / 1000,
      lost_stones_later: item.lostLater,
      bbox: item.bbox,
      game_B: gameB,
      game_W: gameW,
    });

    if (picked.length >= 12) break;
  }
  return picked;
}

export function attachRecurringCounts(matches) {
  const counts = new Map();
  for (const m of matches) counts.set(m.problem_id, (counts.get(m.problem_id) || 0) + 1);
  for (const m of matches) m.recurring_games = counts.get(m.problem_id) || 1;
  return matches;
}

function describeRegion(bbox, geom) {
  const [x1, y1, x2, y2] = bbox;
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const horiz = cx < 6.5 ? 'left' : cx > 11.5 ? 'right' : 'center';
  const vert = cy < 6.5 ? 'upper' : cy > 11.5 ? 'lower' : 'middle';
  if (geom === 'corner' || (horiz !== 'center' && vert !== 'middle')) {
    const v = vert === 'upper' ? 'Upper' : vert === 'lower' ? 'Lower' : '';
    const h = horiz === 'left' ? 'left' : horiz === 'right' ? 'right' : '';
    if (v && h) return `${v}-${h} corner`;
  }
  if (geom === 'side') {
    if (y1 <= 3) return 'Top side';
    if (y2 >= 15) return 'Bottom side';
    if (x1 <= 3) return 'Left side';
    if (x2 >= 15) return 'Right side';
  }
  if (vert === 'upper' && horiz === 'center') return 'Top side';
  if (vert === 'lower' && horiz === 'center') return 'Bottom side';
  if (horiz === 'left' && vert === 'middle') return 'Left side';
  if (horiz === 'right' && vert === 'middle') return 'Right side';
  return 'Center';
}

function scoreLiveMatch(m, prob, lastMove, targetRankNum = -8) {
  const [sx, sy] = m.sol0;
  const [bx1, by1, bx2, by2] = m.bbox;
  const lx = lastMove && lastMove[0] >= 0 ? lastMove[0] : -100;
  const ly = lastMove && lastMove[1] >= 0 ? lastMove[1] : -100;
  const nearLast = lx >= 0 && (
    Math.max(Math.abs(lx - sx), Math.abs(ly - sy)) <= 4 ||
    (lx >= bx1 - 1 && lx <= bx2 + 1 && ly >= by1 - 1 && ly <= by2 + 1)
  );

  let geo =
    40.0 * m.recall +
    30.0 * m.coreRecall +
    15.0 * m.bboxPrec +
    Math.min(18.0, 1.8 * m.totalMatched) -
    20.0 * m.conflictAll -
    8.0 * m.extraTight -
    10.0 * m.extraAdj;

  if (m.coreRecall === 1.0 && m.conflictAll === 0 && m.extraAdj === 0) geo += 5.0;
  if (geo < 80.0) return null;

  const localBonus = nearLast ? 8.0 : 0.0;
  const rn = prob.rank_num ?? -8;
  const lo = targetRankNum - 7;
  const hi = targetRankNum + 6;
  const rankBonus = (rn >= lo && rn <= hi) ? 4.0 : (rn >= lo - 5 && rn <= hi + 3 ? 2.0 : 0.0);

  return {
    score: Math.round((geo + localBonus + rankBonus) * 100) / 100,
    nearLast,
  };
}

export function matchPosition(pos, problems, index, bookBySlug, options = {}) {
  const { board, toPlay, lastMove = null, moveNum = 0 } = pos || {};
  if (!board || (toPlay !== 1 && toPlay !== 2)) return [];

  const is2D = Array.isArray(board) && board.length === N && Array.isArray(board[0]) && board[0].length === N;
  const isFlat = !is2D && board.length === N * N;
  if (!is2D && !isFlat) return [];

  const targetRankNum = options.targetRankNum ?? -8;
  const minScore = options.minScore ?? 88.0;
  const maxResults = options.maxResults ?? 3;
  const nearLastOnly = Boolean(options.nearLastOnly);

  const bMask = new Uint32Array(WORDS);
  const wMask = new Uint32Array(WORDS);
  const tmpBoard = new GoRules(N);
  const gameB = [];
  const gameW = [];
  let bCount = 0;
  let wCount = 0;

  for (let y = 0; y < N; y++) {
    const row = is2D ? board[y] : null;
    for (let x = 0; x < N; x++) {
      const v = is2D ? row[x] : board[y * N + x];
      if (v === 1) {
        setBit(bMask, x, y);
        tmpBoard.set(x, y, 1);
        gameB.push(xyToPt(x, y));
        bCount++;
      } else if (v === 2) {
        setBit(wMask, x, y);
        tmpBoard.set(x, y, 2);
        gameW.push(xyToPt(x, y));
        wCount++;
      }
    }
  }

  if (bCount < 2 || wCount < 2 || bCount + wCount < 5) return [];

  const boardMe = toPlay === 1 ? bMask : wMask;
  const boardOpp = toPlay === 1 ? wMask : bMask;
  const boardAny = new Uint32Array(WORDS);
  orInto(boardMe, boardOpp, boardAny);

  const bestByProb = new Map();

  // 1) Corner matches across all quadrants
  const seenCorner = new Set();
  for (let q = 0; q < 4; q++) {
    const list = index.cornerByQuad[q];
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (boardAny[e.solWord] & e.solBit) continue;

      if (intersects(boardMe, e.coreOppMask) || intersects(boardOpp, e.coreMeMask)) continue;
      const coreHits = andPopcnt(boardMe, e.coreMeMask) + andPopcnt(boardOpp, e.coreOppMask);
      if (coreHits * 4 < e.coreTotal * 3) continue;

      const hitMe = andPopcnt(boardMe, e.meMask);
      if (hitMe < 2) continue;
      const hitOpp = andPopcnt(boardOpp, e.oppMask);
      if (hitOpp < 2) continue;
      const totalMatched = hitMe + hitOpp;
      if (totalMatched < 5) continue;
      const totalStones = e.nMe + e.nOpp;
      const recall = totalMatched / totalStones;
      if (recall < 0.65) continue;

      const conflictAll = andConflictPopcnt(boardMe, e.oppMask, boardOpp, e.meMask);
      if (conflictAll > 1) continue;

      const extraAdj = andPopcnt(boardAny, e.adjEmptyMask);
      if (extraAdj > 1) continue;
      const extraTight = andPopcnt(boardAny, e.tightEmptyMask);
      if (extraTight > 2) continue;

      const stonesInBbox = andPopcnt(boardAny, e.bboxMask);
      const bboxPrec = totalMatched / Math.max(1, stonesInBbox);
      if (bboxPrec < 0.50) continue;

      const candKey = e.pIdx * 8 + e.sym;
      if (seenCorner.has(candKey)) continue;
      seenCorner.add(candKey);

      if (!tmpBoard.isLegal(e.tsx, e.tsy, toPlay)) continue;

      const mObj = {
        pIdx: e.pIdx,
        sym: e.sym,
        dx: 0,
        dy: 0,
        geom: 'corner',
        sol0: [e.tsx, e.tsy],
        totalMatched,
        totalStones,
        recall,
        coreRecall: coreHits / e.coreTotal,
        bboxPrec,
        conflictAll,
        extraTight,
        extraAdj,
        bbox: e.bbox,
      };
      const scored = scoreLiveMatch(mObj, problems[e.pIdx], lastMove, targetRankNum);
      if (!scored || scored.score < minScore) continue;
      if (nearLastOnly && !scored.nearLast) continue;

      const prevBest = bestByProb.get(e.pIdx);
      if (!prevBest || scored.score > prevBest.score) {
        mObj.score = scored.score;
        mObj.nearLast = scored.nearLast;
        bestByProb.set(e.pIdx, mObj);
      }
    }
  }

  // 2) Side & center anchor matches
  const allMe = [];
  const allOpp = [];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (hasBit(boardMe, x, y)) allMe.push([x, y]);
      else if (hasBit(boardOpp, x, y)) allOpp.push([x, y]);
    }
  }

  const checkedSlide = new Set();
  for (let mi = 0; mi < allMe.length; mi++) {
    const [mx, my] = allMe[mi];
    for (let oi = 0; oi < allOpp.length; oi++) {
      const [ox, oy] = allOpp[oi];
      if (Math.abs(mx - ox) + Math.abs(my - oy) > 3) continue;
      const entries = index.slideAnchorIndex.get((ox - mx) * 16 + (oy - my));
      if (!entries) continue;
      for (let i = 0; i < entries.length; i++) {
        const { tmx, tmy, tmpl } = entries[i];
        const dx = mx - tmx;
        const dy = my - tmy;
        const skey = `${tmpl.pIdx}:${tmpl.sym}:${dx}:${dy}`;
        if (checkedSlide.has(skey)) continue;
        checkedSlide.add(skey);
        const sx = tmpl.tSol0[0] + dx;
        const sy = tmpl.tSol0[1] + dy;
        if (sx < 0 || sx >= N || sy < 0 || sy >= N) continue;
        const res = evalShiftedTemplate(boardMe, boardOpp, boardAny, dx, dy, tmpl);
        if (!res) continue;
        if (!tmpBoard.isLegal(sx, sy, toPlay)) continue;
        const scored = scoreLiveMatch(res, problems[tmpl.pIdx], lastMove, targetRankNum);
        if (!scored || scored.score < minScore) continue;
        if (nearLastOnly && !scored.nearLast) continue;

        const prevBest = bestByProb.get(tmpl.pIdx);
        if (!prevBest || scored.score > prevBest.score) {
          res.score = scored.score;
          res.nearLast = scored.nearLast;
          bestByProb.set(tmpl.pIdx, res);
        }
      }
    }
  }

  if (bestByProb.size === 0) return [];

  const ranked = [...bestByProb.values()].sort((a, b) => b.score - a.score);
  const picked = [];
  const usedAreas = new Set();
  const playerColor = toPlay === 1 ? 'B' : 'W';

  for (const item of ranked) {
    const areaKey = `${Math.floor(item.sol0[0] / 5)}:${Math.floor(item.sol0[1] / 5)}`;
    if (usedAreas.has(areaKey)) continue;
    usedAreas.add(areaKey);

    const p = problems[item.pIdx];
    const book = bookBySlug[p.book] || {};

    picked.push({
      match_uid: `live_${moveNum}_${p.id}`,
      outcome_tag: 'LIVE_POSITION',
      player_color: playerColor,
      to_play: playerColor,
      move_num: moveNum,
      near_last: item.nearLast,
      region: describeRegion(item.bbox, item.geom),
      sol0_human: xyToHuman(item.sol0[0], item.sol0[1]),
      sol0_pt: xyToPt(item.sol0[0], item.sol0[1]),
      problem_id: p.id,
      problem_url: `https://www.101weiqi.com/q/${p.id}/`,
      book: p.book,
      book_title: book.title || p.book,
      tier: book.tier || '',
      level: p.level,
      rank_num: p.rank_num,
      qtype: p.qtype,
      geom: item.geom,
      sym: item.sym,
      dx: item.dx,
      dy: item.dy,
      color_swapped: Boolean((p.blackfirst && playerColor === 'W') || (!p.blackfirst && playerColor === 'B')),
      score: item.score,
      matched_stones: item.totalMatched,
      problem_stones: item.totalStones,
      recall: Math.round(item.recall * 1000) / 1000,
      core_recall: Math.round(item.coreRecall * 1000) / 1000,
      bbox: item.bbox,
      game_B: gameB,
      game_W: gameW,
    });

    if (picked.length >= maxResults) break;
  }
  return picked;
}
