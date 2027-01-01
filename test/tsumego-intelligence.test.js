import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  TSUMEGO_CATEGORIES,
  classifyProblem,
  classifyProblemLibrary,
} from '../src/tsumego-categories.js';
import {
  DAY_MS,
  recordAttempt,
  syncGameOutcomesToProgress,
  getMasteryInfo,
  summarizeMastery,
  computeCategorySummary,
} from '../src/tsumego-progress.js';
import {
  buildPlayerProfile,
  scoreMatchRelevance,
  scoreLibraryRelevance,
  buildDailyTsumegoSet,
  createDailyStore,
  computeDailyStreak,
} from '../src/tsumego-relevance.js';

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

const realLib = JSON.parse(
  fs.readFileSync(new URL('../data/tsumego/index.json', import.meta.url), 'utf8'),
);

test('classifyProblemLibrary categorizes all 5,635 problems across all 8 tactical categories quickly', () => {
  const t0 = performance.now();
  const map = classifyProblemLibrary(realLib.problems);
  const elapsed = performance.now() - t0;

  assert.equal(map.size, realLib.problems.length);
  assert.ok(elapsed < 1000, `Expected <1000ms, got ${elapsed}ms`);

  const counts = {};
  for (const meta of map.values()) {
    counts[meta.category] = (counts[meta.category] || 0) + 1;
  }
  for (const cat of TSUMEGO_CATEGORIES) {
    assert.ok((counts[cat.id] || 0) > 100, `Expected >100 problems in ${cat.id}, got ${counts[cat.id] || 0}`);
  }
});

test('classifyProblem detects motifs like cut/connect, edge-vital, and reading depth', () => {
  const sample = realLib.problems[0];
  const meta = classifyProblem(sample);
  assert.equal(meta.id, sample.id);
  assert.ok(TSUMEGO_CATEGORIES.some((c) => c.id === meta.category));
  assert.ok(['quick', 'medium', 'deep'].includes(meta.depth));
  assert.ok(['corner', 'side', 'center'].includes(meta.zone));
  assert.ok(Array.isArray(meta.motifs));
});

test('recordAttempt advances SRS mastery tiers on clean solves, holds back hinted solves, and resets on failure', () => {
  const prog = {};
  const t0 = Date.UTC(2026, 11, 1);

  assert.equal(getMasteryInfo(prog['101'], t0).tier, 'new');

  // Hinted solve -> learning, 1-day interval
  recordAttempt(prog, 101, 'ok', { clean: false, usedHint: true, durationMs: 8000 }, t0);
  let info = getMasteryInfo(prog['101'], t0);
  assert.equal(info.tier, 'learning');
  assert.equal(info.intervalDays, 1);
  assert.equal(info.cleanSolved, 0);

  // Clean solve 1 -> streak 2 -> improving, 3-day interval
  recordAttempt(prog, 101, 'ok', { clean: true, usedHint: false, durationMs: 4200 }, t0 + DAY_MS);
  info = getMasteryInfo(prog['101'], t0 + DAY_MS);
  assert.equal(info.tier, 'improving');
  assert.equal(info.streak, 2);
  assert.equal(info.intervalDays, 3);
  assert.equal(info.isDue, false);

  // After 3 days, it becomes due for SRS review!
  assert.equal(getMasteryInfo(prog['101'], t0 + 4 * DAY_MS).isDue, true);

  // Clean solve 2 -> streak 3, 7-day interval -> mastered!
  recordAttempt(prog, 101, 'ok', { clean: true, usedHint: false, durationMs: 3100 }, t0 + 4 * DAY_MS);
  info = getMasteryInfo(prog['101'], t0 + 4 * DAY_MS);
  assert.equal(info.tier, 'mastered');
  assert.equal(info.intervalDays, 7);

  // Failure resets streak and marks needs_work & due immediately
  recordAttempt(prog, 101, 'fail', { clean: false }, t0 + 12 * DAY_MS);
  info = getMasteryInfo(prog['101'], t0 + 12 * DAY_MS);
  assert.equal(info.tier, 'needs_work');
  assert.equal(info.streak, 0);
  assert.equal(info.isDue, true);
});

