import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GoRules,
  TsumegoSession,
  parseSgfMainline,
  transformXY,
  invTransformXY,
  ptToXY,
  xyToHuman,
} from '../src/tsumego-engine.js';
import { buildProblemIndex, matchGame, matchPosition } from '../src/tsumego-matcher.js';

test('dihedral symmetries round-trip cleanly across all 8 transforms', () => {
  for (let sym = 0; sym < 8; sym++) {
    for (const [x, y] of [[0, 0], [3, 15], [16, 2], [9, 9], [18, 17]]) {
      const [tx, ty] = transformXY(x, y, sym, 19);
      const [rx, ry] = invTransformXY(tx, ty, sym, 19);
      assert.deepEqual([rx, ry], [x, y]);
    }
  }
});

test('parseSgfMainline handles nested OGS branches, comments, and AB/AW setup', () => {
  const sgf = '(;GM[1]SZ[19]AB[dd][pp]AW[dp]C[ignored [;B[aa]]](;B[pd](;W[dc](;B[pq]))(;W[zz]))(;B[aa]))';
  const { ab, aw, moves } = parseSgfMainline(sgf, 19);
  assert.deepEqual(ab, [[3, 3], [15, 15]]);
  assert.deepEqual(aw, [[3, 15]]);
  assert.deepEqual(moves, [['B', 15, 3], ['W', 3, 2], ['B', 15, 16]]);
});

test('GoRules captures surrounded stones and blocks suicide', () => {
  const b = new GoRules(9);
  b.set(0, 0, 2);
  b.set(1, 0, 1);
  assert.equal(b.isLegal(0, 1, 1), true);
  const res = b.play(0, 1, 1);
  assert.equal(res.ok, true);
  assert.deepEqual(res.captured, [[0, 0]]);
  assert.equal(b.get(0, 0), 0);
  // Playing White back into 0,0 is suicide
  assert.equal(b.isLegal(0, 0, 2), false);
  assert.equal(b.play(0, 0, 2).ok, false);
});

test('TsumegoSession solves with andata opponent replies and randomized orientation', () => {
  const prob = {
    id: 99999,
    book: 'seedling-project',
    level: '7K',
    qtype: 'Tesuji',
    lu: 19,
    blackfirst: true,
    B: ['pd', 'qd'],
    W: ['pe', 'qe'],
    best_line: ['rd', 're', 'sd'],
  };
  const andata = {
    '0': { subs: [1, 4] },
    '1': { pt: 'rd', subs: [2], o: 1 },
    '2': { pt: 're', subs: [3], o: 1 },
    '3': { pt: 'sd', o: 1 },
    '4': { pt: 'od', subs: [5], f: 1 },
    '5': { pt: 'rd', f: 1 },
  };
  let recorded = null;
  const session = new TsumegoSession(prob, {
    andata,
    sym: 5,
    colorSwapped: true,
    soundEnabled: false,
    onFinish: (id, result) => { recorded = { id, result }; },
  });
  assert.equal(session.firstColor, 2); // swapped from Black -> White
  const [x1, y1] = session.toDisplay('rd');
  assert.equal(session.playUserMove(x1, y1), true);
  assert.equal(session.status, 'playing');
  assert.equal(session.movesPlayed.length, 2); // player + opponent reply 're'
  const [x2, y2] = session.toDisplay('sd');
  assert.equal(session.playUserMove(x2, y2), true);
  assert.equal(session.status, 'ok');
  assert.deepEqual(recorded, { id: 99999, result: 'ok' });

  // Test wrong branch refutation
  session.reset();
  const [wx, wy] = session.toDisplay('od');
  session.playUserMove(wx, wy);
  assert.equal(session.status, 'fail');
  assert.equal(session.movesPlayed.length, 2);
});

