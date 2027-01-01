// Mastery progression, spaced repetition (SRS), and real-game proof tracking for tsumego
import { TSUMEGO_CATEGORIES } from './tsumego-categories.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
const SRS_LADDER_DAYS = [1, 3, 7, 14, 30, 60];
const MAX_HISTORY_ENTRIES = 12;

export const MASTERY_TIERS = {
  new: { id: 'new', label: 'New', rank: 0 },
  needs_work: { id: 'needs_work', label: 'Needs Work', rank: 1 },
  learning: { id: 'learning', label: 'Learning', rank: 2 },
  improving: { id: 'improving', label: 'Improving', rank: 3 },
  mastered: { id: 'mastered', label: 'Mastered', rank: 4 },
  game_proven: { id: 'game_proven', label: 'Game-Proven ★', rank: 5 },
};

export function normalizeProgressEntry(raw) {
  const e = raw && typeof raw === 'object' ? raw : {};
  return {
    solved: Number(e.solved) || 0,
    failed: Number(e.failed) || 0,
    clean_solved: Number(e.clean_solved) || (Number(e.solved) > 0 && e.clean_solved === undefined ? Number(e.solved) : 0),
    streak: Number(e.streak) || (e.last_result === 'ok' && e.streak === undefined ? 1 : 0),
    best_streak: Number(e.best_streak) || Number(e.streak) || (Number(e.solved) > 0 ? 1 : 0),
    last_result: e.last_result === 'ok' || e.last_result === 'fail' ? e.last_result : '',
    updated_at: Number(e.updated_at) || 0,
    interval_days: Number(e.interval_days) || 0,
    due_at: Number(e.due_at) || 0,
    ease: Number.isFinite(Number(e.ease)) ? Number(e.ease) : 2.2,
    history: Array.isArray(e.history) ? e.history.slice(-MAX_HISTORY_ENTRIES) : [],
    // Real-game transfer tracking
    game_misses: Number(e.game_misses) || 0,
    game_correct: Number(e.game_correct) || 0,
    game_proven: Boolean(e.game_proven),
    last_game_miss_date: String(e.last_game_miss_date || ''),
    last_game_correct_date: String(e.last_game_correct_date || ''),
    last_game_correct_name: String(e.last_game_correct_name || ''),
  };
}

/**
 * Record an interactive solve or failure attempt and advance spaced-repetition schedule.
 * meta: { clean?: boolean, usedHint?: boolean, durationMs?: number }
 */
export function recordAttempt(progressMap, problemId, result, meta = {}, now = Date.now()) {
  const key = String(problemId);
  const cur = normalizeProgressEntry(progressMap[key]);
  const isOk = result === 'ok';
  const usedHint = Boolean(meta.usedHint);
  const clean = isOk && (meta.clean !== undefined ? Boolean(meta.clean) : !usedHint);
  const durationMs = Number.isFinite(Number(meta.durationMs)) ? Math.max(0, Math.round(Number(meta.durationMs))) : null;

  if (isOk) {
    cur.solved += 1;
    if (clean) {
      cur.clean_solved += 1;
      cur.streak += 1;
      if (cur.streak > cur.best_streak) cur.best_streak = cur.streak;
      // Advance along SRS ladder
      const idx = Math.min(SRS_LADDER_DAYS.length - 1, Math.max(0, cur.streak - 1));
      const baseDays = SRS_LADDER_DAYS[idx];
      cur.interval_days = cur.interval_days >= baseDays
        ? Math.min(90, Math.round(cur.interval_days * cur.ease))
        : baseDays;
      cur.ease = Math.min(2.6, Math.round((cur.ease + 0.08) * 100) / 100);
    } else {
      // Solved with a hint or after peeking: keep streak modest and re-check tomorrow
      cur.streak = Math.max(1, Math.min(cur.streak, 1));
      cur.interval_days = 1;
    }
    cur.due_at = now + cur.interval_days * DAY_MS;
    cur.last_result = 'ok';
  } else {
    cur.failed += 1;
    cur.streak = 0;
    cur.interval_days = 1;
    cur.ease = Math.max(1.5, Math.round((cur.ease - 0.2) * 100) / 100);
    // Due right away for spaced re-drill (same day / next session)
    cur.due_at = now;
    cur.last_result = 'fail';
  }

  cur.updated_at = now;
  cur.history = [
    ...cur.history,
    { at: now, result: isOk ? 'ok' : 'fail', clean, usedHint, ...(durationMs !== null ? { ms: durationMs } : {}) },
  ].slice(-MAX_HISTORY_ENTRIES);

  progressMap[key] = cur;
  return cur;
}

/**
 * Sync real OGS / history game matches into progress entries to track:
 * - how many games a problem was missed vs played correctly
 * - "Game-Proven": previously missed in a game (or practiced) and subsequently played correctly in a newer real game!
 */
