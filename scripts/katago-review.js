#!/usr/bin/env node
// Local KataGo -> Conceptual Fact Sheet + Visual Diagram prototype
// Usage:
//   node scripts/katago-review.js --user djmacovei --out /tmp/review
//   node scripts/katago-review.js --ogs 84768329 --player djmacovei --out /tmp/review
//   node scripts/katago-review.js --sgf game.sgf --color B --out /tmp/review
//   node scripts/katago-review.js --sgf game.sgf --whatif "42:R15,Q14" --out /tmp/review
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import {
  parseSgfGame,
  buildBoardAtMove,
  selectKeyMoments,
  summarizeGamePhases,
  buildMomentFactSheet,
  simulatePv,
  analyzeOwnershipDelta,
  gtpToXY,
} from '../src/katago-bridge.js';
import { renderComparisonSvg } from '../src/board-diagram.js';
import { createJosekiFetcher, scanGameJoseki } from '../src/joseki-radar.js';
import { buildProblemIndex, matchPosition } from '../src/tsumego-matcher.js';

function parseArgs(argv) {
  const args = { sweepVisits: 30, deepVisits: 250, maxMoments: 5, minLoss: 2.5, whatif: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--user') args.user = argv[++i];
    else if (a === '--ogs') args.ogs = argv[++i];
    else if (a === '--sgf') args.sgf = argv[++i];
    else if (a === '--player') args.player = argv[++i];
    else if (a === '--color') args.color = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--model') args.model = argv[++i];
    else if (a === '--katago') args.katago = argv[++i];
    else if (a === '--sweep-visits') args.sweepVisits = Number(argv[++i]) || 30;
    else if (a === '--deep-visits') args.deepVisits = Number(argv[++i]) || 250;
    else if (a === '--max-moments') args.maxMoments = Number(argv[++i]) || 5;
    else if (a === '--min-loss') args.minLoss = Number(argv[++i]) || 2.5;
    else if (a === '--whatif') args.whatif.push(argv[++i]);
    else if (a === '--skip-ogs-enrichment') args.skipOgsEnrichment = true;
  }
  return args;
}

function findKataGoModel(explicit) {
  if (explicit && fs.existsSync(explicit)) return explicit;
  const searchDirs = [
    path.join(os.homedir(), '.katago'),
    '/opt/homebrew/share/katago',
    '/opt/homebrew/Cellar/katago',
    '/usr/local/share/katago',
  ];
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    const found = findFileRecursive(dir, (name) => /\.(bin\.gz|txt\.gz)$/i.test(name));
    if (found) return found;
  }
  return null;
}

function findFileRecursive(dir, pred, depth = 0) {
  if (depth > 4) return null;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && pred(e.name)) return full;
    if (e.isDirectory()) {
      const sub = findFileRecursive(full, pred, depth + 1);
      if (sub) return sub;
    }
  }
  return null;
}

function createTempAnalysisConfig() {
  const cfgPath = path.join(os.tmpdir(), `gotogether-katago-${process.pid}.cfg`);
  const content = [
    'logSearchInfo = false',
    'logToStderr = false',
    'reportAnalysisWinratesAs = BLACK',
    'numAnalysisThreads = 2',
    'numSearchThreadsPerAnalysisThread = 4',
    'nnMaxBatchSize = 32',
    'nnCacheSizePowerOfTwo = 20',
    'nnMutexPoolSizePowerOfTwo = 16',
    'maxVisits = 250',
  ].join('\n') + '\n';
  fs.writeFileSync(cfgPath, content, 'utf8');
  return cfgPath;
}

class KataGoAnalysisEngine {
  constructor({ bin = 'katago', model, config }) {
    this.bin = bin;
    this.model = model;
    this.config = config;
    this.pending = new Map();
    this.proc = null;
    this.seq = 0;
  }

  start() {
    this.proc = spawn(this.bin, ['analysis', '-config', this.config, '-model', this.model], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.stderr = '';
    this.proc.stderr.on('data', (chunk) => { this.stderr += chunk.toString(); });
    const rl = createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line);
        const key = msg.id;
        const entry = this.pending.get(key);
        if (!entry) return;
        if (msg.error) {
          this.pending.delete(key);
          entry.reject(new Error(msg.error));
          return;
        }
        entry.results.push(msg);
        if (entry.results.length >= entry.expected) {
          this.pending.delete(key);
          entry.resolve(entry.results);
        }
      } catch { /* ignore non-JSON log lines */ }
    });
    this.proc.on('exit', (code) => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(`KataGo exited (${code}): ${this.stderr.slice(-400)}`));
      }
      this.pending.clear();
    });
  }

  query(payload, expectedResponses = 1) {
    const id = `q_${++this.seq}`;
    const req = { id, ...payload };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, results: [], expected: expectedResponses });
      this.proc.stdin.write(JSON.stringify(req) + '\n');
    });
  }

  close() {
    if (!this.proc) return;
    try { this.proc.stdin.end(); } catch {}
    try { this.proc.kill('SIGTERM'); } catch {}
  }
}