test('packed 101weiqi index loads cleanly and matches a synthetic corner game', () => {
  const lib = JSON.parse(readFileSync(new URL('../data/tsumego/index.json', import.meta.url), 'utf8'));
  assert.equal(lib.books.length, 7);
  assert.equal(lib.problems.length, 5635);
  const sample = lib.problems.find(p => p.id === 27425);
  assert.ok(sample);
  const bookBySlug = Object.fromEntries(lib.books.map(b => [b.slug, b]));
  const idx = buildProblemIndex([sample]);
  assert.equal(idx.stats.corner, 1);

  // Build an SGF containing sample's initial stones plus 14 filler moves far away in the opposite corner and wrong_first[0]
  const ab = sample.B.map(pt => `[${pt}]`).join('');
  const aw = sample.W.map(pt => `[${pt}]`).join('');
  const wrongPt = sample.wrong_first[0];
  const filler = [
    'B[dd]', 'W[dp]', 'B[dj]', 'W[jd]', 'B[jj]', 'W[jp]',
    'B[ed]', 'W[ep]', 'B[fd]', 'W[fp]', 'B[df]', 'W[ef]', 'B[gd]', 'W[gp]',
  ];
  const turn = sample.blackfirst ? 'B' : 'W';
  const opp = sample.blackfirst ? 'W' : 'B';
  const moves = filler.map(m => `;${m}`).join('');
  const sgf = `(;GM[1]SZ[19]AB${ab}AW${aw}${moves};${turn}[${wrongPt}];${opp}[aa])`;
  const game = {
    id: 123456,
    name: 'Synthetic Test',
    url: 'https://online-go.com/game/123456',
    ended: '2026-12-20T00:00:00Z',
    outcome: 'Resignation',
    won: false,
    player_color: turn,
  };
  const matches = matchGame(game, sgf, [sample], idx, bookBySlug, -8);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].problem_id, 27425);
  assert.equal(matches[0].outcome_tag, 'PLAYED_TEXTBOOK_TRAP');
  assert.equal(xyToHuman(...ptToXY(sample.best_line[0])), matches[0].sol0_human);
});

test('matchPosition detects a live mid-game tsumego with symmetry, color swap, and last-move proximity', () => {
  const lib = JSON.parse(readFileSync(new URL('../data/tsumego/index.json', import.meta.url), 'utf8'));
  const sample = lib.problems.find(p => p.id === 27425);
  assert.ok(sample);
  const bookBySlug = Object.fromEntries(lib.books.map(b => [b.slug, b]));
  const idx = buildProblemIndex([sample]);

  // Place sample rotated 180 degrees (sym=2) and color-swapped onto a live 19x19 flat board
  const flat = new Int8Array(19 * 19);
  for (const pt of sample.B) {
    const [x, y] = transformXY(...ptToXY(pt), 2, 19);
    flat[y * 19 + x] = 2; // swapped Black -> White
  }
  for (const pt of sample.W) {
    const [x, y] = transformXY(...ptToXY(pt), 2, 19);
    flat[y * 19 + x] = 1; // swapped White -> Black
  }
  const toPlay = sample.blackfirst ? 2 : 1;
  const [sx, sy] = transformXY(...ptToXY(sample.best_line[0]), 2, 19);
  const lastMove = [Math.max(0, sx - 1), sy];

  const found = matchPosition(
    { board: flat, toPlay, lastMove, moveNum: 42 },
    [sample],
    idx,
    bookBySlug,
    { targetRankNum: -8 },
  );
  assert.equal(found.length, 1);
  assert.equal(found[0].problem_id, 27425);
  assert.equal(found[0].outcome_tag, 'LIVE_POSITION');
  assert.equal(found[0].color_swapped, true);
  assert.equal(found[0].near_last, true);
  assert.equal(found[0].move_num, 42);
  assert.equal(found[0].sol0_human, xyToHuman(sx, sy));
  assert.match(found[0].region, /corner|side|Center/);

  // Non-19x19 boards and sparse boards return no matches
  const small9 = Array.from({ length: 9 }, () => Array(9).fill(0));
  assert.deepEqual(matchPosition({ board: small9, toPlay: 1 }, [sample], idx, bookBySlug), []);
  assert.deepEqual(matchPosition({ board: new Int8Array(361), toPlay: 1 }, [sample], idx, bookBySlug), []);

  // Occupying the solution intersection suppresses the match
  flat[sy * 19 + sx] = toPlay;
  assert.deepEqual(matchPosition({ board: flat, toPlay, lastMove, moveNum: 43 }, [sample], idx, bookBySlug), []);
});

test('matchPosition runs quickly against the full 5,635-problem index on a live 2D board', () => {
  const lib = JSON.parse(readFileSync(new URL('../data/tsumego/index.json', import.meta.url), 'utf8'));
  const sample = lib.problems.find(p => p.id === 27425);
  const bookBySlug = Object.fromEntries(lib.books.map(b => [b.slug, b]));
  const idx = buildProblemIndex(lib.problems);

  const board = Array.from({ length: 19 }, () => Array(19).fill(0));
  for (const pt of sample.B) { const [x, y] = ptToXY(pt); board[y][x] = 1; }
  for (const pt of sample.W) { const [x, y] = ptToXY(pt); board[y][x] = 2; }
  const toPlay = sample.blackfirst ? 1 : 2;
  const [sx, sy] = ptToXY(sample.best_line[0]);

  const found = matchPosition(
    { board, toPlay, lastMove: [sx, sy], moveNum: 28 },
    lib.problems,
    idx,
    bookBySlug,
    { targetRankNum: -8, maxResults: 3 },
  );
  assert.ok(found.length >= 1);
  assert.ok(found.some(m => m.problem_id === 27425));
});