export function syncGameOutcomesToProgress(progressMap, matches = []) {
  if (!Array.isArray(matches) || !matches.length) return { provenIds: [], updated: 0 };

  const byPid = new Map();
  for (const m of matches) {
    if (!m || !Number.isFinite(Number(m.problem_id))) continue;
    const pid = Number(m.problem_id);
    if (m.outcome_tag === 'LIVE_POSITION') continue;
    let list = byPid.get(pid);
    if (!list) { list = []; byPid.set(pid, list); }
    list.push(m);
  }

  const provenIds = [];
  let updated = 0;

  for (const [pid, list] of byPid.entries()) {
    const key = String(pid);
    const existing = progressMap[key] ? normalizeProgressEntry(progressMap[key]) : null;
    let misses = 0;
    let corrects = 0;
    let earliestMissDate = '';
    let latestMissDate = '';
    let latestCorrectDate = '';
    let latestCorrectName = '';
    const seenMissGames = new Set();
    const seenOkGames = new Set();

    for (const m of list) {
      const gKey = String(m.game_id ?? m.game_url ?? m.game_name ?? m.match_uid ?? '');
      const d = String(m.game_date || '').slice(0, 10);
      if (m.outcome_tag === 'PLAYED_CORRECT') {
        if (!seenOkGames.has(gKey)) {
          seenOkGames.add(gKey);
          corrects++;
        }
        if (d >= latestCorrectDate) {
          latestCorrectDate = d;
          latestCorrectName = String(m.game_name || '');
        }
      } else if (
        m.outcome_tag === 'PLAYED_TEXTBOOK_TRAP' ||
        m.outcome_tag === 'MISSED_LOCAL' ||
        m.outcome_tag === 'TENUKI_MISSED'
      ) {
        if (!seenMissGames.has(gKey)) {
          seenMissGames.add(gKey);
          misses++;
        }
        if (d && (!earliestMissDate || d < earliestMissDate)) earliestMissDate = d;
        if (d > latestMissDate) latestMissDate = d;
      }
    }

    if (!existing && misses === 0 && corrects === 0) continue;

    const cur = existing || normalizeProgressEntry(null);
    const prevProven = cur.game_proven;
    cur.game_misses = Math.max(cur.game_misses, misses);
    cur.game_correct = Math.max(cur.game_correct, corrects);
    if (latestMissDate > cur.last_game_miss_date) cur.last_game_miss_date = latestMissDate;
    if (latestCorrectDate >= cur.last_game_correct_date && latestCorrectDate) {
      cur.last_game_correct_date = latestCorrectDate;
      if (latestCorrectName) cur.last_game_correct_name = latestCorrectName;
    }

    // Game-Proven if:
    // (a) Missed in an earlier game AND played correctly in a game on/after the latest miss date, OR
    // (b) Practiced & solved, then played correctly in a real game dated on/after the practice solve
    const practiceDate = cur.updated_at ? new Date(cur.updated_at).toISOString().slice(0, 10) : '';
    const provedAfterMiss = cur.game_misses > 0 && cur.game_correct > 0 &&
      Boolean(cur.last_game_correct_date) &&
      (!cur.last_game_miss_date || cur.last_game_correct_date >= cur.last_game_miss_date);
    const provedAfterPractice = cur.solved > 0 && cur.game_correct > 0 &&
      Boolean(cur.last_game_correct_date) &&
      (!practiceDate || cur.last_game_correct_date >= practiceDate);

    if (provedAfterMiss || provedAfterPractice) {
      cur.game_proven = true;
      if (!prevProven) provenIds.push(pid);
    }

    // Only persist an entry if the player has practiced it, missed it, or proved it
    if (cur.solved > 0 || cur.failed > 0 || cur.game_misses > 0 || cur.game_proven) {
      progressMap[key] = cur;
      updated++;
    }
  }

  return { provenIds, updated };
}

/**
 * Derive human-readable mastery tier, due status, and clean accuracy for a problem.
 */
