// Persistent store for historically played GoTogether games and their Tsumego radar findings

const HISTORY_KEY = 'gotogether-history-v1';
const MAX_GAMES = 60;
const MAX_FINDINGS_PER_GAME = 30;
const MAX_JOSEKI_FINDINGS_PER_GAME = 24;

function safeParse(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeMoves(moves) {
  if (!Array.isArray(moves)) return [];
  const out = [];
  for (const m of moves) {
    if (Array.isArray(m) && m.length >= 2) {
      const x = Number(m[0]);
      const y = Number(m[1]);
      if (Number.isInteger(x) && Number.isInteger(y)) out.push([x, y]);
    }
  }
  return out;
}

function normalizeFinding(gameId, gameMeta, match, now) {
  if (!match || !Number.isFinite(Number(match.problem_id))) return null;
  const problemId = Number(match.problem_id);
  const moveNum = Math.max(0, Number(match.move_num) || 0);
  const validOutcomes = new Set(['PLAYED_TEXTBOOK_TRAP', 'MISSED_LOCAL', 'TENUKI_MISSED', 'PLAYED_CORRECT', 'LIVE_POSITION']);
  const outcomeTag = validOutcomes.has(match.outcome_tag) ? match.outcome_tag : 'LIVE_POSITION';
  return {
    uid: match.uid || `${gameId}_${moveNum}_${problemId}`,
    match_uid: match.match_uid || `live_${moveNum}_${problemId}`,
    outcome_tag: outcomeTag,
    problem_id: problemId,
    problem_url: match.problem_url || `https://www.101weiqi.com/q/${problemId}/`,
    move_num: moveNum,
    to_play: match.to_play === 'W' ? 'W' : 'B',
    player_color: match.player_color === 'W' ? 'W' : (match.to_play === 'W' ? 'W' : 'B'),
    actual_move: String(match.actual_move || ''),
    actual_pt: String(match.actual_pt || ''),
    prev_move: String(match.prev_move || ''),
    prev_pt: String(match.prev_pt || ''),
    near_last: Boolean(match.near_last),
    region: String(match.region || 'Board'),
    level: String(match.level || ''),
    rank_num: typeof match.rank_num === 'number' ? match.rank_num : null,
    qtype: String(match.qtype || ''),
    book: String(match.book || ''),
    book_title: String(match.book_title || match.book || ''),
    tier: String(match.tier || ''),
    geom: String(match.geom || ''),
    sym: Number(match.sym) || 0,
    dx: Number(match.dx) || 0,
    dy: Number(match.dy) || 0,
    color_swapped: Boolean(match.color_swapped),
    score: Number(match.score) || 0,
    matched_stones: Number(match.matched_stones) || 0,
    problem_stones: Number(match.problem_stones) || 0,
    recall: Number(match.recall) || 0,
    core_recall: Number(match.core_recall) || 0,
    sol0_human: String(match.sol0_human || ''),
    sol0_pt: String(match.sol0_pt || ''),
    bbox: Array.isArray(match.bbox) && match.bbox.length === 4 ? match.bbox.map(Number) : null,
    game_B: Array.isArray(match.game_B) ? match.game_B : [],
    game_W: Array.isArray(match.game_W) ? match.game_W : [],
    game_name: String(match.game_name || gameMeta?.name || 'Practice game'),
    game_url: String(match.game_url || gameMeta?.url || ''),
    game_date: String(match.game_date || (gameMeta?.updatedAt ? new Date(gameMeta.updatedAt).toISOString().slice(0, 10) : new Date(now).toISOString().slice(0, 10))),
    detectedAt: Number(match.detectedAt) || now,
  };
}

export function mergeRadarFindings(existing = [], incoming = [], gameId = '', gameMeta = null, now = Date.now()) {
  const byProblem = new Map();
  for (const item of existing) {
    const norm = normalizeFinding(gameId, gameMeta, item, now);
    if (norm) byProblem.set(norm.problem_id, norm);
  }
  let addedOrUpdated = false;
  for (const item of incoming) {
    const norm = normalizeFinding(gameId, gameMeta, item, now);
    if (!norm) continue;
    const prev = byProblem.get(norm.problem_id);
    const normClassified = norm.outcome_tag !== 'LIVE_POSITION';
    const prevClassified = prev && prev.outcome_tag !== 'LIVE_POSITION';
    const better =
      !prev ||
      (normClassified && !prevClassified) ||
      (normClassified === prevClassified && (
        (norm.near_last && !prev.near_last) ||
        (norm.near_last === prev.near_last && norm.score > prev.score + 0.01)
      ));
    if (better) {
      byProblem.set(norm.problem_id, norm);
      addedOrUpdated = true;
    }
  }
  const merged = [...byProblem.values()]
    .sort((a, b) => a.move_num - b.move_num || b.score - a.score)
    .slice(0, MAX_FINDINGS_PER_GAME);
  return { findings: merged, changed: addedOrUpdated };
}

function normalizeJosekiFinding(gameId, gameMeta, item, now) {
  if (!item || !item.parent_node_id || !Number.isFinite(Number(item.move_num))) return null;
  const moveNum = Math.max(1, Number(item.move_num));
  const cornerKey = String(item.corner_key || 'NE');
  const parentNodeId = String(item.parent_node_id);
  const wiser = Array.isArray(item.wiser_moves)
    ? item.wiser_moves.flatMap(w => (w && typeof w.coord === 'string' && w.node_id) ? [{
        coord: String(w.coord),
        xy: Array.isArray(w.xy) && w.xy.length === 2 ? [Number(w.xy[0]), Number(w.xy[1])] : null,
        category: String(w.category || 'IDEAL'),
        node_id: String(w.node_id),
        label: String(w.label || '●'),
      }] : []).slice(0, 4)
    : [];
  if (!wiser.length) return null;
  return {
    kind: 'joseki',
    id: String(item.id || `jos_${cornerKey}_${moveNum}_${parentNodeId}`),
    corner: String(item.corner || 'Corner'),
    corner_key: cornerKey,
    move_num: moveNum,
    player_color: item.player_color === 'W' ? 'W' : 'B',
    played_move: String(item.played_move || ''),
    played_xy: Array.isArray(item.played_xy) && item.played_xy.length === 2 ? [Number(item.played_xy[0]), Number(item.played_xy[1])] : null,
    played_category: String(item.played_category || 'QUESTION'),
    played_node_id: item.played_node_id ? String(item.played_node_id) : null,
    parent_node_id: parentNodeId,
    sym: Number(item.sym) || 0,
    color_swapped: Boolean(item.color_swapped),
    wiser_moves: wiser,
    summary: String(item.summary || ''),
    bbox: Array.isArray(item.bbox) && item.bbox.length === 4 ? item.bbox.map(Number) : null,
    depth: Number(item.depth) || 0,
    game_name: String(item.game_name || gameMeta?.name || 'Practice game'),
    game_url: String(item.game_url || gameMeta?.url || ''),
    detectedAt: Number(item.detectedAt) || now,
  };
}

export function mergeJosekiFindings(existing = [], incoming = [], gameId = '', gameMeta = null, now = Date.now()) {
  const byKey = new Map();
  for (const item of existing) {
    const norm = normalizeJosekiFinding(gameId, gameMeta, item, now);
    if (norm) byKey.set(`${norm.corner_key}:${norm.move_num}`, norm);
  }
  let changed = false;
  for (const item of incoming) {
    const norm = normalizeJosekiFinding(gameId, gameMeta, item, now);
    if (!norm) continue;
    const k = `${norm.corner_key}:${norm.move_num}`;
    const prev = byKey.get(k);
    if (!prev || prev.parent_node_id !== norm.parent_node_id || prev.played_category !== norm.played_category || prev.summary !== norm.summary) {
      byKey.set(k, norm);
      changed = true;
    }
  }
  const merged = [...byKey.values()]
    .sort((a, b) => a.move_num - b.move_num || a.corner_key.localeCompare(b.corner_key))
    .slice(0, MAX_JOSEKI_FINDINGS_PER_GAME);
  return { josekiFindings: merged, changed };
}

export function formatHistoryDate(ts, now = Date.now()) {
  const time = Number(ts);
  if (!Number.isFinite(time) || time <= 0) return '';
  const diff = Math.max(0, now - time);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  try {
    return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return new Date(time).toISOString().slice(0, 10);
  }
}

export function createGameHistory(storage = null) {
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
      cache = safeParse(store.getItem(HISTORY_KEY)).filter(g => g && typeof g.id === 'string');
    } catch {
      cache = [];
    }
    return cache;
  }

  function persist(items) {
    const trimmed = [...items]
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, MAX_GAMES);
    cache = trimmed;
    const store = getStorage();
    if (!store) return trimmed;
    try {
      store.setItem(HISTORY_KEY, JSON.stringify(trimmed));
    } catch {
      // If quota is tight, drop oldest games and retry once
      try {
        const smaller = trimmed.slice(0, Math.max(5, Math.floor(trimmed.length / 2)));
        cache = smaller;
        store.setItem(HISTORY_KEY, JSON.stringify(smaller));
      } catch { /* ignore storage failure */ }
    }
    return cache;
  }

  function list() {
    return [...load()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function get(id) {
    return load().find(g => g.id === id) || null;
  }

  function upsertGame(snapshot, now = Date.now()) {
    if (!snapshot || typeof snapshot.id !== 'string' || !snapshot.id) return null;
    const items = [...load()];
    const idx = items.findIndex(g => g.id === snapshot.id);
    const prev = idx >= 0 ? items[idx] : null;
    const moves = snapshot.moves !== undefined ? normalizeMoves(snapshot.moves) : (prev?.moves || []);
    const moveCount = typeof snapshot.moveCount === 'number' ? snapshot.moveCount : moves.length;

    // Don't clutter history with empty 0-move blank games unless already tracked
    if (!prev && moveCount === 0 && !(snapshot.findings?.length) && !(snapshot.josekiFindings?.length)) return null;

    const record = {
      id: snapshot.id,
      source: snapshot.source === 'ogs' ? 'ogs' : 'local',
      ogsId: snapshot.source === 'ogs' ? (Number(snapshot.ogsId) || prev?.ogsId || null) : null,
      name: String(snapshot.name || prev?.name || (snapshot.source === 'ogs' ? `OGS game #${snapshot.ogsId}` : 'Practice game')),
      url: String(snapshot.url ?? prev?.url ?? ''),
      size: Number(snapshot.size) || prev?.size || 19,
      rules: String(snapshot.rules || prev?.rules || 'japanese'),
      komi: typeof snapshot.komi === 'number' ? snapshot.komi : (prev?.komi ?? 6.5),
      black: String(snapshot.black || prev?.black || 'Black'),
      white: String(snapshot.white || prev?.white || 'White'),
      moves,
      moveCount,
      status: String(snapshot.status || prev?.status || 'In progress'),
      startedAt: Number(snapshot.startedAt) || prev?.startedAt || now,
      updatedAt: Number(snapshot.updatedAt) || now,
      findings: prev?.findings || [],
      josekiFindings: prev?.josekiFindings || [],
    };

    if (idx >= 0) items[idx] = record;
    else items.unshift(record);
    persist(items);
    return record;
  }

  function recordFindings(gameId, gameSnapshot, matches, now = Date.now()) {
    if (!gameId || !Array.isArray(matches) || !matches.length) return { game: get(gameId), changed: false };
    const base = get(gameId) || upsertGame({ ...gameSnapshot, id: gameId }, now);
    if (!base) return { game: null, changed: false };
    const items = [...load()];
    const idx = items.findIndex(g => g.id === gameId);
    if (idx < 0) return { game: null, changed: false };
    const current = items[idx];
    const { findings, changed } = mergeRadarFindings(current.findings, matches, gameId, current, now);
    if (!changed) return { game: current, changed: false };
    const updated = {
      ...current,
      findings,
      updatedAt: Math.max(current.updatedAt || 0, now),
    };
    items[idx] = updated;
    persist(items);
    return { game: updated, changed: true };
  }

  function recordJosekiFindings(gameId, gameSnapshot, matches, now = Date.now()) {
    if (!gameId || !Array.isArray(matches) || !matches.length) return { game: get(gameId), changed: false };
    const base = get(gameId) || upsertGame({ ...gameSnapshot, id: gameId }, now);
    if (!base) return { game: null, changed: false };
    const items = [...load()];
    const idx = items.findIndex(g => g.id === gameId);
    if (idx < 0) return { game: null, changed: false };
    const current = items[idx];
    const { josekiFindings, changed } = mergeJosekiFindings(current.josekiFindings, matches, gameId, current, now);
    if (!changed) return { game: current, changed: false };
    const updated = {
      ...current,
      josekiFindings,
      updatedAt: Math.max(current.updatedAt || 0, now),
    };
    items[idx] = updated;
    persist(items);
    return { game: updated, changed: true };
  }

  function remove(id) {
    const items = load().filter(g => g.id !== id);
    persist(items);
  }

  function clear() {
    persist([]);
  }

  function stats() {
    const items = load();
    let tsumegoFindings = 0;
    let josekiFindings = 0;
    let gamesWithFindings = 0;
    for (const g of items) {
      const t = g.findings?.length || 0;
      const j = g.josekiFindings?.length || 0;
      tsumegoFindings += t;
      josekiFindings += j;
      if (t + j > 0) gamesWithFindings++;
    }
    return {
      totalGames: items.length,
      gamesWithFindings,
      totalFindings: tsumegoFindings + josekiFindings,
      tsumegoFindings,
      josekiFindings,
    };
  }

  return { list, get, upsertGame, recordFindings, recordJosekiFindings, remove, clear, stats };
}