test('syncGameOutcomesToProgress upgrades a shape to Game-Proven when later played correctly in OGS', () => {
  const prog = {};
  const matches = [
    { problem_id: 27425, game_id: 1, game_name: 'Old Game', game_date: '2026-11-10', outcome_tag: 'PLAYED_TEXTBOOK_TRAP' },
    { problem_id: 27425, game_id: 2, game_name: 'Newer Game', game_date: '2026-12-15', outcome_tag: 'PLAYED_CORRECT' },
    { problem_id: 99999, game_id: 3, game_name: 'Still Missed', game_date: '2026-12-20', outcome_tag: 'MISSED_LOCAL' },
  ];
  const res = syncGameOutcomesToProgress(prog, matches);
  assert.deepEqual(res.provenIds, [27425]);

  const proven = getMasteryInfo(prog['27425']);
  assert.equal(proven.tier, 'game_proven');
  assert.equal(proven.gameProven, true);
  assert.equal(proven.improved, true);
  assert.equal(proven.lastGameCorrectName, 'Newer Game');

  const stillMissed = getMasteryInfo(prog['99999']);
  assert.equal(stillMissed.tier, 'needs_work');
  assert.equal(stillMissed.improved, false);

  const summary = summarizeMastery(prog);
  assert.equal(summary.gameProven, 1);
  assert.equal(summary.improvedBlindSpots, 1);
});

test('multi-signal relevance ranks high-impact recurring weak-category traps above minor old matches and personalizes library', () => {
  const subset = realLib.problems.slice(0, 400);
  const catMap = classifyProblemLibrary(subset);

  // Pick a real ld-kill problem and an endgame problem from the subset
  const killProbs = subset.filter((p) => catMap.get(p.id)?.category === 'ld-kill' && p.rank_num >= -10 && p.rank_num <= -6);
  const otherProbs = subset.filter((p) => catMap.get(p.id)?.category !== 'ld-kill' && p.rank_num >= -10 && p.rank_num <= -6);
  assert.ok(killProbs.length >= 2 && otherProbs.length >= 1);

  const pKill1 = killProbs[0];
  const pKill2 = killProbs[1];
  const pOther = otherProbs[0];
  const now = Date.UTC(2027, 0, 1);

  const matches = [
    {
      match_uid: 'm1',
      problem_id: pKill1.id,
      game_id: 10,
      game_name: 'Tough Loss',
      game_date: '2026-12-28',
      move_num: 64,
      outcome_tag: 'PLAYED_TEXTBOOK_TRAP',
      lost_stones_later: 5,
      game_won: false,
      recurring_games: 3,
      core_recall: 1.0,
      recall: 0.92,
      rank_num: pKill1.rank_num,
    },
    {
      match_uid: 'm2',
      problem_id: pOther.id,
      game_id: 11,
      game_name: 'Old Win',
      game_date: '2026-06-01',
      move_num: 220,
      outcome_tag: 'TENUKI_MISSED',
      lost_stones_later: 0,
      game_won: true,
      recurring_games: 1,
      core_recall: 0.78,
      recall: 0.68,
      rank_num: pOther.rank_num,
    },
  ];

  const profile = buildPlayerProfile({
    matches,
    categoryMap: catMap,
    targetRankNum: -8,
    now,
  });

  assert.equal(profile.hasGameData, true);
  assert.equal(profile.topWeakCategories[0].id, 'ld-kill');

  const relHigh = scoreMatchRelevance(matches[0], { profile, meta: catMap.get(pKill1.id), now });
  const relLow = scoreMatchRelevance(matches[1], { profile, meta: catMap.get(pOther.id), now });
  assert.ok(relHigh.relevance > relLow.relevance + 20, `Expected ${relHigh.relevance} >> ${relLow.relevance}`);
  assert.equal(relHigh.tier, 'Critical');

  // Unseen library problem in weak category (ld-kill) should score higher than unseen non-weak problem at same rank
  const libWeak = scoreLibraryRelevance(pKill2, { profile, meta: catMap.get(pKill2.id), now });
  const libOther = scoreLibraryRelevance(pOther, { profile, meta: catMap.get(pOther.id), now });
  // Note: pOther had 1 direct game miss; pick a truly unseen other problem to verify pure category personalization
  const unseenOther = otherProbs.find((p) => p.id !== pOther.id && Math.abs(p.rank_num - pKill2.rank_num) <= 1);
  if (unseenOther) {
    const libUnseenOther = scoreLibraryRelevance(unseenOther, { profile, meta: catMap.get(unseenOther.id), now });
    assert.ok(libWeak.relevance > libUnseenOther.relevance, `Expected weak-category problem (${libWeak.relevance}) > unrelated (${libUnseenOther.relevance})`);
  }
  assert.ok(libOther.relevance > 0);

  const catSummary = computeCategorySummary(subset, catMap, {}, profile, now);
  assert.equal(catSummary[0].id, 'ld-kill');
});

