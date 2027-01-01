import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSgfFromMoves, shouldPromptPostGameReview } from '../src/postgame.js';
import { parseSgfGame } from '../src/katago-bridge.js';

test('buildSgfFromMoves produces valid SGF including passes that parseSgfGame round-trips', () => {
  const sgf = buildSgfFromMoves({
    size: 19,
    komi: 6.5,
    rules: 'japanese',
    black: 'djmacovei',
    white: 'friend',
    moves: [[15, 3], [3, 15], [15, 15], [3, 3], [-1, -1], [-1, -1]],
  });
  const parsed = parseSgfGame(sgf);
  assert.equal(parsed.size, 19);
  assert.equal(parsed.komi, 6.5);
  assert.equal(parsed.black, 'djmacovei');
  assert.equal(parsed.white, 'friend');
  assert.equal(parsed.moves.length, 6);
  assert.equal(parsed.moves[0].gtp, 'Q16');
  assert.equal(parsed.moves[4].gtp, 'pass');
  assert.equal(parsed.moves[5].gtp, 'pass');
});

test('shouldPromptPostGameReview triggers only once on live finish transitions with >= 4 moves', () => {
  const prompted = new Set();

  // Already finished when opened (historical game) -> do NOT prompt
  assert.equal(shouldPromptPostGameReview({ gameId: 'ogs:1', wasFinished: true, isFinished: true, moveCount: 80, promptedIds: prompted }), false);

  // Too short (< 4 moves) -> do NOT prompt
  assert.equal(shouldPromptPostGameReview({ gameId: 'local:short', wasFinished: false, isFinished: true, moveCount: 2, promptedIds: prompted }), false);

  // Live transition to finished with >= 4 moves -> prompt!
  assert.equal(shouldPromptPostGameReview({ gameId: 'ogs:99', wasFinished: false, isFinished: true, moveCount: 42, promptedIds: prompted }), true);
  prompted.add('ogs:99');

  // Same game won't prompt twice
  assert.equal(shouldPromptPostGameReview({ gameId: 'ogs:99', wasFinished: false, isFinished: true, moveCount: 42, promptedIds: prompted }), false);
});
