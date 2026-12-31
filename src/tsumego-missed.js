// Persistent Top 100 Most Missed Tsumego library aggregated across historic games

const MISSED_KEY = 'gotogether-missed-tsumego-v1';
export const MAX_TOP_MISSED = 100;
const MAX_OCCURRENCES_PER_PROBLEM = 16;

const MISSED_TAGS = new Set([
  'PLAYED_TEXTBOOK_TRAP',
  'MISSED_LOCAL',
  'TENUKI_MISSED',
]);

const SEVERITY = {
  PLAYED_TEXTBOOK_TRAP: 3,
  MISSED_LOCAL: 2,
  TENUKI_MISSED: 1,
};

export function isMissedOutcome(tag) {
  return MISSED_TAGS.has(tag);
}

function gameKeyForMatch(m) {
  if (m.game_key) return String(m.game_key);
  if (m.game_id !== undefined && m.game_id !== null && String(m.game_id) !== '') {
    return `ogs:${m.game_id}`;
  }
  if (m.game_url) return `url:${m.game_url}`;
  return `name:${m.game_name || 'game'}:${m.game_date || ''}`;
}

function normalizeOccurrence(m, now) {
  const gameKey = gameKeyForMatch(m);
  const moveNum = Math.max(0, Number(m.move_num) || 0);
  return {
    game_key: gameKey,
    game_id: m.game_id ?? null,
    game_name: String(m.game_name || 'Historic game').slice(0, 140),
    game_url: String(m.game_url || ''),
    game_date: String(m.game_date || new Date(now).toISOString().slice(0, 10)).slice(0, 10),
    move_num: moveNum,
    outcome_tag: m.outcome_tag,
    player_color: m.player_color === 'W' ? 'W' : 'B',
    actual_move: String(m.actual_move || ''),
    actual_pt: String(m.actual_pt || ''),
    prev_move: String(m.prev_move || ''),
    prev_pt: String(m.prev_pt || ''),
    sol0_human: String(m.sol0_human || ''),
    sol0_pt: String(m.sol0_pt || ''),
    score: Number(m.score) || 0,
    recorded_at: Number(m.recorded_at) || now,
  };
}

function normalizeContext(m, now) {
  return {
    match_uid: String(m.match_uid || `missed_${m.problem_id}_${m.game_id || 'local'}_${m.move_num || 0}`),
    game_id: m.game_id ?? null,
    game_name: String(m.game_name || 'Historic game').slice(0, 140),
    game_url: String(m.game_url || ''),
    game_date: String(m.game_date || new Date(now).toISOString().slice(0, 10)).slice(0, 10),
    move_num: Math.max(0, Number(m.move_num) || 0),
    player_color: m.player_color === 'W' ? 'W' : 'B',
    actual_move: String(m.actual_move || ''),
    actual_pt: String(m.actual_pt || ''),
    prev_move: String(m.prev_move || ''),
    prev_pt: String(m.prev_pt || ''),
    sol0_human: String(m.sol0_human || ''),
    sol0_pt: String(m.sol0_pt || ''),
    problem_id: Number(m.problem_id),
    problem_url: String(m.problem_url || `https://www.101weiqi.com/q/${m.problem_id}/`),
    book: String(m.book || ''),
    book_title: String(m.book_title || m.book || ''),
    tier: String(m.tier || ''),
    level: String(m.level || ''),
    rank_num: typeof m.rank_num === 'number' ? m.rank_num : null,
    qtype: String(m.qtype || ''),
    geom: String(m.geom || ''),
    sym: Number(m.sym) || 0,
    dx: Number(m.dx) || 0,
    dy: Number(m.dy) || 0,
    color_swapped: Boolean(m.color_swapped),
    score: Number(m.score) || 0,
    outcome_tag: m.outcome_tag,
    matched_stones: Number(m.matched_stones) || 0,
    problem_stones: Number(m.problem_stones) || 0,
    recall: Number(m.recall) || 0,
    core_recall: Number(m.core_recall) || 0,
    bbox: Array.isArray(m.bbox) && m.bbox.length === 4 ? m.bbox.map(Number) : null,
    game_B: Array.isArray(m.game_B) ? m.game_B : [],
    game_W: Array.isArray(m.game_W) ? m.game_W : [],
  };
}