async function fetchOgsLatestGame(username) {
  const pr = await fetch(`https://online-go.com/api/v1/players/?username=${encodeURIComponent(username)}`);
  if (!pr.ok) throw new Error(`OGS player lookup failed (${pr.status})`);
  const pd = await pr.json();
  const player = (pd.results || []).find(p => String(p.username).toLowerCase() === username.toLowerCase()) || pd.results?.[0];
  if (!player) throw new Error(`OGS player "${username}" not found.`);

  const hr = await fetch(`https://online-go.com/api/v1/players/${player.id}/games/?ordering=-ended&ended__isnull=false&width=19&height=19&page_size=20`);
  if (!hr.ok) throw new Error(`OGS history lookup failed (${hr.status})`);
  const hd = await hr.json();
  const game = (hd.results || []).find(g => !g.annulled && !String(g.outcome || '').toLowerCase().includes('cancel') && Number(g.width) === 19 && Number(g.height) === 19);
  if (!game) throw new Error(`No recent finished 19x19 OGS games found for ${username}.`);
  return { player, gameId: game.id, meta: game };
}

async function fetchOgsSgf(gameId) {
  const res = await fetch(`https://online-go.com/api/v1/games/${gameId}/sgf`);
  if (!res.ok) throw new Error(`Failed to fetch SGF for OGS game #${gameId} (${res.status})`);
  return res.text();
}

