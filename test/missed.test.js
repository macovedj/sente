import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissedLibrary, isMissedOutcome, rankMissedEntries, MAX_TOP_MISSED } from '../src/tsumego-missed.js';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeMatch(overrides = {}) {
  return {
    problem_id: 27425,
    book: 'seedling-project',
    book_title: 'Seedling Project (300 Tesuji)',
    level: '7K+',
    rank_num: -7,
    qtype: 'Tesuji',
    game_id: 1001,
    game_name: 'djmacovei vs. opp1',
    game_url: 'https://online-go.com/game/1001',
    game_date: '2026-12-20',
    move_num: 45,
    player_color: 'B',
    actual_move: 'R2',
    actual_pt: 'rr',
    sol0_human: 'S3',
    sol0_pt: 'sq',
    outcome_tag: 'PLAYED_TEXTBOOK_TRAP',
    score: 115.5,
    matched_stones: 10,
    problem_stones: 10,
    recall: 1,
    core_recall: 1,
    game_B: ['pd', 'qd'],
    game_W: ['pe', 'qe'],
    bbox: [12, 12, 18, 18],
    ...overrides,
  };
}

test('isMissedOutcome classifies traps, local misses, and tenuki only', () => {
  assert.equal(isMissedOutcome('PLAYED_TEXTBOOK_TRAP'), true);
  assert.equal(isMissedOutcome('MISSED_LOCAL'), true);
  assert.equal(isMissedOutcome('TENUKI_MISSED'), true);
  assert.equal(isMissedOutcome('PLAYED_CORRECT'), false);
  assert.equal(isMissedOutcome('LIVE_POSITION'), false);
});

test('createMissedLibrary aggregates across games, deduplicates rescans, and persists', () => {
  const storage = makeMemoryStorage();
  const lib = createMissedLibrary(storage);

  lib.recordMatches([
    makeMatch({ problem_id: 101, game_id: 1, outcome_tag: 'MISSED_LOCAL', game_date: '2026-12-10', score: 95 }),
    makeMatch({ problem_id: 101, game_id: 2, outcome_tag: 'PLAYED_TEXTBOOK_TRAP', game_date: '2026-12-15', score: 112 }),
    makeMatch({ problem_id: 102, game_id: 1, outcome_tag: 'PLAYED_TEXTBOOK_TRAP', game_date: '2026-12-18', score: 120 }),
    makeMatch({ problem_id: 103, game_id: 1, outcome_tag: 'PLAYED_CORRECT', game_date: '2026-12-18', score: 125 }),
  ]);

  // Rescan the exact same game for problem 101 — should NOT inflate miss_count
  lib.recordMatches([
    makeMatch({ problem_id: 101, game_id: 1, outcome_tag: 'PLAYED_TEXTBOOK_TRAP', game_date: '2026-12-10', score: 105 }),
  ]);

  // Reload from storage in a fresh instance to verify persistence
  const reloaded = createMissedLibrary(storage);
  const items = reloaded.list();
  assert.equal(items.length, 2);
  assert.equal(items[0].problem_id, 101);
  assert.equal(items[0].rank, 1);
  assert.equal(items[0].miss_count, 2);
  assert.equal(items[0].trap_count, 2); // upgraded game 1 from MISSED_LOCAL -> PLAYED_TEXTBOOK_TRAP
  assert.equal(items[1].problem_id, 102);
  assert.equal(items[1].miss_count, 1);

  const st = reloaded.stats({ '101': { solved: 1, failed: 0, last_result: 'ok' } });
  assert.equal(st.totalProblems, 2);
  assert.equal(st.totalMisses, 3);
  assert.equal(st.totalTraps, 3);
  assert.equal(st.distinctGames, 2);
  assert.equal(st.solvedCount, 1);
  assert.equal(st.unsolvedCount, 1);

  const unsolvedFirst = rankMissedEntries(items, { '101': { solved: 1 } }, 'unsolved');
  assert.equal(unsolvedFirst[0].problem_id, 102);
});

test('createMissedLibrary enforces Top 100 cap keeping the highest-missed problems', () => {
  const storage = makeMemoryStorage();
  const lib = createMissedLibrary(storage);
  const batch = [];
  for (let i = 1; i <= 125; i++) {
    // Problems 1..5 are missed in 3 games each; problems 6..125 in 1 game each
    const games = i <= 5 ? 3 : 1;
    for (let g = 1; g <= games; g++) {
      batch.push(makeMatch({
        problem_id: 5000 + i,
        game_id: i * 10 + g,
        outcome_tag: i <= 20 ? 'PLAYED_TEXTBOOK_TRAP' : 'MISSED_LOCAL',
        score: 90 + (i % 20),
      }));
    }
  }
  lib.recordMatches(batch);
  const items = lib.list();
  assert.equal(items.length, MAX_TOP_MISSED);
  assert.equal(items[0].miss_count, 3);
  assert.equal(items[4].miss_count, 3);
  assert.equal(items[5].miss_count, 1);
  assert.equal(items[5].trap_count, 1);
});
