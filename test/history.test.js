import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameHistory, mergeRadarFindings, formatHistoryDate } from '../src/history.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

test('createGameHistory persists local and OGS games, skips empty games, and orders newest first', () => {
  const store = memoryStorage();
  const h = createGameHistory(store);

  // Empty 0-move game is not added
  assert.equal(h.upsertGame({ id: 'local:empty', source: 'local', size: 19, moves: [] }, 1000), null);
  assert.equal(h.list().length, 0);

  // Add a local game and an OGS game
  h.upsertGame({
    id: 'local:g1',
    source: 'local',
    size: 19,
    name: 'Practice game',
    moves: [[3, 3], [15, 15]],
    startedAt: 1000,
    updatedAt: 2000,
  }, 2000);
  h.upsertGame({
    id: 'ogs:4242',
    source: 'ogs',
    ogsId: 4242,
    url: 'https://online-go.com/game/4242',
    size: 19,
    name: 'Evening match',
    black: 'alice',
    white: 'bob',
    moves: [[3, 3], [15, 15], [3, 15]],
    status: 'Finished',
    startedAt: 1500,
    updatedAt: 3000,
  }, 3000);

  // Reload from storage into a fresh instance
  const h2 = createGameHistory(store);
  const games = h2.list();
  assert.equal(games.length, 2);
  assert.equal(games[0].id, 'ogs:4242');
  assert.equal(games[0].black, 'alice');
  assert.equal(games[0].moveCount, 3);
  assert.equal(games[1].id, 'local:g1');
  assert.equal(games[1].moveCount, 2);
});

test('recordFindings merges radar findings, deduplicates per problem_id, and updates stats', () => {
  const store = memoryStorage();
  const h = createGameHistory(store);

  const snap = {
    id: 'local:g1',
    source: 'local',
    size: 19,
    name: 'Practice game',
    moves: [[15, 3], [3, 15], [3, 3], [15, 15], [16, 5]],
    startedAt: 1000,
    updatedAt: 2000,
  };
  h.upsertGame(snap, 2000);

  const r1 = h.recordFindings('local:g1', snap, [
    {
      problem_id: 27425,
      move_num: 22,
      to_play: 'B',
      near_last: false,
      region: 'Upper-right corner',
      level: '7K',
      qtype: 'Life & Death',
      book: 'seedling-project',
      book_title: 'Seedling Project',
      score: 94.5,
      matched_stones: 9,
      problem_stones: 10,
      recall: 0.9,
      sol0_human: 'R16',
      bbox: [13, 0, 18, 6],
    },
  ], 2100);
  assert.equal(r1.changed, true);
  assert.equal(r1.game.findings.length, 1);

  // Same problem_id detected closer to the last move supersedes the earlier one
  const r2 = h.recordFindings('local:g1', snap, [
    {
      problem_id: 27425,
      move_num: 24,
      to_play: 'B',
      near_last: true,
      region: 'Upper-right corner',
      level: '7K',
      qtype: 'Life & Death',
      book: 'seedling-project',
      book_title: 'Seedling Project',
      score: 96.2,
      matched_stones: 10,
      problem_stones: 10,
      recall: 1.0,
      sol0_human: 'R16',
      bbox: [13, 0, 18, 6],
    },
    {
      problem_id: 10012,
      move_num: 18,
      to_play: 'W',
      near_last: true,
      region: 'Lower-left corner',
      level: '8K',
      qtype: 'Tesuji',
      book: 'seedling-project',
      book_title: 'Seedling Project',
      score: 91.0,
      matched_stones: 7,
      problem_stones: 8,
      recall: 0.875,
      sol0_human: 'C4',
      bbox: [0, 12, 6, 18],
    },
  ], 2200);

  assert.equal(r2.changed, true);
  assert.equal(r2.game.findings.length, 2);
  // Sorted chronologically by move_num
  assert.equal(r2.game.findings[0].problem_id, 10012);
  assert.equal(r2.game.findings[0].move_num, 18);
  assert.equal(r2.game.findings[1].problem_id, 27425);
  assert.equal(r2.game.findings[1].move_num, 24);
  assert.equal(r2.game.findings[1].near_last, true);

  // Lower-scoring duplicate does not trigger an unnecessary update
  const r3 = h.recordFindings('local:g1', snap, [
    { problem_id: 27425, move_num: 26, near_last: false, score: 90.0 },
  ], 2300);
  assert.equal(r3.changed, false);

  assert.deepEqual(h.stats(), { totalGames: 1, gamesWithFindings: 1, totalFindings: 2, tsumegoFindings: 2, josekiFindings: 0 });

  // Record a wiser joseki finding on the same game
  const rj = h.recordJosekiFindings('local:g1', snap, [
    {
      id: 'jos_NE_3_15467',
      corner: 'Top-Right',
      corner_key: 'NE',
      move_num: 3,
      player_color: 'B',
      played_move: 'R15',
      played_xy: [16, 4],
      played_category: 'MISTAKE',
      parent_node_id: '15467',
      sym: 0,
      color_swapped: false,
      wiser_moves: [{ coord: 'O17', xy: [13, 2], category: 'IDEAL', node_id: '15500', label: '1' }],
      summary: 'Overplay in the corner.',
      bbox: [12, 0, 18, 6],
    },
  ], 2400);
  assert.equal(rj.changed, true);
  assert.equal(rj.game.josekiFindings.length, 1);
  assert.deepEqual(h.stats(), { totalGames: 1, gamesWithFindings: 1, totalFindings: 3, tsumegoFindings: 2, josekiFindings: 1 });

  // Remove game clears it from storage
  h.remove('local:g1');
  assert.equal(h.list().length, 0);
  assert.deepEqual(h.stats(), { totalGames: 0, gamesWithFindings: 0, totalFindings: 0, tsumegoFindings: 0, josekiFindings: 0 });
});

test('mergeRadarFindings and formatHistoryDate handle edge cases cleanly', () => {
  const { findings } = mergeRadarFindings([], [{ problem_id: 'bad' }, { problem_id: 55, move_num: 12, score: 92 }], 'local:x');
  assert.equal(findings.length, 1);
  assert.equal(findings[0].problem_id, 55);

  const now = 1_750_000_000_000;
  assert.equal(formatHistoryDate(now - 10_000, now), 'Just now');
  assert.equal(formatHistoryDate(now - 12 * 60_000, now), '12m ago');
  assert.equal(formatHistoryDate(now - 3 * 3_600_000, now), '3h ago');
  assert.equal(formatHistoryDate(now - 2 * 86_400_000, now), '2d ago');
});