function loadLocalTsumegoIndex() {
  try {
    const idxPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/tsumego/index.json');
    if (!fs.existsSync(idxPath)) return null;
    const lib = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    const books = Object.fromEntries(lib.books.map(b => [b.slug, b]));
    const index = buildProblemIndex(lib.problems);
    return { problems: lib.problems, index, books };
  } catch {
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const model = findKataGoModel(args.model);
  if (!model) {
    console.error('Could not find a KataGo neural network (.bin.gz or .txt.gz). Pass --model <path>.');
    process.exit(1);
  }
  const outDir = path.resolve(args.out || path.join(os.tmpdir(), 'gotogether-katago-review'));
  fs.mkdirSync(outDir, { recursive: true });

  // 1) Load game SGF
  let sgfText = '';
  let ogsGameId = args.ogs ? Number(args.ogs) : null;
  let targetUsername = args.player || args.user || '';

  if (args.sgf) {
    sgfText = fs.readFileSync(args.sgf, 'utf8');
  } else if (ogsGameId) {
    console.error(`Fetching OGS game #${ogsGameId}…`);
    sgfText = await fetchOgsSgf(ogsGameId);
  } else if (args.user) {
    console.error(`Looking up latest finished 19×19 OGS game for ${args.user}…`);
    const latest = await fetchOgsLatestGame(args.user);
    ogsGameId = latest.gameId;
    console.error(`Found OGS game #${ogsGameId}: ${latest.meta.name || 'Untitled'} (${latest.meta.outcome || ''})`);
    sgfText = await fetchOgsSgf(ogsGameId);
  } else {
    console.error('Provide --user <ogs_username>, --ogs <game_id>, or --sgf <file.sgf>.');
    process.exit(1);
  }

  fs.writeFileSync(path.join(outDir, 'game.sgf'), sgfText, 'utf8');
  const game = parseSgfGame(sgfText);
  let targetColor = null;
  if (args.color === 'B' || args.color === '1') targetColor = 1;
  else if (args.color === 'W' || args.color === '2') targetColor = 2;
  else if (targetUsername) {
    if (game.black.toLowerCase() === targetUsername.toLowerCase()) targetColor = 1;
    else if (game.white.toLowerCase() === targetUsername.toLowerCase()) targetColor = 2;
  }

  console.error(`Game: ${game.black} (${game.blackRank}) vs ${game.white} (${game.whiteRank}) · ${game.moves.length} moves · Result: ${game.result || '?'} · Target: ${targetColor === 1 ? 'Black' : targetColor === 2 ? 'White' : 'Both'}`);

  const cfgPath = createTempAnalysisConfig();
  const engine = new KataGoAnalysisEngine({ bin: args.katago || 'katago', model, config: cfgPath });
  engine.start();

  const rules = game.rules.includes('chin') ? 'chinese' : 'japanese';
  const katagoMoves = game.moves.map(m => [m.colorStr, m.gtp]);

  try {
    // 2) Pass 1: Fast full-game sweep (all turns in one KataGo batch query)
    const maxSweepTurn = Math.min(game.moves.length, 240);
    const analyzeTurns = Array.from({ length: maxSweepTurn + 1 }, (_, i) => i);
    console.error(`Pass 1: Fast sweep (${analyzeTurns.length} turns @ ${args.sweepVisits} visits)…`);
    const t0 = Date.now();
    const sweepRaw = await engine.query({
      rules,
      komi: game.komi,
      boardXSize: game.size,
      boardYSize: game.size,
      initialStones: game.initialStones,
      moves: katagoMoves,
      analyzeTurns,
      maxVisits: args.sweepVisits,
    }, analyzeTurns.length);

    const sweepByTurn = new Map();
    for (const r of sweepRaw) {
      sweepByTurn.set(r.turnNumber, {
        turnNumber: r.turnNumber,
        scoreLead: r.rootInfo?.scoreLead ?? 0,
        winrate: r.rootInfo?.winrate ?? 0.5,
        topMove: r.moveInfos?.[0]?.move || '',
        topPv: (r.moveInfos?.[0]?.pv || []).slice(0, 6),
      });
    }
    console.error(`Pass 1 done in ${((Date.now() - t0) / 1000).toFixed(1)}s.`);

    const phases = summarizeGamePhases(sweepByTurn, game, targetColor);
    const { selected } = selectKeyMoments(sweepByTurn, game, {
      targetColor,
      maxMoments: args.maxMoments,
      minLoss: args.minLoss,
    });

    console.error(`Selected ${selected.length} key moments: ${selected.map(m => `Move ${m.moveNum} (−${m.scoreLoss} pts)`).join(', ')}`);

    // Optional enrichment: OJE Joseki Radar + local 101weiqi Tsumego matcher
    let josekiByMove = new Map();
    if (!args.skipOgsEnrichment && game.size === 19) {
      try {
        const ojeFetcher = createJosekiFetcher(async (id) => {
          const r = await fetch(`https://online-go.com/oje/position?id=${encodeURIComponent(id)}`);
          if (!r.ok) return null;
          return r.json();
        });
        const jFindings = await scanGameJoseki(
          game.moves.map(m => (m.xy ? m.xy : [-1, -1])),
          ojeFetcher,
          { maxMove: 72 },
        );
        for (const jf of jFindings) josekiByMove.set(jf.move_num, jf);
      } catch { /* non-fatal */ }
    }
    const tsumegoLib = game.size === 19 ? loadLocalTsumegoIndex() : null;

    // 3) Pass 2: Deep targeted analysis (+ ownership) on each key moment
    const t1 = Date.now();
    const moments = [];
    for (let idx = 0; idx < selected.length; idx++) {
      const m = selected[idx];
      console.error(`Pass 2 [${idx + 1}/${selected.length}]: Deep analysis for Move ${m.moveNum} (${m.colorStr} ${m.playedMove}) @ ${args.deepVisits} visits…`);

      const [beforeRes] = await engine.query({
        rules,
        komi: game.komi,
        boardXSize: game.size,
        boardYSize: game.size,
        initialStones: game.initialStones,
        moves: katagoMoves.slice(0, m.moveNum - 1),
        analyzeTurns: [m.moveNum - 1],
        maxVisits: args.deepVisits,
        includeOwnership: true,
      }, 1);

      const bestMoveGtp = beforeRes.moveInfos?.[0]?.move || m.bestMove;

      const [[playedRes], [bestRes]] = await Promise.all([
        engine.query({
          rules,
          komi: game.komi,
          boardXSize: game.size,
          boardYSize: game.size,
          initialStones: game.initialStones,
          moves: katagoMoves.slice(0, m.moveNum),
          analyzeTurns: [m.moveNum],
          maxVisits: args.deepVisits,
          includeOwnership: true,
        }, 1),
        engine.query({
          rules,
          komi: game.komi,
          boardXSize: game.size,
          boardYSize: game.size,
          initialStones: game.initialStones,
          moves: [...katagoMoves.slice(0, m.moveNum - 1), [m.colorStr, bestMoveGtp]],
          analyzeTurns: [m.moveNum],
          maxVisits: args.deepVisits,
          includeOwnership: true,
        }, 1),
      ]);

      // Tsumego context check at this move
      let tsumegoContext = null;
      const boardBefore = buildBoardAtMove(game, m.moveNum - 1);
      if (tsumegoLib) {
        const prevMv = m.moveNum >= 2 ? game.moves[m.moveNum - 2] : null;
        const matches = matchPosition(
          { board: boardBefore.grid, toPlay: m.color, lastMove: prevMv?.xy || null, moveNum: m.moveNum },
          tsumegoLib.problems,
          tsumegoLib.index,
          tsumegoLib.books,
          { maxResults: 1, nearLastOnly: true },
        );
        if (matches.length) {
          const tm = matches[0];
          tsumegoContext = {
            problemId: tm.problem_id,
            level: tm.level,
            qtype: tm.qtype,
            bookTitle: tm.book_title,
            region: tm.region,
            sol0: tm.sol0_human,
          };
        }
      }

      const fact = buildMomentFactSheet({
        game,
        moveNum: m.moveNum,
        beforeAnalysis: beforeRes,
        playedAnalysis: playedRes,
        bestAnalysis: bestRes,
        josekiContext: josekiByMove.get(m.moveNum) || null,
        tsumegoContext,
      });

      const svgName = `moment-${idx + 1}-move-${m.moveNum}.svg`;
      const svgPath = path.join(outDir, svgName);
      fs.writeFileSync(svgPath, renderComparisonSvg(boardBefore, fact), 'utf8');
      fact.diagramFile = svgPath;
      moments.push(fact);
    }
    console.error(`Pass 2 done in ${((Date.now() - t1) / 1000).toFixed(1)}s.`);

    // 4) Optional interactive "What-If" hypothesis queries (--whatif "42:R15,Q14")
    const whatIfResults = [];
    for (const spec of args.whatif) {
      const [mStr, seqStr] = String(spec).split(':');
      const moveNum = Number(mStr);
      const seq = (seqStr || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
      if (!Number.isInteger(moveNum) || moveNum < 1 || moveNum > game.moves.length || !seq.length) continue;

      const mv = game.moves[moveNum - 1];
      let c = mv.color;
      const appended = seq.map(gtp => {
        const pair = [c === 2 ? 'W' : 'B', gtp];
        c = 3 - c;
        return pair;
      });
      const prefix = katagoMoves.slice(0, moveNum - 1);
      const fullMoves = [...prefix, ...appended];

      const [[baseRes], [varRes]] = await Promise.all([
        engine.query({
          rules, komi: game.komi, boardXSize: game.size, boardYSize: game.size,
          initialStones: game.initialStones, moves: prefix, analyzeTurns: [prefix.length],
          maxVisits: args.deepVisits, includeOwnership: true,
        }, 1),
        engine.query({
          rules, komi: game.komi, boardXSize: game.size, boardYSize: game.size,
          initialStones: game.initialStones, moves: fullMoves, analyzeTurns: [fullMoves.length],
          maxVisits: args.deepVisits, includeOwnership: true,
        }, 1),
      ]);

      const sign = mv.color === 2 ? -1 : 1;
      const baseScore = Number(((baseRes.rootInfo?.scoreLead ?? 0) * sign).toFixed(1));
      const varScore = Number(((varRes.rootInfo?.scoreLead ?? 0) * sign).toFixed(1));
      const boardBefore = buildBoardAtMove(game, moveNum - 1);
      const varSim = simulatePv(boardBefore, [...seq, ...(varRes.moveInfos?.[0]?.pv || []).slice(0, 5)], mv.color, { maxPlies: seq.length + 5 });
      const ownDiff = analyzeOwnershipDelta(boardBefore, baseRes.ownership, varRes.ownership, mv.color);

      whatIfResults.push({
        moveNum,
        mover: mv.color === 2 ? 'White' : 'Black',
        hypothesisMoves: seq,
        scoreBefore: baseScore,
        scoreAfterHypothesis: varScore,
        scoreDiffFromBest: Number((varScore - baseScore).toFixed(1)),
        continuationPv: (varRes.moveInfos?.[0]?.pv || []).slice(0, 6),
        captures: varSim.totalCaptures,
        ownershipImpact: ownDiff,
      });
    }

    const report = {
      ogsGameId,
      ogsUrl: ogsGameId ? `https://online-go.com/game/${ogsGameId}` : null,
      sgf: sgfText,
      game: {
        black: game.black,
        blackRank: game.blackRank,
        white: game.white,
        whiteRank: game.whiteRank,
        size: game.size,
        komi: game.komi,
        rules: game.rules,
        result: game.result,
        date: game.date,
        totalMoves: game.moves.length,
      },
      targetPlayer: targetColor === 1 ? game.black : targetColor === 2 ? game.white : 'Both',
      targetColor: targetColor === 1 ? 'Black' : targetColor === 2 ? 'White' : 'Both',
      phases,
      josekiAlerts: [...josekiByMove.values()].map(j => ({
        moveNum: j.move_num,
        corner: j.corner,
        player: j.player_color === 'W' ? 'White' : 'Black',
        played: j.played_move,
        category: j.played_category,
        wiser: (j.wiser_moves || []).map(w => w.coord),
        summary: j.summary,
      })),
      moments,
      whatIfResults,
    };

    const jsonPath = path.join(outDir, 'fact-sheet.json');
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify({ ok: true, outDir, jsonPath, momentsCount: moments.length, ogsGameId }, null, 2));
  } finally {
    engine.close();
    try { fs.unlinkSync(cfgPath); } catch {}
  }
}

main().catch((err) => {
  console.error(err?.stack || err?.message || String(err));
  process.exit(1);
});
