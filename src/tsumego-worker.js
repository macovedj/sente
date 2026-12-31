// Web Worker for scanning a user's recent OGS 19x19 games and matching live 19x19 positions against the 5,635-problem 101weiqi library
import { GoRules, ptToXY, xyToPt, xyToHuman, transformXY } from './tsumego-engine.js';
import { buildProblemIndex, matchGame, matchPosition, attachRecurringCounts } from './tsumego-matcher.js';

let cachedLib = null;
let cachedIndex = null;
let cachedBooks = null;
let libPromise = null;

async function ensureLibrary(announceScanProgress = true) {
  if (cachedLib && cachedIndex) return;
  if (!libPromise) {
    if (announceScanProgress) {
      self.postMessage({ type: 'progress', phase: 'Indexing 5,635 tsumego patterns…', current: 0, total: 1, matchesSoFar: 0 });
    }
    libPromise = (async () => {
      const res = await fetch('/data/tsumego/index.json');
      if (!res.ok) throw new Error('Could not load tsumego library index.');
      cachedLib = await res.json();
      cachedBooks = Object.fromEntries(cachedLib.books.map(b => [b.slug, b]));
      cachedIndex = buildProblemIndex(cachedLib.problems);
    })();
  }
  try {
    await libPromise;
  } catch (err) {
    libPromise = null;
    throw err;
  }
}

function ogsRankingToRankNum(ranking) {
  if (typeof ranking !== 'number' || !Number.isFinite(ranking)) return -8;
  // OGS ranking ~22 = 8k (-8), ~30 = 1d (+1)
  if (ranking >= 30) return Math.min(9, Math.round(ranking - 29));
  return Math.max(-25, Math.round(ranking - 30));
}

async function fetchSgfWithRetry(gameId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`/api/ogs/sgf?id=${gameId}`);
    if (res.ok) return await res.text();
    if (res.status === 429) {
      await new Promise(r => setTimeout(r, 1200 * (attempt + 1)));
      continue;
    }
    return null;
  }
  return null;
}