function recomputeEntry(entry) {
  const occs = Object.values(entry.occurrences || {});
  occs.sort((a, b) =>
    (b.game_date || '').localeCompare(a.game_date || '') ||
    (SEVERITY[b.outcome_tag] || 0) - (SEVERITY[a.outcome_tag] || 0) ||
    (b.score || 0) - (a.score || 0)
  );
  const trimmed = occs.slice(0, MAX_OCCURRENCES_PER_PROBLEM);
  const occMap = {};
  let traps = 0, locals = 0, tenukis = 0;
  let topScore = 0;
  let lastDate = '';
  for (const o of trimmed) {
    occMap[o.game_key] = o;
    if (o.outcome_tag === 'PLAYED_TEXTBOOK_TRAP') traps++;
    else if (o.outcome_tag === 'MISSED_LOCAL') locals++;
    else if (o.outcome_tag === 'TENUKI_MISSED') tenukis++;
    if ((o.score || 0) > topScore) topScore = o.score || 0;
    if ((o.game_date || '') > lastDate) lastDate = o.game_date || '';
  }
  return {
    ...entry,
    occurrences: occMap,
    miss_count: occs.length,
    trap_count: traps,
    local_count: locals,
    tenuki_count: tenukis,
    top_score: Math.round(topScore * 100) / 100,
    last_game_date: lastDate,
  };
}

function compareDefaultRank(a, b) {
  return (
    (b.miss_count || 0) - (a.miss_count || 0) ||
    (b.trap_count || 0) - (a.trap_count || 0) ||
    (b.last_game_date || '').localeCompare(a.last_game_date || '') ||
    (b.top_score || 0) - (a.top_score || 0) ||
    (a.problem_id || 0) - (b.problem_id || 0)
  );
}

export function rankMissedEntries(entries, progressMap = {}, sortBy = 'most_missed') {
  const list = [...entries];
  if (sortBy === 'most_traps') {
    list.sort((a, b) =>
      (b.trap_count || 0) - (a.trap_count || 0) ||
      compareDefaultRank(a, b)
    );
  } else if (sortBy === 'recent') {
    list.sort((a, b) =>
      (b.last_game_date || '').localeCompare(a.last_game_date || '') ||
      compareDefaultRank(a, b)
    );
  } else if (sortBy === 'hardest') {
    list.sort((a, b) =>
      (b.rank_num ?? -25) - (a.rank_num ?? -25) ||
      compareDefaultRank(a, b)
    );
  } else if (sortBy === 'unsolved') {
    list.sort((a, b) => {
      const sa = progressMap[String(a.problem_id)]?.solved > 0 ? 1 : 0;
      const sb = progressMap[String(b.problem_id)]?.solved > 0 ? 1 : 0;
      if (sa !== sb) return sa - sb;
      return compareDefaultRank(a, b);
    });
  } else {
    list.sort(compareDefaultRank);
  }
  return list;
}