export function getMasteryInfo(rawEntry, now = Date.now()) {
  const e = normalizeProgressEntry(rawEntry);
  const attempts = e.solved + e.failed;
  const accuracy = attempts > 0 ? Math.round((e.solved / attempts) * 100) : null;
  const isDue = e.due_at > 0 && now >= e.due_at && (e.solved > 0 || e.failed > 0);
  const daysUntilDue = e.due_at > now ? Math.ceil((e.due_at - now) / DAY_MS) : 0;

  let tier = MASTERY_TIERS.new;
  if (e.game_proven && e.last_result !== 'fail') {
    tier = MASTERY_TIERS.game_proven;
  } else if (e.last_result === 'fail' || (e.game_misses > 0 && e.solved === 0)) {
    tier = MASTERY_TIERS.needs_work;
  } else if (e.streak >= 3 && e.interval_days >= 7 && !isDue) {
    tier = MASTERY_TIERS.mastered;
  } else if (e.streak >= 2 || e.interval_days >= 3 || (e.clean_solved >= 2 && e.last_result === 'ok')) {
    tier = MASTERY_TIERS.improving;
  } else if (e.solved > 0) {
    tier = MASTERY_TIERS.learning;
  }

  const improved = Boolean(
    tier.rank >= MASTERY_TIERS.improving.rank &&
    (e.game_misses > 0 || e.failed > 0 || e.game_proven),
  );

  return {
    tier: tier.id,
    label: tier.label,
    rank: tier.rank,
    isDue,
    daysUntilDue,
    streak: e.streak,
    bestStreak: e.best_streak,
    intervalDays: e.interval_days,
    solved: e.solved,
    cleanSolved: e.clean_solved,
    failed: e.failed,
    accuracy,
    gameMisses: e.game_misses,
    gameCorrect: e.game_correct,
    gameProven: e.game_proven,
    improved,
    lastGameCorrectName: e.last_game_correct_name,
    lastGameCorrectDate: e.last_game_correct_date,
  };
}

/**
 * Summarize overall mastery & improvement across all tracked problems.
 */
export function summarizeMastery(progressMap = {}, now = Date.now()) {
  const counts = {
    totalPracticed: 0,
    needsWork: 0,
    learning: 0,
    improving: 0,
    mastered: 0,
    gameProven: 0,
    dueNow: 0,
    improvedBlindSpots: 0,
    cleanTotal: 0,
    attemptsTotal: 0,
  };

  const improvedList = [];

  for (const [pidStr, raw] of Object.entries(progressMap || {})) {
    const info = getMasteryInfo(raw, now);
    const practiced = info.solved + info.failed > 0;
    if (practiced) counts.totalPracticed++;
    counts.cleanTotal += info.cleanSolved;
    counts.attemptsTotal += info.solved + info.failed;
    if (info.isDue) counts.dueNow++;

    if (info.tier === 'game_proven') counts.gameProven++;
    else if (info.tier === 'mastered') counts.mastered++;
    else if (info.tier === 'improving') counts.improving++;
    else if (info.tier === 'learning') counts.learning++;
    else if (info.tier === 'needs_work') counts.needsWork++;

    if (info.improved) {
      counts.improvedBlindSpots++;
      improvedList.push({ problem_id: Number(pidStr), ...info });
    }
  }

  improvedList.sort((a, b) =>
    b.rank - a.rank ||
    b.gameMisses - a.gameMisses ||
    b.streak - a.streak ||
    a.problem_id - b.problem_id,
  );

  return {
    ...counts,
    cleanRate: counts.attemptsTotal > 0 ? Math.round((counts.cleanTotal / counts.attemptsTotal) * 100) : 0,
    improvedList,
  };
}

/**
 * Compute per-category mastery and real-game improvement breakdown across all 8 tactical categories.
 */
export function computeCategorySummary(problems = [], categoryMap, progressMap = {}, profile = null, now = Date.now()) {
  const buckets = new Map();
  for (const cat of TSUMEGO_CATEGORIES) {
    buckets.set(cat.id, {
      ...cat,
      totalProblems: 0,
      practiced: 0,
      solved: 0,
      mastered: 0,
      improving: 0,
      gameProven: 0,
      dueNow: 0,
      gameTotal: 0,
      gameMisses: 0,
      gameTraps: 0,
      gameCorrect: 0,
      missRate: null,
      weaknessScore: 0,
    });
  }

  for (const p of problems) {
    const meta = categoryMap?.get(p.id);
    if (!meta) continue;
    const b = buckets.get(meta.category);
    if (!b) continue;
    b.totalProblems++;
    const raw = progressMap[String(p.id)];
    if (!raw) continue;
    const info = getMasteryInfo(raw, now);
    if (info.solved + info.failed > 0) b.practiced++;
    if (info.solved > 0) b.solved++;
    if (info.tier === 'mastered') b.mastered++;
    if (info.tier === 'improving') b.improving++;
    if (info.tier === 'game_proven') b.gameProven++;
    if (info.isDue) b.dueNow++;
  }

  if (profile?.categories) {
    for (const [catId, stats] of Object.entries(profile.categories)) {
      const b = buckets.get(catId);
      if (!b) continue;
      b.gameTotal = stats.total || 0;
      b.gameMisses = stats.misses || 0;
      b.gameTraps = stats.traps || 0;
      b.gameCorrect = stats.correct || 0;
      b.missRate = stats.total > 0 ? Math.round((stats.misses / stats.total) * 100) : null;
      b.weaknessScore = Math.round(stats.weaknessScore || 0);
    }
  }

  return [...buckets.values()].sort((a, b) =>
    b.weaknessScore - a.weaknessScore ||
    b.gameMisses - a.gameMisses ||
    b.dueNow - a.dueNow,
  );
}