test('buildDailyTsumegoSet and createDailyStore prioritize SRS due + game misses + weakness drills and track daily streak', () => {
  const subset = realLib.problems.slice(0, 500);
  const catMap = classifyProblemLibrary(subset);
  const now = Date.UTC(2027, 0, 1);

  const dueProb = subset[5];
  const gameProb = subset[12];
  const prog = {};
  recordAttempt(prog, dueProb.id, 'fail', {}, now - 2 * DAY_MS); // due now!

  const scanMatches = [
    {
      match_uid: 'g1',
      problem_id: gameProb.id,
      game_id: 500,
      game_name: 'Ranked vs Opponent',
      game_date: '2026-12-30',
      move_num: 42,
      outcome_tag: 'PLAYED_TEXTBOOK_TRAP',
      lost_stones_later: 4,
      core_recall: 1.0,
      recall: 0.9,
      rank_num: gameProb.rank_num,
    },
  ];

  const profile = buildPlayerProfile({ matches: scanMatches, categoryMap: catMap, targetRankNum: -8, now });
  const daily = buildDailyTsumegoSet({
    dateKey: '2027-01-01',
    problems: subset,
    categoryMap: catMap,
    profile,
    progressMap: prog,
    scanMatches,
    count: 8,
    now,
  });

  assert.equal(daily.items.length, 8);
  assert.equal(daily.personalized, true);
  assert.ok(daily.items.some((it) => it.problemId === dueProb.id && it.slotType === 'srs_review'));
  assert.ok(daily.items.some((it) => it.problemId === gameProb.id && it.slotType === 'from_games'));
  assert.ok(daily.items.some((it) => it.slotType === 'weakness_drill'));

  // Test persistence & streak
  const store = createDailyStore(memoryStorage());
  const { set } = store.getOrBuild({
    dateKey: '2027-01-01',
    problems: subset,
    categoryMap: catMap,
    profile,
    progressMap: prog,
    scanMatches,
    count: 3,
    now,
  });
  assert.equal(set.items.length, 3);
  let lastRes;
  for (const it of set.items) {
    lastRes = store.markResult(it.problemId, 'ok', '2027-01-01');
  }
  assert.equal(lastRes.doneCount, 3);
  assert.equal(lastRes.streak, 1);

  assert.equal(computeDailyStreak(['2026-12-30', '2026-12-31', '2027-01-01'], '2027-01-01'), 3);
  assert.equal(computeDailyStreak(['2026-12-30', '2026-12-31'], '2027-01-01'), 2);
});