export function createMissedLibrary(storage = null) {
  const getStorage = () => {
    if (storage) return storage;
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
      return null;
    }
  };

  let cache = null;

  function load() {
    if (cache) return cache;
    const store = getStorage();
    if (!store) {
      cache = [];
      return cache;
    }
    try {
      const parsed = JSON.parse(store.getItem(MISSED_KEY) || '[]');
      cache = Array.isArray(parsed)
        ? parsed.filter(e => e && Number.isFinite(Number(e.problem_id)) && e.miss_count > 0)
        : [];
    } catch {
      cache = [];
    }
    return cache;
  }

  function persist(entries) {
    const sorted = [...entries].sort(compareDefaultRank).slice(0, MAX_TOP_MISSED);
    cache = sorted;
    const store = getStorage();
    if (!store) return cache;
    try {
      store.setItem(MISSED_KEY, JSON.stringify(sorted));
    } catch {
      // If quota is tight, strip full 19x19 snapshots from the bottom half and retry
      try {
        const slimmed = sorted.map((e, idx) => (idx >= 40 && e.latest_context
          ? { ...e, latest_context: { ...e.latest_context, game_B: [], game_W: [] } }
          : e));
        cache = slimmed;
        store.setItem(MISSED_KEY, JSON.stringify(slimmed));
      } catch { /* ignore storage failure */ }
    }
    return cache;
  }

  function list(progressMap = {}, sortBy = 'most_missed') {
    const base = [...load()].sort(compareDefaultRank).map((e, idx) => ({
      ...e,
      rank: idx + 1,
      occurrence_list: Object.values(e.occurrences || {}).sort((a, b) =>
        (b.game_date || '').localeCompare(a.game_date || '') || (b.score || 0) - (a.score || 0)
      ),
    }));
    if (sortBy === 'most_missed') return base;
    return rankMissedEntries(base, progressMap, sortBy);
  }

  function get(problemId) {
    const pid = Number(problemId);
    const items = list();
    return items.find(e => e.problem_id === pid) || null;
  }

  function recordMatches(matches = [], now = Date.now()) {
    if (!Array.isArray(matches) || !matches.length) {
      return { added: 0, updated: 0, total: load().length };
    }
    const byPid = new Map();
    for (const e of load()) byPid.set(e.problem_id, { ...e, occurrences: { ...(e.occurrences || {}) } });

    let added = 0;
    let updated = 0;
    let dirty = false;

    for (const m of matches) {
      if (!m || !isMissedOutcome(m.outcome_tag)) continue;
      const pid = Number(m.problem_id);
      if (!Number.isFinite(pid) || pid <= 0) continue;

      const occ = normalizeOccurrence(m, now);
      const ctx = normalizeContext(m, now);
      let entry = byPid.get(pid);

      if (!entry) {
        entry = {
          problem_id: pid,
          problem_url: ctx.problem_url,
          book: ctx.book,
          book_title: ctx.book_title,
          tier: ctx.tier,
          level: ctx.level,
          rank_num: ctx.rank_num,
          qtype: ctx.qtype,
          occurrences: { [occ.game_key]: occ },
          latest_context: ctx,
        };
        byPid.set(pid, entry);
        added++;
        dirty = true;
      } else {
        const prevOcc = entry.occurrences[occ.game_key];
        const betterOcc =
          !prevOcc ||
          (SEVERITY[occ.outcome_tag] || 0) > (SEVERITY[prevOcc.outcome_tag] || 0) ||
          ((SEVERITY[occ.outcome_tag] || 0) === (SEVERITY[prevOcc.outcome_tag] || 0) && occ.score > (prevOcc.score || 0) + 0.01);

        if (betterOcc) {
          entry.occurrences[occ.game_key] = occ;
          updated++;
          dirty = true;
        }

        const curCtx = entry.latest_context;
        const hasBoard = ctx.game_B.length + ctx.game_W.length > 0;
        const curHasBoard = (curCtx?.game_B?.length || 0) + (curCtx?.game_W?.length || 0) > 0;
        const betterCtx =
          !curCtx ||
          (hasBoard && !curHasBoard) ||
          (hasBoard === curHasBoard && (
            (SEVERITY[ctx.outcome_tag] || 0) > (SEVERITY[curCtx.outcome_tag] || 0) ||
            ((ctx.game_date || '') > (curCtx.game_date || '')) ||
            ((ctx.game_date || '') === (curCtx.game_date || '') && ctx.score > (curCtx.score || 0) + 0.01)
          ));

        if (betterCtx) {
          entry.latest_context = ctx;
          dirty = true;
        }
      }
    }

    if (dirty) {
      const recomputed = [...byPid.values()].map(recomputeEntry);
      persist(recomputed);
    }
    return { added, updated, total: load().length };
  }

  function stats(progressMap = {}) {
    const items = load();
    let totalMisses = 0;
    let totalTraps = 0;
    let solvedCount = 0;
    const distinctGames = new Set();
    for (const e of items) {
      totalMisses += e.miss_count || 0;
      totalTraps += e.trap_count || 0;
      if (progressMap[String(e.problem_id)]?.solved > 0) solvedCount++;
      for (const gk of Object.keys(e.occurrences || {})) distinctGames.add(gk);
    }
    return {
      totalProblems: items.length,
      totalMisses,
      totalTraps,
      distinctGames: distinctGames.size,
      solvedCount,
      unsolvedCount: Math.max(0, items.length - solvedCount),
    };
  }

  function remove(problemId) {
    const pid = Number(problemId);
    persist(load().filter(e => e.problem_id !== pid));
  }

  function clear() {
    persist([]);
  }

  return { list, get, recordMatches, stats, remove, clear };
}
