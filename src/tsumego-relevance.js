// Multi-signal game relevance scoring, player weakness profiling, and personalized Daily Tsumego generator
import { TSUMEGO_CATEGORIES, TSUMEGO_CATEGORY_MAP, MOTIF_LABELS } from './tsumego-categories.js';
import { getMasteryInfo, DAY_MS } from './tsumego-progress.js';

const DAILY_STORAGE_KEY = 'gotogether-daily-tsumego-v1';

const OUTCOME_WEIGHT = {
  PLAYED_TEXTBOOK_TRAP: 1.0,
  MISSED_LOCAL: 0.72,
  TENUKI_MISSED: 0.48,
  PLAYED_CORRECT: 0.0,
  LIVE_POSITION: 0.55,
};

export function todayDateKey(now = Date.now()) {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function recencyFactor(dateStr, now = Date.now()) {
  if (!dateStr) return 0.65;
  const ts = Date.parse(dateStr);
  if (!Number.isFinite(ts)) return 0.65;
  const ageDays = Math.max(0, (now - ts) / DAY_MS);
  // Half-life ~45 days; floor at 0.35 so older recurring leaks still register
  return Math.max(0.35, Math.min(1, Math.exp(-ageDays / 65)));
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Build a Player Tactical Weakness Profile across all 8 categories and motifs
 * from scanned OGS games + local/OGS game history findings.
 */
export function buildPlayerProfile({
  matches = [],
  missedEntries = [],
  categoryMap,
  progressMap = {},
  targetRankNum = -8,
  now = Date.now(),
} = {}) {
  const catStats = {};
  for (const c of TSUMEGO_CATEGORIES) {
    catStats[c.id] = {
      id: c.id,
      label: c.label,
      shortLabel: c.shortLabel,
      total: 0,
      misses: 0,
      traps: 0,
      correct: 0,
      stonesLost: 0,
      weightedMisses: 0,
      weaknessScore: 0,
    };
  }

  const motifStats = {};
  const bookMisses = {};
  const pidMissCounts = new Map();
  const pidTrapCounts = new Map();
  const pidCorrectCounts = new Map();
  const seenKeys = new Set();

  const ingest = (m) => {
    if (!m || !Number.isFinite(Number(m.problem_id))) return;
    const pid = Number(m.problem_id);
    const meta = categoryMap?.get(pid);
    const dedupKey = `${m.game_id ?? m.game_name ?? ''}:${m.move_num ?? 0}:${pid}:${m.outcome_tag ?? ''}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);

    const tag = m.outcome_tag || 'MISSED_LOCAL';
    const isCorrect = tag === 'PLAYED_CORRECT';
    const isTrap = tag === 'PLAYED_TEXTBOOK_TRAP';
    const isMiss = !isCorrect && tag !== 'LIVE_POSITION';
    const rec = recencyFactor(m.game_date, now);
    const lost = Math.max(0, Number(m.lost_stones_later) || 0);

    if (isMiss) {
      pidMissCounts.set(pid, (pidMissCounts.get(pid) || 0) + 1);
      if (isTrap) pidTrapCounts.set(pid, (pidTrapCounts.get(pid) || 0) + 1);
      if (m.book) bookMisses[m.book] = (bookMisses[m.book] || 0) + 1;
    } else if (isCorrect) {
      pidCorrectCounts.set(pid, (pidCorrectCounts.get(pid) || 0) + 1);
    }

    if (meta && catStats[meta.category]) {
      const cs = catStats[meta.category];
      cs.total += 1;
      if (isMiss) {
        cs.misses += 1;
        if (isTrap) cs.traps += 1;
        cs.stonesLost += lost;
        cs.weightedMisses += (OUTCOME_WEIGHT[tag] ?? 0.6) * rec * (1 + Math.min(0.6, lost * 0.1));
      } else if (isCorrect) {
        cs.correct += 1;
      }

      for (const motif of meta.motifs || []) {
        if (!motifStats[motif]) motifStats[motif] = { total: 0, misses: 0, weightedMisses: 0, weaknessScore: 0 };
        motifStats[motif].total += 1;
        if (isMiss) {
          motifStats[motif].misses += 1;
          motifStats[motif].weightedMisses += (OUTCOME_WEIGHT[tag] ?? 0.6) * rec;
        }
      }
    }
  };

  for (const m of matches) ingest(m);
  for (const entry of missedEntries) {
    for (const occ of Object.values(entry.occurrences || {})) {
      ingest({
        ...occ,
        problem_id: entry.problem_id,
        book: entry.book,
      });
    }
  }

  // Normalize category weakness scores (0..100) using both miss rate and recency-weighted volume
  const maxCatWeighted = Math.max(1, ...Object.values(catStats).map((c) => c.weightedMisses));
  for (const cs of Object.values(catStats)) {
    if (cs.misses === 0) {
      cs.weaknessScore = 0;
      continue;
    }
    const missRate = cs.total > 0 ? cs.misses / cs.total : 0;
    const trapRatio = cs.misses > 0 ? cs.traps / cs.misses : 0;
    const volumeShare = cs.weightedMisses / maxCatWeighted;
    cs.weaknessScore = Math.round(
      clamp(volumeShare * 55 + missRate * 32 + trapRatio * 13, 0, 100),
    );
  }

  const maxMotifWeighted = Math.max(1, ...Object.values(motifStats).map((m) => m.weightedMisses));
  for (const ms of Object.values(motifStats)) {
    if (ms.misses === 0) {
      ms.weaknessScore = 0;
      continue;
    }
    const missRate = ms.total > 0 ? ms.misses / ms.total : 0;
    ms.weaknessScore = Math.round(clamp((ms.weightedMisses / maxMotifWeighted) * 65 + missRate * 35, 0, 100));
  }

  const topWeakCategories = Object.values(catStats)
    .filter((c) => c.misses > 0)
    .sort((a, b) => b.weaknessScore - a.weaknessScore || b.misses - a.misses)
    .slice(0, 3);

  const topWeakMotifs = Object.entries(motifStats)
    .filter(([, s]) => s.misses > 0)
    .sort((a, b) => b[1].weaknessScore - a[1].weaknessScore || b[1].misses - a[1].misses)
    .slice(0, 3)
    .map(([id, s]) => ({ id, label: MOTIF_LABELS[id] || id, ...s }));

  // Count how many problems in each category are currently mastered vs unmastered
  const hasGameData = seenKeys.size > 0;

  return {
    hasGameData,
    totalMoments: seenKeys.size,
    targetRankNum,
    categories: catStats,
    motifs: motifStats,
    bookMisses,
    pidMissCounts,
    pidTrapCounts,
    pidCorrectCounts,
    topWeakCategories,
    topWeakMotifs,
  };
}

function relevanceTier(score) {
  if (score >= 80) return { tier: 'Critical', cls: 'rel-critical' };
  if (score >= 62) return { tier: 'High', cls: 'rel-high' };
  if (score >= 42) return { tier: 'Medium', cls: 'rel-medium' };
  return { tier: 'Low', cls: 'rel-low' };
}

/**
 * Multi-signal Game Relevance Score (0–100) for a matched game moment.
 * Separates true game relevance (impact, recurrence, weakness fit, recency) from raw stone overlap.
 */
export function scoreMatchRelevance(match, { profile, meta, progressEntry, now = Date.now() } = {}) {
  const reasons = [];
  const tag = match.outcome_tag || 'MISSED_LOCAL';
  const pid = Number(match.problem_id);

  // 1) Direct Game Impact (0..36)
  let impact = 0;
  if (tag === 'PLAYED_TEXTBOOK_TRAP') {
    impact += 22;
    reasons.push('Textbook trap');
  } else if (tag === 'MISSED_LOCAL') {
    impact += 16;
    reasons.push('Missed local vital point');
  } else if (tag === 'TENUKI_MISSED') {
    impact += 10;
    reasons.push('Tenuki missed');
  } else if (tag === 'PLAYED_CORRECT') {
    impact += 4;
  } else {
    impact += 12;
  }

  const lost = Math.max(0, Number(match.lost_stones_later) || 0);
  if (lost > 0 && tag !== 'PLAYED_CORRECT') {
    impact += Math.min(9, 3 + lost * 1.5);
    reasons.push(`Lost ${lost} stone${lost === 1 ? '' : 's'} nearby`);
  }
  if (match.game_won === false && tag !== 'PLAYED_CORRECT') {
    impact += 3;
  }
  const mv = Number(match.move_num) || 0;
  if (mv >= 15 && mv <= 180) impact += 2; // Active opening/middlegame fighting

  // 2) Recurrence & Weakness Alignment (0..26)
  const missCount = Math.max(
    Number(match.recurring_games) || 0,
    profile?.pidMissCounts?.get(pid) || 0,
    tag !== 'PLAYED_CORRECT' ? 1 : 0,
  );
  let pattern = 0;
  if (missCount >= 2) {
    pattern += Math.min(14, (missCount - 1) * 5.5);
    reasons.push(`Recurring ×${missCount} games`);
  }
  const catWeak = meta && profile?.categories?.[meta.category]?.weaknessScore || 0;
  if (catWeak >= 40) {
    pattern += Math.round((catWeak / 100) * 12);
    reasons.push(`Weak area: ${meta.categoryShort}`);
  } else if (catWeak > 0) {
    pattern += Math.round((catWeak / 100) * 8);
  }

  // 3) Shape Match Fidelity (0..20)
  const core = Number(match.core_recall) || 0;
  const recall = Number(match.recall) || 0;
  let fidelity = Math.round(core * 12 + recall * 8);
  if (core >= 0.99 && recall >= 0.85) {
    reasons.push('Exact shape match');
  }

  // 4) Recency & Rank Fit (0..18)
  const rec = recencyFactor(match.game_date, now);
  const recPts = Math.round(rec * 10);
  const targetRank = profile?.targetRankNum ?? -8;
  const rn = typeof match.rank_num === 'number' ? match.rank_num : targetRank;
  const dist = Math.abs(rn - targetRank);
  const rankPts = dist <= 3 ? 8 : dist <= 6 ? 5 : dist <= 10 ? 2 : 0;

  // 5) Mastery & SRS Adjustment (-18..+8)
  let masteryAdj = 0;
  if (progressEntry) {
    const mInfo = getMasteryInfo(progressEntry, now);
    if (mInfo.tier === 'game_proven') {
      masteryAdj = -18;
      reasons.push('Game-Proven ★');
    } else if (mInfo.tier === 'mastered' && !mInfo.isDue) {
      masteryAdj = -12;
      reasons.push('Mastered');
    } else if (mInfo.isDue) {
      masteryAdj = 8;
      reasons.push('Due for SRS review');
    } else if (mInfo.tier === 'needs_work') {
      masteryAdj = 5;
    }
  }

  const rawScore = impact + pattern + fidelity + recPts + rankPts + masteryAdj;
  const relevance = Math.round(clamp(rawScore, 0, 100));
  const { tier, cls } = relevanceTier(relevance);

  return {
    relevance,
    tier,
    tierClass: cls,
    reasons: reasons.slice(0, 4),
    breakdown: {
      impact: Math.round(impact),
      pattern: Math.round(pattern),
      fidelity,
      recencyAndRank: recPts + rankPts,
      masteryAdj,
    },
  };
}

/**
 * Multi-signal Game Relevance Score (0–100) for any problem in the 5,635-problem 101weiqi library.
 */
export function scoreLibraryRelevance(prob, { profile, meta, progressEntry, now = Date.now() } = {}) {
  const reasons = [];
  const pid = Number(prob.id);
  const targetRank = profile?.targetRankNum ?? -8;
  const rn = typeof prob.rank_num === 'number' ? prob.rank_num : -10;

  let score = 20; // Baseline

  // 1) Direct appearance in player's games (0..38)
  const gameMisses = profile?.pidMissCounts?.get(pid) || 0;
  const gameTraps = profile?.pidTrapCounts?.get(pid) || 0;
  if (gameMisses > 0) {
    score += Math.min(38, 22 + (gameMisses - 1) * 7 + gameTraps * 4);
    reasons.push(gameMisses > 1 ? `Missed in ${gameMisses} games` : 'Missed in your games');
  }

  // 2) Category weakness match (0..26)
  if (meta && profile?.hasGameData) {
    const cs = profile.categories?.[meta.category];
    if (cs && cs.weaknessScore > 0) {
      const catPts = Math.round((cs.weaknessScore / 100) * 26);
      score += catPts;
      if (cs.weaknessScore >= 45) {
        reasons.push(`Trains weak spot: ${meta.categoryShort}`);
      }
    }

    // 3) Motif alignment (0..12)
    let motifPts = 0;
    let bestMotif = null;
    for (const mId of meta.motifs || []) {
      const ms = profile.motifs?.[mId];
      if (ms && ms.weaknessScore > 0) {
        const contrib = Math.round((ms.weaknessScore / 100) * 6);
        motifPts += contrib;
        if (!bestMotif || ms.weaknessScore > bestMotif.weaknessScore) {
          bestMotif = { id: mId, weaknessScore: ms.weaknessScore };
        }
      }
    }
    score += Math.min(12, motifPts);
    if (bestMotif && bestMotif.weaknessScore >= 45) {
      reasons.push(`Weak motif: ${MOTIF_LABELS[bestMotif.id] || bestMotif.id}`);
    }
  }

  // 4) Rank sweet spot (0..18)
  const diff = rn - targetRank;
  if (diff >= -4 && diff <= 2) {
    score += 18;
    if (!reasons.length) reasons.push(`Rank sweet spot (${prob.level})`);
  } else if (diff >= -7 && diff <= 5) {
    score += 11;
  } else if (diff >= -10 && diff <= 8) {
    score += 4;
  }

  // 5) SRS / Mastery priority (-18..+12)
  if (progressEntry) {
    const mInfo = getMasteryInfo(progressEntry, now);
    if (mInfo.isDue) {
      score += 12;
      reasons.unshift('Due for SRS review');
    } else if (mInfo.tier === 'needs_work') {
      score += 8;
      reasons.unshift('Needs review');
    } else if (mInfo.tier === 'game_proven') {
      score -= 18;
      reasons.push('Game-Proven ★');
    } else if (mInfo.tier === 'mastered') {
      score -= 14;
      reasons.push('Mastered');
    }
  }

  const relevance = Math.round(clamp(score, 0, 100));
  const { tier, cls } = relevanceTier(relevance);
  return {
    relevance,
    tier,
    tierClass: cls,
    reasons: reasons.slice(0, 3),
  };
}

/**
 * Generate a balanced Daily Tsumego Set tailored to:
 * 1) Spaced-repetition due reviews (up to 2)
 * 2) Highest-relevance missed problems from the player's actual games (up to 3)
 * 3) Weakness-targeted category drills from the 5,635-problem library at the player's rank sweet spot
 */
export function buildDailyTsumegoSet({
  dateKey = todayDateKey(),
  problems = [],
  categoryMap,
  profile,
  progressMap = {},
  missedEntries = [],
  scanMatches = [],
  count = 8,
  seedOffset = 0,
  now = Date.now(),
} = {}) {
  const probById = new Map(problems.map((p) => [p.id, p]));
  const picked = [];
  const usedPids = new Set();
  const catCounts = {};

  const canPick = (pid, maxPerCat = 3) => {
    if (usedPids.has(pid) || !probById.has(pid)) return false;
    const cat = categoryMap?.get(pid)?.category || 'shape-tesuji';
    if ((catCounts[cat] || 0) >= maxPerCat) return false;
    return true;
  };

  const addPick = (item) => {
    const cat = categoryMap?.get(item.problemId)?.category || 'shape-tesuji';
    usedPids.add(item.problemId);
    catCounts[cat] = (catCounts[cat] || 0) + 1;
    picked.push({
      ...item,
      category: cat,
      categoryLabel: TSUMEGO_CATEGORY_MAP[cat]?.label || cat,
      categoryShort: TSUMEGO_CATEGORY_MAP[cat]?.shortLabel || cat,
    });
  };

  // Map best game context by problem_id for attaching game context to Daily items
  const gameCtxByPid = new Map();
  for (const e of missedEntries) {
    if (e.latest_context) gameCtxByPid.set(e.problem_id, { entry: e, ctx: e.latest_context });
  }
  for (const m of scanMatches) {
    if (m.outcome_tag === 'PLAYED_CORRECT') continue;
    const prev = gameCtxByPid.get(m.problem_id);
    if (!prev || (m.score || 0) > (prev.ctx?.score || 0)) {
      gameCtxByPid.set(m.problem_id, { entry: prev?.entry || null, ctx: m });
    }
  }

  // Slot 1: Up to 2 Spaced-Repetition Due Reviews
  const dueCandidates = [];
  for (const [pidStr, raw] of Object.entries(progressMap || {})) {
    const pid = Number(pidStr);
    if (!probById.has(pid)) continue;
    const info = getMasteryInfo(raw, now);
    if (!info.isDue) continue;
    const rel = scoreLibraryRelevance(probById.get(pid), {
      profile,
      meta: categoryMap?.get(pid),
      progressEntry: raw,
      now,
    });
    dueCandidates.push({ pid, info, rel });
  }
  dueCandidates.sort((a, b) =>
    (a.info.tier === 'needs_work' ? 1 : 0) - (b.info.tier === 'needs_work' ? 1 : 0) ?
      (b.info.tier === 'needs_work' ? 1 : 0) - (a.info.tier === 'needs_work' ? 1 : 0) :
      b.rel.relevance - a.rel.relevance,
  );

  for (const c of dueCandidates) {
    if (picked.length >= Math.min(2, count)) break;
    if (!canPick(c.pid, 2)) continue;
    const ctxWrap = gameCtxByPid.get(c.pid);
    addPick({
      problemId: c.pid,
      slotType: 'srs_review',
      slotLabel: 'SRS Review',
      relevance: c.rel.relevance,
      reason: c.info.intervalDays > 0
        ? `Due for ${c.info.intervalDays}-day review (streak ${c.info.streak})`
        : 'Retry previously failed problem',
      matchUid: ctxWrap?.ctx?.match_uid || null,
      hasGameContext: Boolean(ctxWrap?.ctx),
    });
  }

  // Slot 2: Up to 3 Direct Game Weaknesses (missed in games, not yet mastered/game-proven)
  const gameCandidates = [];
  for (const [pid, wrap] of gameCtxByPid.entries()) {
    if (!probById.has(pid) || usedPids.has(pid)) continue;
    const raw = progressMap[String(pid)];
    const info = getMasteryInfo(raw, now);
    if (info.tier === 'game_proven' || (info.tier === 'mastered' && !info.isDue)) continue;
    const rel = scoreMatchRelevance(wrap.ctx, {
      profile,
      meta: categoryMap?.get(pid),
      progressEntry: raw,
      now,
    });
    gameCandidates.push({ pid, wrap, rel });
  }
  gameCandidates.sort((a, b) => b.rel.relevance - a.rel.relevance || a.pid - b.pid);

  const gameTarget = Math.min(count, picked.length + 3);
  for (const g of gameCandidates) {
    if (picked.length >= gameTarget) break;
    if (!canPick(g.pid, 2)) continue;
    const gName = g.wrap.ctx?.game_name || 'your OGS game';
    const gMove = g.wrap.ctx?.move_num ? ` M${g.wrap.ctx.move_num}` : '';
    addPick({
      problemId: g.pid,
      slotType: 'from_games',
      slotLabel: 'From Your Games',
      relevance: g.rel.relevance,
      reason: g.rel.reasons[0]
        ? `${g.rel.reasons[0]} · ${gName}${gMove}`
        : `Missed in ${gName}${gMove}`,
      matchUid: g.wrap.ctx?.match_uid || null,
      hasGameContext: true,
    });
  }

  // Slot 3: Targeted Category Drills from the 5,635 library matching weakest categories & rank sweet spot
  const weakCats = profile?.topWeakCategories?.length
    ? profile.topWeakCategories.map((c) => c.id)
    : ['ld-kill', 'ld-live', 'semeai', 'connect-cut', 'shape-tesuji', 'capture'];

  const targetRank = profile?.targetRankNum ?? -8;
  const seed = hashSeed(`${dateKey}:${seedOffset}:${weakCats.join(',')}`);

  const drillPool = [];
  for (const p of problems) {
    if (usedPids.has(p.id)) continue;
    const raw = progressMap[String(p.id)];
    const info = getMasteryInfo(raw, now);
    if (info.tier === 'mastered' || info.tier === 'game_proven') continue;
    const rn = typeof p.rank_num === 'number' ? p.rank_num : -10;
    if (rn < targetRank - 6 || rn > targetRank + 4) continue;

    const meta = categoryMap?.get(p.id);
    const catRank = weakCats.indexOf(meta?.category);
    const rel = scoreLibraryRelevance(p, { profile, meta, progressEntry: raw, now });
    // Deterministic daily jitter so each day offers fresh problems from the same top relevance tier
    const jitter = (hashSeed(`${seed}:${p.id}`) % 1000) / 1000;
    const priority = rel.relevance + (catRank >= 0 ? (3 - Math.min(2, catRank)) * 4 : 0) + jitter * 8;
    drillPool.push({ p, meta, rel, priority, catRank });
  }
  drillPool.sort((a, b) => b.priority - a.priority);

  // Round-robin across weak categories first so the daily set feels balanced
  let catCursor = 0;
  let guard = 0;
  while (picked.length < count && guard < weakCats.length * 4) {
    guard++;
    const wantCat = weakCats[catCursor % weakCats.length];
    catCursor++;
    const candidate = drillPool.find(
      (d) => !usedPids.has(d.p.id) && d.meta?.category === wantCat && canPick(d.p.id, 3),
    );
    if (!candidate) continue;
    const catName = TSUMEGO_CATEGORY_MAP[wantCat]?.shortLabel || wantCat;
    addPick({
      problemId: candidate.p.id,
      slotType: 'weakness_drill',
      slotLabel: profile?.hasGameData ? 'Weakness Drill' : 'Daily Drill',
      relevance: candidate.rel.relevance,
      reason: profile?.hasGameData
        ? `Targets ${catName} weakness · ${candidate.p.level}`
        : `${catName} fundamentals · ${candidate.p.level}`,
      matchUid: null,
      hasGameContext: false,
    });
  }

  // Top up any remaining slots from highest-priority drill pool
  for (const d of drillPool) {
    if (picked.length >= count) break;
    if (!canPick(d.p.id, 4)) continue;
    addPick({
      problemId: d.p.id,
      slotType: 'weakness_drill',
      slotLabel: profile?.hasGameData ? 'Weakness Drill' : 'Daily Drill',
      relevance: d.rel.relevance,
      reason: d.rel.reasons[0] || `${d.p.level} ${d.p.qtype}`,
      matchUid: null,
      hasGameContext: false,
    });
  }

  return {
    dateKey,
    seedOffset,
    createdAt: now,
    targetCategories: weakCats.slice(0, 3),
    personalized: Boolean(profile?.hasGameData),
    items: picked,
    completed: {}, // { [problemId]: 'ok' | 'fail' }
  };
}

/**
 * Persistent Daily Tsumego store with daily completion & streak tracking.
 */
export function createDailyStore(storage = null) {
  const getStorage = () => {
    if (storage) return storage;
    try { return typeof localStorage !== 'undefined' ? localStorage : null; }
    catch { return null; }
  };

  function load() {
    const s = getStorage();
    if (!s) return { current: null, completedDates: [] };
    try {
      const parsed = JSON.parse(s.getItem(DAILY_STORAGE_KEY) || '{}');
      return {
        current: parsed?.current && Array.isArray(parsed.current.items) ? parsed.current : null,
        completedDates: Array.isArray(parsed?.completedDates) ? parsed.completedDates : [],
      };
    } catch {
      return { current: null, completedDates: [] };
    }
  }

  function save(data) {
    const s = getStorage();
    if (!s) return;
    try { s.setItem(DAILY_STORAGE_KEY, JSON.stringify(data)); } catch { /* ignore */ }
  }

  function getOrBuild(options) {
    const dateKey = options.dateKey || todayDateKey(options.now);
    const data = load();
    if (
      !options.force &&
      data.current &&
      data.current.dateKey === dateKey &&
      data.current.items.length > 0 &&
      // If the user just scanned OGS games for the first time today and hasn't solved any yet, upgrade to personalized!
      !(options.profile?.hasGameData && !data.current.personalized && Object.keys(data.current.completed || {}).length === 0)
    ) {
      return { set: data.current, streak: computeDailyStreak(data.completedDates, dateKey) };
    }
    const nextSeed = options.force && data.current?.dateKey === dateKey
      ? (Number(data.current.seedOffset) || 0) + 1
      : 0;
    const built = buildDailyTsumegoSet({ ...options, dateKey, seedOffset: nextSeed });
    data.current = built;
    save(data);
    return { set: built, streak: computeDailyStreak(data.completedDates, dateKey) };
  }

  function markResult(problemId, result, dateKey = todayDateKey()) {
    const data = load();
    if (!data.current || data.current.dateKey !== dateKey) return null;
    const pid = Number(problemId);
    if (!data.current.items.some((it) => it.problemId === pid)) return null;
    const prev = data.current.completed[String(pid)];
    // Don't downgrade an already-'ok' daily item to 'fail' if they retry
    if (prev !== 'ok' || result === 'ok') {
      data.current.completed[String(pid)] = result;
    }
    const doneCount = Object.keys(data.current.completed).length;
    if (doneCount >= data.current.items.length && !data.completedDates.includes(dateKey)) {
      data.completedDates = [...data.completedDates, dateKey].sort().slice(-365);
    }
    save(data);
    return {
      set: data.current,
      doneCount,
      totalCount: data.current.items.length,
      streak: computeDailyStreak(data.completedDates, dateKey),
    };
  }

  function getSummary(now = Date.now()) {
    const dateKey = todayDateKey(now);
    const data = load();
    const cur = data.current && data.current.dateKey === dateKey ? data.current : null;
    return {
      dateKey,
      doneCount: cur ? Object.keys(cur.completed || {}).length : 0,
      totalCount: cur ? cur.items.length : 8,
      personalized: Boolean(cur?.personalized),
      streak: computeDailyStreak(data.completedDates, dateKey),
    };
  }

  return { getOrBuild, markResult, getSummary };
}

export function computeDailyStreak(completedDates = [], todayKey = todayDateKey()) {
  if (!Array.isArray(completedDates) || !completedDates.length) return 0;
  const set = new Set(completedDates);
  const parseKey = (k) => {
    const [y, m, d] = k.split('-').map(Number);
    return Date.UTC(y, (m || 1) - 1, d || 1);
  };
  let cursor = parseKey(todayKey);
  // Allow streak to continue if yesterday was completed and today isn't finished yet
  const keyAt = (ts) => new Date(ts).toISOString().slice(0, 10);
  if (!set.has(keyAt(cursor))) {
    cursor -= DAY_MS;
    if (!set.has(keyAt(cursor))) return 0;
  }
  let streak = 0;
  while (set.has(keyAt(cursor))) {
    streak++;
    cursor -= DAY_MS;
  }
  return streak;
}