self.addEventListener('message', async (e) => {
  const msg = e.data;
  if (msg?.type === 'match-position') {
    const requestId = msg.requestId;
    try {
      const cold = !cachedIndex;
      if (cold) self.postMessage({ type: 'position-loading', requestId });
      await ensureLibrary(false);
      const targetRankNum = typeof msg.ranking === 'number'
        ? ogsRankingToRankNum(msg.ranking)
        : (typeof msg.targetRankNum === 'number' ? msg.targetRankNum : -8);
      const matches = matchPosition(
        {
          board: msg.board,
          toPlay: msg.toPlay,
          lastMove: msg.lastMove,
          moveNum: msg.moveNum,
        },
        cachedLib.problems,
        cachedIndex,
        cachedBooks,
        { targetRankNum, maxResults: msg.maxResults ?? 3 },
      );
      self.postMessage({ type: 'position-matches', requestId, matches });
    } catch (err) {
      self.postMessage({ type: 'position-error', requestId, message: err?.message || 'Could not match position.' });
    }
    return;
  }

  if (msg?.type === 'scan-moves') {
    const requestId = msg.requestId;
    const gameId = msg.gameId;
    try {
      const cold = !cachedIndex;
      if (cold) self.postMessage({ type: 'scan-moves-loading', requestId, gameId });
      await ensureLibrary(false);
      const moves = Array.isArray(msg.moves) ? msg.moves : [];
      const targetRankNum = typeof msg.ranking === 'number'
        ? ogsRankingToRankNum(msg.ranking)
        : (typeof msg.targetRankNum === 'number' ? msg.targetRankNum : -8);
      const probById = new Map(cachedLib.problems.map(p => [p.id, p]));
      const board = new GoRules(19);
      const found = [];
      let turn = 1;
      for (let i = 0; i < moves.length; i++) {
        const mv = moves[i];
        const mx = Array.isArray(mv) ? Number(mv[0]) : -1;
        const my = Array.isArray(mv) ? Number(mv[1]) : -1;
        if (mx >= 0 && my >= 0 && mx < 19 && my < 19) {
          board.play(mx, my, turn);
        }
        turn = 3 - turn;
        if (i + 1 >= 5) {
          const matches = matchPosition(
            {
              board: board.grid,
              toPlay: turn,
              lastMove: mx >= 0 ? [mx, my] : null,
              moveNum: i + 1,
            },
            cachedLib.problems,
            cachedIndex,
            cachedBooks,
            { targetRankNum, maxResults: 3, nearLastOnly: i + 1 > 6 },
          );
          const nextMv = moves[i + 1];
          const nx = Array.isArray(nextMv) ? Number(nextMv[0]) : -1;
          const ny = Array.isArray(nextMv) ? Number(nextMv[1]) : -1;
          for (const m of matches) {
            if (nextMv) {
              const prob = probById.get(m.problem_id);
              const sym = m.sym || 0, dx = m.dx || 0, dy = m.dy || 0;
              const mapPt = (pt) => {
                const xy = ptToXY(pt);
                if (!xy) return null;
                const [tx, ty] = transformXY(xy[0], xy[1], sym, 19);
                return [tx + dx, ty + dy];
              };
              const sol0 = ptToXY(m.sol0_pt);
              const corrects = (prob?.correct_first || []).map(mapPt).filter(Boolean);
              const wrongs = (prob?.wrong_first || []).map(mapPt).filter(Boolean);
              const inList = (lst, x, y) => lst.some(([lx, ly]) => lx === x && ly === y);
              let outcomeTag = 'TENUKI_MISSED';
              if (nx >= 0 && inList(corrects, nx, ny)) outcomeTag = 'PLAYED_CORRECT';
              else if (nx >= 0 && inList(wrongs, nx, ny)) outcomeTag = 'PLAYED_TEXTBOOK_TRAP';
              else if (nx >= 0 && sol0 && Math.max(Math.abs(nx - sol0[0]), Math.abs(ny - sol0[1])) <= 4) outcomeTag = 'MISSED_LOCAL';
              m.outcome_tag = outcomeTag;
              m.move_num = i + 2;
              m.actual_move = nx >= 0 ? xyToHuman(nx, ny, 19) : 'Pass';
              m.actual_pt = nx >= 0 ? xyToPt(nx, ny) : '';
              m.prev_move = mx >= 0 ? xyToHuman(mx, my, 19) : '';
              m.prev_pt = mx >= 0 ? xyToPt(mx, my) : '';
            }
            found.push(m);
          }
        }
      }
      self.postMessage({ type: 'scan-moves-done', requestId, gameId, matches: found });
    } catch (err) {
      self.postMessage({ type: 'scan-moves-error', requestId, gameId, message: err?.message || 'Could not scan game.' });
    }
    return;
  }

  if (msg?.type !== 'scan') return;

  try {
    await ensureLibrary(true);

    const username = String(msg.username || '').trim();
    const limit = Math.max(1, Math.min(100, Number(msg.limit) || 50));

    let playerId = Number(msg.playerId) || 0;
    let playerInfo = { id: playerId, username, ranking: null };

    if (username) {
      self.postMessage({ type: 'progress', phase: `Looking up OGS player "${username}"…`, current: 0, total: limit, matchesSoFar: 0 });
      const pr = await fetch(`/api/ogs/player?username=${encodeURIComponent(username)}`);
      const pd = await pr.json().catch(() => ({}));
      if (!pr.ok) throw new Error(pd.error || `Could not find OGS player "${username}".`);
      playerInfo = pd;
      playerId = pd.id;
    }
    if (!playerId) throw new Error('Enter an OGS username or connect your OGS account.');

    self.postMessage({ type: 'progress', phase: `Fetching last ${limit} finished 19×19 OGS games…`, current: 0, total: limit, matchesSoFar: 0 });
    const hr = await fetch(`/api/ogs/history?player_id=${playerId}&limit=${limit}`);
    const hd = await hr.json().catch(() => ({}));
    if (!hr.ok) throw new Error(hd.error || 'Could not load OGS game history.');
    const games = Array.isArray(hd.games) ? hd.games : [];
    if (!games.length) {
      self.postMessage({
        type: 'done',
        player: playerInfo,
        gamesScanned: 0,
        gamesWithMatches: 0,
        wins: 0,
        losses: 0,
        matches: [],
      });
      return;
    }

    const targetRankNum = ogsRankingToRankNum(playerInfo.ranking);
    const allMatches = [];
    let gamesWithMatches = 0;
    let scanned = 0;
    let wins = 0;
    let losses = 0;

    // Polite concurrency of 3 SGF downloads at a time
    const concurrency = 3;
    let cursor = 0;

    async function workerLoop() {
      while (cursor < games.length) {
        const g = games[cursor++];
        const sgf = await fetchSgfWithRetry(g.id);
        scanned++;
        if (sgf) {
          if (g.won) wins++; else losses++;
          const found = matchGame(g, sgf, cachedLib.problems, cachedIndex, cachedBooks, targetRankNum);
          if (found.length) {
            gamesWithMatches++;
            allMatches.push(...found);
          }
        }
        self.postMessage({
          type: 'progress',
          phase: `Scanning game ${scanned} of ${games.length}…`,
          current: scanned,
          total: games.length,
          matchesSoFar: allMatches.length,
        });
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, games.length) }, workerLoop));

    allMatches.sort((a, b) => b.score - a.score);
    attachRecurringCounts(allMatches);

    self.postMessage({
      type: 'done',
      player: playerInfo,
      gamesScanned: scanned,
      gamesWithMatches,
      wins,
      losses,
      matches: allMatches,
      scannedAt: Date.now(),
    });
  } catch (err) {
    self.postMessage({ type: 'error', message: err?.message || 'Scan failed.' });
  }
});
