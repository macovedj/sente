import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gtpToXY,
  xyToGtp,
  regionName,
  simulatePv,
  analyzeOwnershipDelta,
  selectKeyMoments,
  buildMomentFactSheet,
  parseSgfGame,
} from '../src/katago-bridge.js';
import { renderComparisonSvg } from '../src/board-diagram.js';
import { GoRules } from '../src/tsumego-engine.js';

test('gtpToXY, xyToGtp, and regionName map coordinates accurately', () => {
  assert.deepEqual(gtpToXY('Q16'), [15, 3]);
  assert.equal(xyToGtp(15, 3), 'Q16');
  assert.equal(regionName(15, 3), 'Top-Right corner');
  assert.equal(regionName(9, 9), 'Center');
  assert.equal(regionName(3, 15), 'Bottom-Left corner');
  assert.equal(regionName(9, 2), 'Top side');
});

test('simulatePv computes exact captures, liberties, and tenuki/sente detection', () => {
  const board = new GoRules(19);
  // White stone at R18 [16,1] surrounded on 3 sides by Black at Q18 [15,1], R19 [16,0], S18 [17,1]
  board.set(16, 1, 2);
  board.set(15, 1, 1);
  board.set(16, 0, 1);
  board.set(17, 1, 1);

  // Black captures at R17 [16,2], then White tenukis to D4 [3,15]
  const sim = simulatePv(board, ['R17', 'D4'], 1, { anchorXY: [16, 1] });
  assert.deepEqual(sim.totalCaptures.W, ['R18']);
  assert.equal(sim.steps[0].captured.length, 1);
  assert.equal(sim.endedInTenuki, true);
  assert.equal(sim.tenukiBy, 'W');
});

test('analyzeOwnershipDelta clusters region swings and detects group death flip', () => {
  const board = new GoRules(19);
  // Black corner group at R17 [16,2], Q17 [15,2], R16 [16,3]
  board.set(16, 2, 1);
  board.set(15, 2, 1);
  board.set(16, 3, 1);

  const ownBest = new Array(361).fill(0);
  const ownPlayed = new Array(361).fill(0);
  // In Best, Black owns Top-Right 3x3 (+0.85); in Played, White kills it (-0.80)
  for (let y = 1; y <= 3; y++) {
    for (let x = 15; x <= 17; x++) {
      ownBest[y * 19 + x] = 0.85;
      ownPlayed[y * 19 + x] = -0.80;
    }
  }

  const clusters = analyzeOwnershipDelta(board, ownBest, ownPlayed, 1);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].region, 'Top-Right corner');
  assert.equal(clusters[0].kind, 'loss');
  assert.equal(clusters[0].statusFlip, 'MOVER_GROUP_DIED');
  assert.ok(clusters[0].pointSwing > 12);
  assert.ok(clusters[0].affectedBlackStones.includes('R17'));
});

test('selectKeyMoments spaces out mistakes and buildMomentFactSheet + SVG render cleanly', () => {
  const sgf = '(;GM[1]FF[4]SZ[19]KM[6.5]PB[djmacovei]PW[opp]BR[8k]WR[8k]RE[W+4.5];B[pd];W[dd];B[pp];W[dp];B[qf];W[nc];B[rd])';
  const game = parseSgfGame(sgf);
  assert.equal(game.moves.length, 7);

  const sweep = new Map([
    [0, { turnNumber: 0, scoreLead: 0, winrate: 0.5, topMove: 'Q16' }],
    [1, { turnNumber: 1, scoreLead: 0, winrate: 0.5, topMove: 'D16' }],
    [2, { turnNumber: 2, scoreLead: 0, winrate: 0.5, topMove: 'Q4' }],
    [3, { turnNumber: 3, scoreLead: 0, winrate: 0.5, topMove: 'D4' }],
    [4, { turnNumber: 4, scoreLead: 0, winrate: 0.5, topMove: 'R14' }],
    [5, { turnNumber: 5, scoreLead: 0, winrate: 0.5, topMove: 'O17' }],
    [6, { turnNumber: 6, scoreLead: 0.2, winrate: 0.51, topMove: 'D6' }],
    [7, { turnNumber: 7, scoreLead: -5.4, winrate: 0.28, topMove: 'D6' }],
  ]);

  const { selected } = selectKeyMoments(sweep, game, { targetColor: 1, minLoss: 2.5 });
  assert.equal(selected.length, 1);
  assert.equal(selected[0].moveNum, 7);
  assert.equal(selected[0].playedMove, 'S16');

  const own = new Array(361).fill(0);
  const fact = buildMomentFactSheet({
    game,
    moveNum: 7,
    beforeAnalysis: {
      rootInfo: { scoreLead: 0.2, winrate: 0.51 },
      moveInfos: [{ move: 'D6', scoreLead: 0.2, pv: ['D6', 'F3', 'C8'] }],
      ownership: own,
    },
    playedAnalysis: {
      rootInfo: { scoreLead: -5.4, winrate: 0.28 },
      moveInfos: [{ move: 'D6', scoreLead: -5.4, pv: ['D6', 'C6', 'C5'] }],
      ownership: own,
    },
    bestAnalysis: {
      rootInfo: { scoreLead: 0.2, winrate: 0.51 },
      ownership: own,
    },
  });

  assert.equal(fact.scoreLoss, 5.6);
  assert.ok(fact.conceptTags.includes('OVER_RESPONDED_TENUKI_AVAILABLE'));

  const boardBefore = new GoRules(19);
  const svg = renderComparisonSvg(boardBefore, fact);
  assert.match(svg, /^<svg /);
  assert.match(svg, /Move 7 Played: Black S16/);
  assert.match(svg, /Wiser Choice: Black D6/);
});
