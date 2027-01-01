// GoTogether Tsumego Studio controller — Daily Weakness Training, Mastery & SRS, Categorized Game Relevance, Top 100 Missed, and 5,635-problem 101weiqi Library
import { TsumegoSession } from './tsumego-engine.js';
import { TsumegoBoard } from './tsumego-board.js';
import { createMissedLibrary, MAX_TOP_MISSED } from './tsumego-missed.js';
import { TSUMEGO_CATEGORIES, TSUMEGO_CATEGORY_MAP, MOTIF_LABELS, classifyProblemLibrary } from './tsumego-categories.js';
import { recordAttempt, syncGameOutcomesToProgress, getMasteryInfo, summarizeMastery, computeCategorySummary } from './tsumego-progress.js';
import { buildPlayerProfile, scoreMatchRelevance, scoreLibraryRelevance, createDailyStore } from './tsumego-relevance.js';
import { YOUTUBE_CHANNELS, formatTimestamp, youtubeTimestampUrl, youtubeEmbedUrl, matchVideosForContext } from './tsumego-videos.js';
import { isSoundEnabled, setSoundEnabled } from './sound.js';

const PROGRESS_KEY = 'gotogether-tsumego-progress-v1';
const LEGACY_PROGRESS_KEY = 'sente-tsumego-progress-v1';
const LAST_USER_KEY = 'gotogether-tsumego-last-user';
const LEGACY_LAST_USER_KEY = 'sente-tsumego-last-user';
const IDB_NAME = 'gotogether-tsumego-db';
const IDB_STORE = 'scans';

const escape = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function openScanDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function saveScanCache(key, payload) {
  const db = await openScanDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(payload, key.toLowerCase());
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

async function loadScanCache(key) {
  if (!key) return null;
  const db = await openScanDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key.toLowerCase());
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

function loadProgress() {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY) ?? localStorage.getItem(LEGACY_PROGRESS_KEY);
    const parsed = JSON.parse(raw || '{}');
    if (parsed && typeof parsed === 'object') return parsed;
  } catch { /* ignore */ }
  return {};
}

function saveProgress(prog) {
  try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(prog)); } catch { /* ignore */ }
}

function outcomeBadge(tag) {
  if (tag === 'PLAYED_TEXTBOOK_TRAP') return '<span class="tsu-badge tsu-badge-trap">Textbook Trap</span>';
  if (tag === 'MISSED_LOCAL') return '<span class="tsu-badge tsu-badge-missed">Missed Local</span>';
  if (tag === 'TENUKI_MISSED') return '<span class="tsu-badge tsu-badge-tenuki">Tenuki</span>';
  if (tag === 'PLAYED_CORRECT') return '<span class="tsu-badge tsu-badge-ok">Played Correct</span>';
  if (tag === 'LIVE_POSITION') return '<span class="tsu-badge tsu-badge-live">Mid-Game Match</span>';
  return `<span class="tsu-badge tsu-badge-rank">${escape(tag)}</span>`;
}

function masteryBadge(info) {
  if (!info || info.tier === 'new') return '';
  if (info.tier === 'game_proven') return '<span class="tsu-badge tsu-badge-proven">Game-Proven ★</span>';
  if (info.tier === 'mastered') return '<span class="tsu-badge tsu-badge-mastered">Mastered</span>';
  if (info.tier === 'improving') return `<span class="tsu-badge tsu-badge-improving">Improving · ${info.streak}×</span>`;
  if (info.tier === 'learning') return '<span class="tsu-badge tsu-badge-learning">Learning</span>';
  if (info.tier === 'needs_work') return '<span class="tsu-badge tsu-badge-trap">Needs Work</span>';
  return '';
}

function relevanceBadge(rel) {
  if (!rel || !Number.isFinite(rel.relevance)) return '';
  return `<span class="tsu-badge tsu-rel ${rel.tierClass || 'rel-medium'}" title="${escape((rel.reasons || []).join(' · '))}">Rel ${rel.relevance}</span>`;
}

function slotBadge(slotType, slotLabel) {
  const cls = slotType === 'srs_review'
    ? 'tsu-badge-srs'
    : slotType === 'from_games'
      ? 'tsu-badge-trap'
      : 'tsu-badge-cat';
  return `<span class="tsu-badge ${cls}">${escape(slotLabel)}</span>`;
}

function ogsRankingToRankNum(ranking) {
  if (typeof ranking !== 'number' || !Number.isFinite(ranking)) return -8;
  if (ranking >= 30) return Math.min(9, Math.round(ranking - 29));
  return Math.max(-25, Math.round(ranking - 30));
}

export function createTsumegoController({ mountEl, getSession, getHistoryGames = () => [] }) {
  const missedLib = createMissedLibrary();
  const dailyStore = createDailyStore();
  const state = {
    mounted: false,
    active: false,
    subtab: 'daily', // 'daily' | 'missed' | 'games' | 'library' | 'videos' | 'insights'
    libLoading: false,
    libError: '',
    books: [],
    bookBySlug: {},
    problems: [],
    probById: new Map(),
    categoryMap: new Map(),
    videoLessons: [],
    vChannel: 'all',
    vCategory: 'all',
    vSearch: '',
    activeVideoClip: null, // currently playing clip in inline embed
    profile: null,
    dailySet: null,
    dailyStreak: 0,
    selectedDailyPid: null,
    andataCache: new Map(),
    progress: loadProgress(),
    soundEnabled: isSoundEnabled(),

    // Top 100 Most Missed tab
    mBook: 'all',
    mCategory: 'all',
    mStatus: 'all',
    mSort: 'relevance',
    filteredMissed: [],
    selectedMissedPid: null,

    // OGS scan state
    scanUsername: localStorage.getItem(LAST_USER_KEY) || localStorage.getItem(LEGACY_LAST_USER_KEY) || '',
    scanLimit: 50,
    scanning: false,
    scanPhase: '',
    scanCurrent: 0,
    scanTotal: 1,
    scanFound: 0,
    scanError: '',
    scanResult: null, // { player, gamesScanned, gamesWithMatches, wins, losses, matches, scannedAt }
    worker: null,

    // Filters: Games view
    gOutcome: 'missed_all',
    gCategory: 'all',
    gBook: 'all',
    gSort: 'relevance',
    gDedup: true,
    filteredMatches: [],
    selectedMatchUid: null,
    showGameContext: false,
    showActualMove: false,

    // Filters: Library view
    lBook: 'all',
    lCategory: 'all',
    lRank: 'sweet_spot',
    lType: 'all',
    lStatus: 'all',
    lSort: 'relevance',
    lSearch: '',
    lPage: 1,
    filteredProblems: [],
    selectedProblemId: null,
    lFullBoard: false,
    lRandomized: false,
    lSym: 0,
    lSwap: false,

    // Sprint queue
    sprint: null, // { title, items: [{ problemId, matchUid?, dailyMode?, missedMode? }], idx, ok, fail }

    // Live mid-game match opened from Play or History view
    liveMatch: null,
    onReturnToGame: null,
    returnLabel: '← Back to game',

    // Active interactive session + board
    session: null,
    board: null,
  };

  function getTargetRankNum() {
    const r = state.scanResult?.player?.ranking ?? getSession()?.user?.ranking;
    return typeof r === 'number' && Number.isFinite(r) ? ogsRankingToRankNum(r) : -8;
  }

  function rebuildProfileAndDaily({ forceDaily = false } = {}) {
    if (!state.problems.length) return;
    const scanMatches = state.scanResult?.matches || [];
    const missedEntries = missedLib.list(state.progress, 'most_missed');

    // Also include history radar findings when syncing real-game proof
    const historyFindings = [];
    for (const g of getHistoryGames() || []) {
      for (const f of g.findings || []) {
        historyFindings.push({
          ...f,
          game_id: g.source === 'ogs' ? g.ogsId : g.id,
          game_name: f.game_name || g.name,
          game_date: f.game_date || (g.updatedAt ? new Date(g.updatedAt).toISOString().slice(0, 10) : ''),
        });
      }
    }
    const allGameMatches = [...scanMatches, ...historyFindings];
    const syncRes = syncGameOutcomesToProgress(state.progress, allGameMatches);
    if (syncRes.updated > 0) saveProgress(state.progress);

    state.profile = buildPlayerProfile({
      matches: allGameMatches,
      missedEntries,
      categoryMap: state.categoryMap,
      progressMap: state.progress,
      targetRankNum: getTargetRankNum(),
    });

    const dailyRes = dailyStore.getOrBuild({
      problems: state.problems,
      categoryMap: state.categoryMap,
      profile: state.profile,
      progressMap: state.progress,
      missedEntries,
      scanMatches,
      count: 8,
      force: forceDaily,
    });
    state.dailySet = dailyRes.set;
    state.dailyStreak = dailyRes.streak;
  }

  function getMatchRelevance(match) {
    return scoreMatchRelevance(match, {
      profile: state.profile,
      meta: state.categoryMap.get(match.problem_id),
      progressEntry: state.progress[String(match.problem_id)],
    });
  }

  function getLibraryRelevance(prob) {
    return scoreLibraryRelevance(prob, {
      profile: state.profile,
      meta: state.categoryMap.get(prob.id),
      progressEntry: state.progress[String(prob.id)],
    });
  }

  function getMatchesByPid() {
    const map = new Map();
    for (const m of state.scanResult?.matches || []) {
      let arr = map.get(m.problem_id);
      if (!arr) { arr = []; map.set(m.problem_id, arr); }
      arr.push(m);
    }
    return map;
  }

  function recordResult(problemId, result, durationMs = null, meta = null) {
    const opts = meta && typeof meta === 'object'
      ? meta
      : { clean: result === 'ok', usedHint: false, durationMs };
    recordAttempt(state.progress, problemId, result, opts);
    saveProgress(state.progress);

    const dailyUpdate = dailyStore.markResult(problemId, result);
    if (dailyUpdate) {
      state.dailySet = dailyUpdate.set;
      state.dailyStreak = dailyUpdate.streak;
    }

    if (state.sprint) {
      if (result === 'ok') state.sprint.ok++;
      else state.sprint.fail++;
    }
    renderTopStats();
    if (state.subtab === 'daily') { renderDailyBanner(); renderDailyList(); }
    if (state.subtab === 'missed') { applyMissedFilter(); renderMissedList(); renderMissedSummary(); }
    if (state.subtab === 'games') renderGamesList();
    if (state.subtab === 'library') renderLibraryList();
    renderSprintBar();
  }

  function syncHistoryMisses() {
    const games = getHistoryGames() || [];
    const findings = [];
    for (const g of games) {
      for (const f of g.findings || []) {
        findings.push({
          ...f,
          game_key: g.source === 'ogs' && g.ogsId ? `ogs:${g.ogsId}` : `local:${g.id}`,
          game_id: g.source === 'ogs' ? g.ogsId : g.id,
          game_name: f.game_name || g.name,
          game_url: f.game_url || g.url || '',
        });
      }
    }
    if (findings.length) missedLib.recordMatches(findings);
  }

  function applyMissedFilter() {
    const sortKey = state.mSort === 'relevance' ? 'most_missed' : state.mSort;
    const raw = missedLib.list(state.progress, sortKey);
    const list = raw.filter((e) => {
      if (state.mBook !== 'all' && e.book !== state.mBook) return false;
      const meta = state.categoryMap.get(e.problem_id);
      if (state.mCategory !== 'all' && meta?.category !== state.mCategory) return false;
      const mInfo = getMasteryInfo(state.progress[String(e.problem_id)]);
      if (state.mStatus === 'unsolved' && mInfo.solved > 0) return false;
      if (state.mStatus === 'review' && !mInfo.isDue && mInfo.tier !== 'needs_work') return false;
      if (state.mStatus === 'solved' && !(mInfo.solved > 0)) return false;
      if (state.mStatus === 'improved' && !mInfo.improved) return false;
      return true;
    });
    if (state.mSort === 'relevance') {
      list.sort((a, b) => {
        const ra = a.latest_context ? getMatchRelevance(a.latest_context).relevance : 0;
        const rb = b.latest_context ? getMatchRelevance(b.latest_context).relevance : 0;
        return rb - ra || (b.miss_count || 0) - (a.miss_count || 0);
      });
    }
    state.filteredMissed = list;
  }

  async function selectDailyProblem(problemId) {
    const item = (state.dailySet?.items || []).find((it) => it.problemId === problemId);
    const prob = state.probById.get(problemId);
    if (!item || !prob) return;

    state.liveMatch = null;
    state.onReturnToGame = null;
    state.selectedDailyPid = problemId;
    state.showGameContext = false;
    state.showActualMove = false;
    renderDailyList();

    const andata = await loadAndata(prob.book, prob.id);
    if (state.selectedDailyPid !== problemId || state.subtab !== 'daily') return;

    // Attach game context if this daily problem came from a game or missed library
    let ctx = null;
    if (item.matchUid) {
      ctx = (state.scanResult?.matches || []).find((m) => m.match_uid === item.matchUid) || null;
    }
    if (!ctx) {
      const mEntry = missedLib.get(problemId);
      if (mEntry?.latest_context) ctx = mEntry.latest_context;
    }

    state.session = new TsumegoSession(prob, {
      andata,
      sym: ctx?.sym ?? 0,
      dx: ctx?.dx ?? 0,
      dy: ctx?.dy ?? 0,
      colorSwapped: Boolean(ctx?.color_swapped),
      gameContext: ctx,
      showGameContext: state.showGameContext,
      showActualMove: state.showActualMove,
      soundEnabled: state.soundEnabled,
      onFinish: recordResult,
    });
    renderStage();
  }

  async function selectMissedProblem(problemId) {
    const entry = missedLib.get(problemId);
    if (!entry) return;
    const prob = state.probById.get(entry.problem_id);
    if (!prob) return;

    state.liveMatch = null;
    state.onReturnToGame = null;
    state.selectedMissedPid = entry.problem_id;
    state.showGameContext = false;
    state.showActualMove = false;
    renderMissedList();

    const andata = await loadAndata(prob.book, prob.id);
    if (state.selectedMissedPid !== entry.problem_id || state.subtab !== 'missed') return;

    const ctx = entry.latest_context || null;
    state.session = new TsumegoSession(prob, {
      andata,
      sym: ctx?.sym ?? 0,
      dx: ctx?.dx ?? 0,
      dy: ctx?.dy ?? 0,
      colorSwapped: Boolean(ctx?.color_swapped),
      gameContext: ctx,
      showGameContext: state.showGameContext,
      showActualMove: state.showActualMove,
      soundEnabled: state.soundEnabled,
      onFinish: recordResult,
    });
    renderStage();
  }

  async function ensureLibraryLoaded() {
    if (state.problems.length || state.libLoading) return;
    state.libLoading = true;
    state.libError = '';
    renderAll();
    try {
      const res = await fetch('/data/tsumego/index.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.books = data.books || [];
      state.bookBySlug = Object.fromEntries(state.books.map(b => [b.slug, b]));
      state.problems = data.problems || [];
      state.probById = new Map(state.problems.map(p => [p.id, p]));
      state.categoryMap = classifyProblemLibrary(state.problems);
      try {
        const vRes = await fetch('/data/tsumego/video-lessons.json');
        if (vRes.ok) {
          const vData = await vRes.json();
          state.videoLessons = Array.isArray(vData.segments) ? vData.segments : [];
        }
      } catch { /* video catalog is optional */ }
    } catch (err) {
      state.libError = `Could not load tsumego library (${err.message}).`;
    } finally {
      state.libLoading = false;
    }

    // Pre-fill username from signed-in OGS session if empty
    const ogsUser = getSession()?.user?.username;
    if (ogsUser && !state.scanUsername) state.scanUsername = ogsUser;

    // Load cached scan for current username if present
    if (state.scanUsername && !state.scanResult) {
      const cached = await loadScanCache(state.scanUsername);
      if (cached?.matches) {
        state.scanResult = cached;
        missedLib.recordMatches(cached.matches);
      }
    }
    syncHistoryMisses();
    rebuildProfileAndDaily();

    applyMissedFilter();
    applyGamesFilter();
    applyLibraryFilter();
    renderAll();

    if (state.subtab === 'daily' && state.dailySet?.items?.length && !state.selectedDailyPid) {
      const firstOpen = state.dailySet.items.find(it => !state.dailySet.completed?.[String(it.problemId)]) || state.dailySet.items[0];
      await selectDailyProblem(firstOpen.problemId);
    } else if (state.subtab === 'missed' && state.filteredMissed.length && !state.selectedMissedPid) {
      await selectMissedProblem(state.filteredMissed[0].problem_id);
    } else if (state.subtab === 'games' && state.filteredMatches.length && !state.selectedMatchUid) {
      await selectMatch(state.filteredMatches[0].match_uid);
    } else if (state.subtab === 'library' && state.filteredProblems.length && !state.selectedProblemId) {
      await selectLibraryProblem(state.filteredProblems[0].id);
    }
  }

  async function loadAndata(bookSlug, problemId) {
    let bookMap = state.andataCache.get(bookSlug);
    if (!bookMap) {
      const res = await fetch(`/data/tsumego/andata/${encodeURIComponent(bookSlug)}.json`);
      if (!res.ok) return null;
      bookMap = await res.json();
      state.andataCache.set(bookSlug, bookMap);
    }
    return bookMap[String(problemId)] || null;
  }

  function applyGamesFilter() {
    const raw = state.scanResult?.matches || [];
    let list = raw.filter((m) => {
      if (state.gOutcome === 'missed_all' && m.outcome_tag === 'PLAYED_CORRECT') return false;
      if (state.gOutcome === 'PLAYED_TEXTBOOK_TRAP' && m.outcome_tag !== 'PLAYED_TEXTBOOK_TRAP') return false;
      if (state.gOutcome === 'MISSED_LOCAL' && m.outcome_tag !== 'MISSED_LOCAL') return false;
      if (state.gOutcome === 'TENUKI_MISSED' && m.outcome_tag !== 'TENUKI_MISSED') return false;
      if (state.gOutcome === 'PLAYED_CORRECT' && m.outcome_tag !== 'PLAYED_CORRECT') return false;
      if (state.gBook !== 'all' && m.book !== state.gBook) return false;
      const meta = state.categoryMap.get(m.problem_id);
      if (state.gCategory !== 'all' && meta?.category !== state.gCategory) return false;
      return true;
    });

    if (state.gSort === 'relevance') {
      list.sort((a, b) => getMatchRelevance(b).relevance - getMatchRelevance(a).relevance || b.score - a.score);
    } else if (state.gSort === 'recent') {
      list.sort((a, b) => (b.game_date || '').localeCompare(a.game_date || '') || b.score - a.score);
    } else if (state.gSort === 'hardest') {
      list.sort((a, b) => (b.rank_num ?? -20) - (a.rank_num ?? -20) || b.score - a.score);
    } else {
      list.sort((a, b) => b.score - a.score);
    }

    if (state.gDedup) {
      const seen = new Set();
      list = list.filter((m) => {
        if (seen.has(m.problem_id)) return false;
        seen.add(m.problem_id);
        return true;
      });
    }
    state.filteredMatches = list;
  }

  function applyLibraryFilter() {
    const gamesByPid = getMatchesByPid();
    const q = state.lSearch.trim();
    const list = state.problems.filter((p) => {
      if (state.lBook !== 'all' && p.book !== state.lBook) return false;
      const meta = state.categoryMap.get(p.id);
      if (state.lCategory !== 'all' && meta?.category !== state.lCategory) return false;
      if (state.lType !== 'all' && p.qtype !== state.lType) return false;
      const rn = p.rank_num ?? -10;
      if (state.lRank === 'sweet_spot' && !(rn >= -12 && rn <= -3)) return false;
      if (state.lRank === 'beginner' && !(rn <= -13)) return false;
      if (state.lRank === 'ddk' && !(rn >= -12 && rn <= -10)) return false;
      if (state.lRank === 'sdk' && !(rn >= -9 && rn <= -1)) return false;
      if (state.lRank === 'dan' && !(rn >= 1)) return false;

      const mInfo = getMasteryInfo(state.progress[String(p.id)]);
      if (state.lStatus === 'unsolved' && mInfo.solved > 0) return false;
      if (state.lStatus === 'review' && !mInfo.isDue && mInfo.tier !== 'needs_work') return false;
      if (state.lStatus === 'solved' && !(mInfo.solved > 0)) return false;
      if (state.lStatus === 'improved' && !mInfo.improved) return false;
      if (state.lStatus === 'mastered' && mInfo.tier !== 'mastered' && mInfo.tier !== 'game_proven') return false;
      if (state.lStatus === 'in_games' && !gamesByPid.has(p.id)) return false;

      if (q && !String(p.id).includes(q)) return false;
      return true;
    });

    if (state.lSort === 'relevance') {
      list.sort((a, b) => getLibraryRelevance(b).relevance - getLibraryRelevance(a).relevance || a.id - b.id);
    } else if (state.lSort === 'hardest') {
      list.sort((a, b) => (b.rank_num ?? -20) - (a.rank_num ?? -20) || a.id - b.id);
    } else if (state.lSort === 'easiest') {
      list.sort((a, b) => (a.rank_num ?? -20) - (b.rank_num ?? -20) || a.id - b.id);
    }

    state.filteredProblems = list;
    const maxPage = Math.max(1, Math.ceil(list.length / 40));
    if (state.lPage > maxPage) state.lPage = 1;
  }

  async function selectMatch(matchUid) {
    const match = (state.scanResult?.matches || []).find(m => m.match_uid === matchUid);
    if (!match) return;
    const prob = state.probById.get(match.problem_id);
    if (!prob) return;

    state.liveMatch = null;
    state.onReturnToGame = null;
    state.selectedMatchUid = matchUid;
    state.showGameContext = false;
    state.showActualMove = false;
    renderGamesList();

    const andata = await loadAndata(prob.book, prob.id);
    if (state.selectedMatchUid !== matchUid || state.subtab !== 'games') return;

    state.session = new TsumegoSession(prob, {
      andata,
      sym: match.sym,
      dx: match.dx,
      dy: match.dy,
      colorSwapped: match.color_swapped,
      gameContext: match,
      showGameContext: state.showGameContext,
      showActualMove: state.showActualMove,
      soundEnabled: state.soundEnabled,
      onFinish: recordResult,
    });
    renderStage();
  }

  async function selectLibraryProblem(problemId, preserveRandom = false) {
    const prob = state.probById.get(problemId);
    if (!prob) return;
    state.liveMatch = null;
    state.onReturnToGame = null;
    state.selectedProblemId = problemId;
    if (!preserveRandom) {
      state.lRandomized = false;
      state.lSym = 0;
      state.lSwap = false;
    }
    renderLibraryList();

    const andata = await loadAndata(prob.book, prob.id);
    if (state.selectedProblemId !== problemId || state.subtab !== 'library') return;

    state.session = new TsumegoSession(prob, {
      andata,
      sym: state.lSym,
      colorSwapped: state.lSwap,
      fullBoard: state.lFullBoard,
      soundEnabled: state.soundEnabled,
      onFinish: recordResult,
    });
    renderStage();
  }

  function startOgsScan() {
    const input = mountEl.querySelector('#tsu-scan-user');
    const limitSel = mountEl.querySelector('#tsu-scan-limit');
    const username = (input?.value || state.scanUsername || '').trim();
    const limit = Number(limitSel?.value || state.scanLimit) || 50;
    if (!username) {
      state.scanError = 'Enter an OGS username (for example: djmacovei).';
      renderScanner();
      return;
    }

    state.scanUsername = username;
    state.scanLimit = limit;
    try { localStorage.setItem(LAST_USER_KEY, username); } catch { /* ignore */ }

    if (state.worker) { state.worker.terminate(); state.worker = null; }
    state.scanning = true;
    state.scanError = '';
    state.scanPhase = 'Starting scanner…';
    state.scanCurrent = 0;
    state.scanTotal = limit;
    state.scanFound = 0;
    renderScanner();

    const worker = new Worker('/src/tsumego-worker.js', { type: 'module' });
    state.worker = worker;
    worker.addEventListener('message', async (ev) => {
      const msg = ev.data;
      if (msg.type === 'progress') {
        state.scanPhase = msg.phase;
        state.scanCurrent = msg.current;
        state.scanTotal = Math.max(1, msg.total);
        state.scanFound = msg.matchesSoFar || 0;
        renderScanner();
      } else if (msg.type === 'done') {
        state.scanning = false;
        state.scanResult = msg;
        state.worker?.terminate();
        state.worker = null;
        await saveScanCache(msg.player?.username || username, msg);
        missedLib.recordMatches(msg.matches || []);
        rebuildProfileAndDaily();
        applyMissedFilter();
        applyGamesFilter();
        applyLibraryFilter();
        renderAll();
        if (state.subtab === 'daily' && state.dailySet?.items?.length) {
          await selectDailyProblem(state.dailySet.items[0].problemId);
        } else if (state.subtab === 'games' && state.filteredMatches.length) {
          await selectMatch(state.filteredMatches[0].match_uid);
        } else if (state.subtab === 'missed' && state.filteredMissed.length) {
          await selectMissedProblem(state.filteredMissed[0].problem_id);
        }
      } else if (msg.type === 'error') {
        state.scanning = false;
        state.scanError = msg.message || 'Scan failed.';
        state.worker?.terminate();
        state.worker = null;
        renderScanner();
      }
    });
    worker.addEventListener('error', (err) => {
      state.scanning = false;
      state.scanError = err.message || 'Worker error during OGS scan.';
      state.worker?.terminate();
      state.worker = null;
      renderScanner();
    });
    worker.postMessage({ type: 'scan', username, limit });
  }

  function cancelOgsScan() {
    if (state.worker) { state.worker.terminate(); state.worker = null; }
    state.scanning = false;
    state.scanPhase = '';
    renderScanner();
  }

  async function startSprint(mode, bookSlug = null) {
    let items = [];
    let title = '';
    const matches = state.scanResult?.matches || [];

    if (mode === 'daily') {
      title = `Daily Tsumego (${state.dailySet?.dateKey || 'Today'})`;
      items = (state.dailySet?.items || []).map(it => ({ problemId: it.problemId, dailyMode: true }));
    } else if (mode === 'srs_due') {
      title = 'Spaced Repetition Review';
      const due = [];
      for (const [pidStr, raw] of Object.entries(state.progress)) {
        const pid = Number(pidStr);
        if (!state.probById.has(pid)) continue;
        const info = getMasteryInfo(raw);
        if (info.isDue || info.tier === 'needs_work') due.push({ pid, rel: getLibraryRelevance(state.probById.get(pid)).relevance });
      }
      due.sort((a, b) => b.rel - a.rel);
      items = due.slice(0, 12).map(d => ({ problemId: d.pid }));
    } else if (mode === 'category' && bookSlug) {
      const cat = TSUMEGO_CATEGORY_MAP[bookSlug];
      title = `${cat?.label || bookSlug} Drill`;
      const pool = state.problems
        .filter(p => state.categoryMap.get(p.id)?.category === bookSlug)
        .filter(p => {
          const m = getMasteryInfo(state.progress[String(p.id)]);
          return m.tier !== 'mastered' && m.tier !== 'game_proven';
        })
        .sort((a, b) => getLibraryRelevance(b).relevance - getLibraryRelevance(a).relevance);
      items = pool.slice(0, 10).map(p => ({ problemId: p.id }));
    } else if (mode === 'top_missed' || mode === 'top_missed_unsolved') {
      const onlyUnsolved = mode === 'top_missed_unsolved';
      title = onlyUnsolved ? 'Top 100 Missed (Unsolved)' : 'Top 100 Most Missed';
      const ranked = missedLib.list(state.progress, onlyUnsolved ? 'unsolved' : 'most_missed');
      const pool = onlyUnsolved
        ? ranked.filter(e => !(state.progress[String(e.problem_id)]?.solved > 0))
        : ranked;
      items = pool.slice(0, MAX_TOP_MISSED).map(e => ({ problemId: e.problem_id, missedMode: true }));
    } else if (mode === 'traps') {
      title = 'Textbook Traps Sprint';
      const seen = new Set();
      for (const m of matches) {
        if (m.outcome_tag === 'PLAYED_TEXTBOOK_TRAP' && !seen.has(m.problem_id)) {
          seen.add(m.problem_id);
          items.push({ problemId: m.problem_id, matchUid: m.match_uid });
          if (items.length >= 10) break;
        }
      }
    } else if (mode === 'recurring') {
      title = 'Recurring Blind Spots';
      const byPid = getMatchesByPid();
      const sorted = [...byPid.entries()]
        .filter(([, ms]) => ms.some(m => m.outcome_tag !== 'PLAYED_CORRECT'))
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 10);
      items = sorted.map(([pid, ms]) => ({ problemId: pid, matchUid: ms[0].match_uid }));
    } else if (mode === 'review') {
      title = 'Review Failed Problems';
      for (const [pid, st] of Object.entries(state.progress)) {
        if (st.last_result === 'fail' && state.probById.has(Number(pid))) {
          items.push({ problemId: Number(pid) });
          if (items.length >= 10) break;
        }
      }
    } else if (mode === 'sweet_spot') {
      title = 'SDK Sweet Spot (12k–3k)';
      const pool = state.problems.filter(p => (p.rank_num ?? -10) >= -12 && (p.rank_num ?? -10) <= -3 && !(state.progress[String(p.id)]?.solved > 0));
      pool.sort(() => Math.random() - 0.5);
      items = pool.slice(0, 10).map(p => ({ problemId: p.id }));
    } else if (mode === 'book' && bookSlug) {
      title = `${state.bookBySlug[bookSlug]?.title || bookSlug} Sprint`;
      const pool = state.problems.filter(p => p.book === bookSlug && !(state.progress[String(p.id)]?.solved > 0));
      pool.sort(() => Math.random() - 0.5);
      items = pool.slice(0, 10).map(p => ({ problemId: p.id }));
    }

    if (!items.length) return;
    state.sprint = { title, items, idx: 0, ok: 0, fail: 0 };
    const first = items[0];
    if (first.dailyMode) {
      state.subtab = 'daily';
      renderAll();
      await selectDailyProblem(first.problemId);
    } else if (first.missedMode) {
      state.subtab = 'missed';
      state.mBook = 'all';
      state.mStatus = 'all';
      applyMissedFilter();
      renderAll();
      await selectMissedProblem(first.problemId);
    } else if (first.matchUid) {
      state.subtab = 'games';
      state.gOutcome = 'all';
      state.gBook = 'all';
      state.gDedup = false;
      applyGamesFilter();
      renderAll();
      await selectMatch(first.matchUid);
    } else {
      state.subtab = 'library';
      renderAll();
      await selectLibraryProblem(first.problemId);
    }
  }

  async function advanceSprint(delta) {
    if (!state.sprint) return;
    const next = state.sprint.idx + delta;
    if (next < 0 || next >= state.sprint.items.length) return;
    state.sprint.idx = next;
    const item = state.sprint.items[next];
    if (item.dailyMode) await selectDailyProblem(item.problemId);
    else if (item.missedMode) await selectMissedProblem(item.problemId);
    else if (item.matchUid && state.subtab === 'games') await selectMatch(item.matchUid);
    else await selectLibraryProblem(item.problemId);
  }

  async function stepList(delta) {
    if (state.sprint) return advanceSprint(delta);
    if (state.subtab === 'daily') {
      const list = state.dailySet?.items || [];
      const idx = list.findIndex(it => it.problemId === state.selectedDailyPid);
      const next = idx + delta;
      if (next >= 0 && next < list.length) {
        await selectDailyProblem(list[next].problemId);
      }
    } else if (state.subtab === 'missed') {
      const idx = state.filteredMissed.findIndex(e => e.problem_id === state.selectedMissedPid);
      const next = idx + delta;
      if (next >= 0 && next < state.filteredMissed.length) {
        await selectMissedProblem(state.filteredMissed[next].problem_id);
      }
    } else if (state.subtab === 'games') {
      const idx = state.filteredMatches.findIndex(m => m.match_uid === state.selectedMatchUid);
      const next = idx + delta;
      if (next >= 0 && next < state.filteredMatches.length) {
        await selectMatch(state.filteredMatches[next].match_uid);
      }
    } else if (state.subtab === 'library') {
      const idx = state.filteredProblems.findIndex(p => p.id === state.selectedProblemId);
      const next = idx + delta;
      if (next >= 0 && next < state.filteredProblems.length) {
        state.lPage = Math.floor(next / 40) + 1;
        await selectLibraryProblem(state.filteredProblems[next].id);
      }
    }
  }

  // ---------------- RENDERING ----------------

  function renderTopStats() {
    const solvedEl = mountEl.querySelector('#tsu-solved-count');
    const masteredEl = mountEl.querySelector('#tsu-mastered-count');
    const reviewEl = mountEl.querySelector('#tsu-review-count');
    const dailyBadge = mountEl.querySelector('#tsu-daily-pill');
    const missedBadge = mountEl.querySelector('#tsu-missed-pill');
    const gamesBadge = mountEl.querySelector('#tsu-games-pill');
    const libBadge = mountEl.querySelector('#tsu-lib-pill');
    const videosBadge = mountEl.querySelector('#tsu-videos-pill');
    const entries = Object.values(state.progress);
    const solved = entries.filter(v => v.solved > 0).length;
    const summary = summarizeMastery(state.progress);
    const mStats = missedLib.stats(state.progress);
    const dailyDone = Object.keys(state.dailySet?.completed || {}).length;
    const dailyTotal = state.dailySet?.items?.length || 8;
    if (solvedEl) solvedEl.textContent = String(solved);
    if (masteredEl) masteredEl.textContent = String(summary.mastered + summary.gameProven);
    if (reviewEl) reviewEl.textContent = String(summary.dueNow);
    if (dailyBadge) dailyBadge.textContent = `${dailyDone}/${dailyTotal}`;
    if (missedBadge) missedBadge.textContent = String(mStats.totalProblems);
    if (gamesBadge) gamesBadge.textContent = String(state.scanResult?.matches?.length || 0);
    if (libBadge) libBadge.textContent = state.problems.length ? state.problems.length.toLocaleString() : '5,635';
    if (videosBadge) videosBadge.textContent = String(state.videoLessons.length);
  }

  function renderDailyBanner() {
    const host = mountEl.querySelector('#tsu-daily-banner');
    if (!host) return;
    const ds = state.dailySet;
    const items = ds?.items || [];
    const done = Object.keys(ds?.completed || {}).length;
    const pct = items.length ? Math.round((done / items.length) * 100) : 0;
    const summary = summarizeMastery(state.progress);
    const weakCats = state.profile?.topWeakCategories || [];
    const weakLine = weakCats.length
      ? `Targeting your game weaknesses: ${weakCats.map(c => `<strong>${escape(c.shortLabel)}</strong>`).join(' · ')}`
      : 'Balanced daily set across core categories. Scan your OGS games to personalize to your exact weaknesses.';

    host.innerHTML = `
      <div class="tsu-scanner-row">
        <div style="display:grid;gap:4px;flex:1;min-width:240px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span style="font-size:14.5px;font-weight:750;color:var(--ink)">Today's Tsumego · ${escape(ds?.dateKey || '')}</span>
            <span class="tsu-badge ${done >= items.length && items.length ? 'tsu-badge-ok' : 'tsu-badge-cat'}">${done} / ${items.length} done</span>
            ${state.dailyStreak > 0 ? `<span class="tsu-badge tsu-badge-proven">${state.dailyStreak}-day streak</span>` : ''}
            ${summary.gameProven > 0 ? `<span class="tsu-badge tsu-badge-proven">${summary.gameProven} Game-Proven ★</span>` : ''}
            ${summary.dueNow > 0 ? `<span class="tsu-badge tsu-badge-srs">${summary.dueNow} SRS due</span>` : ''}
          </div>
          <div style="font-size:12px;color:var(--muted)">${weakLine}</div>
        </div>
        <div class="tsu-scan-meta" style="gap:7px">
          <button type="button" class="button primary" data-tsu-sprint="daily" ${items.length ? '' : 'disabled'}>${done > 0 && done < items.length ? 'Resume Daily Set' : 'Start Daily Set'}</button>
          <button type="button" class="button outline" data-tsu="regen-daily">New Set</button>
          ${!state.profile?.hasGameData ? '<button type="button" class="button outline" data-tsu-tab="games">Personalize from OGS</button>' : ''}
        </div>
      </div>
      <div class="tsu-progress-bar"><div class="tsu-progress-fill" style="width:${pct}%"></div></div>
    `;
  }

  function renderDailyList() {
    const listEl = mountEl.querySelector('#tsu-daily-list');
    const countEl = mountEl.querySelector('#tsu-daily-list-count');
    if (!listEl) return;
    const items = state.dailySet?.items || [];
    const completed = state.dailySet?.completed || {};
    const doneCount = Object.keys(completed).length;
    if (countEl) countEl.textContent = `${doneCount}/${items.length} completed`;

    if (!items.length) {
      listEl.innerHTML = '<div class="tsu-empty">Loading your personalized Daily Tsumego set…</div>';
      return;
    }

    listEl.innerHTML = items.map((it, idx) => {
      const prob = state.probById.get(it.problemId);
      const book = prob ? (state.bookBySlug[prob.book] || {}) : {};
      const sel = it.problemId === state.selectedDailyPid ? ' selected' : '';
      const status = completed[String(it.problemId)];
      const mInfo = getMasteryInfo(state.progress[String(it.problemId)]);
      const mark = status === 'ok' ? ' ✓' : status === 'fail' ? ' ✗' : '';
      return `<button type="button" class="tsu-item${sel}${status === 'ok' ? ' daily-done' : ''}" data-tsu-daily="${it.problemId}">
        <div class="tsu-item-top">
          <span class="tsu-badge tsu-badge-rank">#${idx + 1}</span>
          ${slotBadge(it.slotType, it.slotLabel)}
          <span class="tsu-badge tsu-badge-cat">${escape(it.categoryShort)}</span>
          ${relevanceBadge({ relevance: it.relevance, tierClass: it.relevance >= 80 ? 'rel-critical' : it.relevance >= 62 ? 'rel-high' : 'rel-medium', reasons: [it.reason] })}
        </div>
        <div class="tsu-item-title">${escape(book.title || prob?.book || '')} · #${it.problemId} (${escape(prob?.level || '')})${mark}</div>
        <div class="tsu-item-meta">
          <span>${escape(it.reason)}</span>
          ${masteryBadge(mInfo)}
        </div>
      </button>`;
    }).join('');
  }

  function renderMissedSummary() {
    const host = mountEl.querySelector('#tsu-missed-banner');
    if (!host) return;
    const st = missedLib.stats(state.progress);
    host.innerHTML = `
      <div class="tsu-scanner-row">
        <div style="display:grid;gap:3px">
          <div style="font-size:13.5px;font-weight:750;color:var(--ink)">Top ${MAX_TOP_MISSED} Most Missed Tsumego Library</div>
          <div style="font-size:12px;color:var(--muted)">
            ${st.totalProblems
              ? `<strong>${st.totalProblems}</strong> / ${MAX_TOP_MISSED} tracked · <strong>${st.totalMisses}</strong> misses (${st.totalTraps} textbook traps) across <strong>${st.distinctGames}</strong> historic games · <strong>${st.solvedCount}</strong> solved`
              : 'Automatically collects your 100 most frequently missed tsumego across scanned OGS games and game history.'}
          </div>
        </div>
        <div class="tsu-scan-meta" style="gap:7px">
          <button type="button" class="button primary" data-tsu-sprint="top_missed" ${st.totalProblems ? '' : 'disabled'}>Work on Top ${st.totalProblems || 100} Missed</button>
          <button type="button" class="button outline" data-tsu-sprint="top_missed_unsolved" ${st.unsolvedCount ? '' : 'disabled'}>Practice Unsolved (${st.unsolvedCount})</button>
          <button type="button" class="button outline" data-tsu-tab="games">Scan OGS Games</button>
          ${st.totalProblems ? '<button type="button" class="button outline" data-tsu="clear-missed">Clear</button>' : ''}
        </div>
      </div>
    `;
  }

  function renderMissedList() {
    const listEl = mountEl.querySelector('#tsu-missed-list');
    const countEl = mountEl.querySelector('#tsu-missed-list-count');
    if (!listEl) return;
    if (countEl) countEl.textContent = `${state.filteredMissed.length} of ${MAX_TOP_MISSED}`;

    if (!missedLib.stats(state.progress).totalProblems) {
      listEl.innerHTML = '<div class="tsu-empty">No missed historic tsumego saved yet. Click <strong>Scan OGS Games</strong> (or scan moves in <strong>History</strong>) to build your Top 100 Most Missed library.</div>';
      return;
    }
    if (!state.filteredMissed.length) {
      listEl.innerHTML = '<div class="tsu-empty">No Top 100 Missed problems match your current filters.</div>';
      return;
    }

    listEl.innerHTML = state.filteredMissed.map((e) => {
      const sel = e.problem_id === state.selectedMissedPid ? ' selected' : '';
      const mInfo = getMasteryInfo(state.progress[String(e.problem_id)]);
      const meta = state.categoryMap.get(e.problem_id);
      const rel = e.latest_context ? getMatchRelevance(e.latest_context) : null;
      const mark = mInfo.solved > 0 ? ' ✓' : mInfo.tier === 'needs_work' ? ' ✗' : '';
      const ctx = e.latest_context;
      return `<button type="button" class="tsu-item${sel}" data-tsu-missed="${e.problem_id}">
        <div class="tsu-item-top">
          <span class="tsu-badge tsu-badge-rank">#${e.rank}</span>
          <span class="tsu-badge tsu-badge-missed">Missed ×${e.miss_count}</span>
          ${meta ? `<span class="tsu-badge tsu-badge-cat">${escape(meta.categoryShort)}</span>` : ''}
          ${rel ? relevanceBadge(rel) : ''}
          ${masteryBadge(mInfo)}
        </div>
        <div class="tsu-item-title">${escape(e.book_title || e.book)} · #${e.problem_id} (${escape(e.level)})${mark}</div>
        <div class="tsu-item-meta">
          ${ctx ? `<span>Latest: ${escape(ctx.game_name)} (M${ctx.move_num})</span><span>·</span><span>${escape(e.last_game_date)}</span>` : `<span>${escape(e.last_game_date)}</span>`}
        </div>
      </button>`;
    }).join('');
  }

  function renderScanner() {
    const host = mountEl.querySelector('#tsu-scanner');
    if (!host) return;
    const r = state.scanResult;
    const pct = Math.round((state.scanCurrent / Math.max(1, state.scanTotal)) * 100);
    host.innerHTML = `
      <div class="tsu-scanner-row">
        <label for="tsu-scan-user">OGS Player</label>
        <input id="tsu-scan-user" class="tsu-input" type="text" placeholder="e.g. djmacovei" value="${escape(state.scanUsername)}" ${state.scanning ? 'disabled' : ''} />
        <select id="tsu-scan-limit" class="tsu-select" aria-label="Games to scan" ${state.scanning ? 'disabled' : ''}>
          <option value="25" ${state.scanLimit === 25 ? 'selected' : ''}>Last 25 games</option>
          <option value="50" ${state.scanLimit === 50 ? 'selected' : ''}>Last 50 games</option>
          <option value="100" ${state.scanLimit === 100 ? 'selected' : ''}>Last 100 games</option>
        </select>
        ${state.scanning
          ? '<button type="button" class="button outline" data-tsu="cancel-scan">Cancel</button>'
          : '<button type="button" class="button primary" data-tsu="start-scan">Scan OGS Games</button>'}
        <div class="tsu-scan-meta">
          ${r ? `<span><b>${escape(r.player?.username || state.scanUsername)}</b> · ${r.gamesScanned} games (${r.wins ?? 0}W–${r.losses ?? 0}L) · <b>${r.matches.length}</b> moments across ${r.gamesWithMatches} games</span>` : '<span>Matches your finished 19×19 OGS games against all 5,635 problems in your browser.</span>'}
        </div>
      </div>
      ${state.scanning ? `
        <div class="tsu-progress-wrap">
          <div class="tsu-progress-bar"><div class="tsu-progress-fill" style="width:${pct}%"></div></div>
          <div class="tsu-progress-text"><span>${escape(state.scanPhase)}</span><span>${state.scanFound} moments found</span></div>
        </div>` : ''}
      ${state.scanError ? `<div class="notice">${escape(state.scanError)}</div>` : ''}
    `;
  }

  function renderGamesList() {
    const listEl = mountEl.querySelector('#tsu-games-list');
    const countEl = mountEl.querySelector('#tsu-games-list-count');
    if (!listEl) return;
    if (countEl) countEl.textContent = `${state.filteredMatches.length} moments`;

    if (!state.scanResult) {
      listEl.innerHTML = '<div class="tsu-empty">Enter an OGS username above and click <strong>Scan OGS Games</strong> to find tsumego and tesuji from your real games—or switch to <strong>101weiqi Library</strong> to practice all 5,635 problems right away.</div>';
      return;
    }
    if (!state.filteredMatches.length) {
      listEl.innerHTML = '<div class="tsu-empty">No matched moments match your current filters.</div>';
      return;
    }

    listEl.innerHTML = state.filteredMatches.map((m) => {
      const sel = m.match_uid === state.selectedMatchUid ? ' selected' : '';
      const mInfo = getMasteryInfo(state.progress[String(m.problem_id)]);
      const meta = state.categoryMap.get(m.problem_id);
      const rel = getMatchRelevance(m);
      const mark = mInfo.solved > 0 ? ' ✓' : mInfo.tier === 'needs_work' ? ' ✗' : '';
      return `<button type="button" class="tsu-item${sel}" data-tsu-match="${escape(m.match_uid)}">
        <div class="tsu-item-top">
          ${outcomeBadge(m.outcome_tag)}
          ${meta ? `<span class="tsu-badge tsu-badge-cat">${escape(meta.categoryShort)}</span>` : ''}
          ${relevanceBadge(rel)}
          ${masteryBadge(mInfo)}
        </div>
        <div class="tsu-item-title">${escape(m.game_name)} · Move ${m.move_num}${mark}</div>
        <div class="tsu-item-meta">
          <span>${escape(m.level)} · ${escape(m.book_title)}</span>
          <span>·</span>
          <span>Played ${escape(m.actual_move)} / Key ${escape(m.sol0_human)}</span>
          ${rel.reasons[0] ? `<span>·</span><span>${escape(rel.reasons[0])}</span>` : ''}
        </div>
      </button>`;
    }).join('');
  }

  function renderLibraryList() {
    const listEl = mountEl.querySelector('#tsu-lib-list');
    const countEl = mountEl.querySelector('#tsu-lib-list-count');
    const pagerEl = mountEl.querySelector('#tsu-lib-pager');
    if (!listEl) return;

    const total = state.filteredProblems.length;
    const perPage = 40;
    const maxPage = Math.max(1, Math.ceil(total / perPage));
    const page = Math.min(state.lPage, maxPage);
    const slice = state.filteredProblems.slice((page - 1) * perPage, page * perPage);
    const gamesByPid = getMatchesByPid();

    if (countEl) countEl.textContent = `${total.toLocaleString()} problems`;

    if (!slice.length) {
      listEl.innerHTML = '<div class="tsu-empty">No problems match your current filters.</div>';
    } else {
      listEl.innerHTML = slice.map((p) => {
        const sel = p.id === state.selectedProblemId ? ' selected' : '';
        const book = state.bookBySlug[p.book] || {};
        const mInfo = getMasteryInfo(state.progress[String(p.id)]);
        const meta = state.categoryMap.get(p.id);
        const rel = getLibraryRelevance(p);
        const mark = mInfo.solved > 0 ? ' ✓' : mInfo.tier === 'needs_work' ? ' ✗' : '';
        const inGames = gamesByPid.get(p.id)?.length || 0;
        return `<button type="button" class="tsu-item${sel}" data-tsu-prob="${p.id}">
          <div class="tsu-item-top">
            <span class="tsu-badge tsu-badge-rank">#${p.id} · ${escape(p.level)}</span>
            ${meta ? `<span class="tsu-badge tsu-badge-cat">${escape(meta.categoryShort)}</span>` : ''}
            ${relevanceBadge(rel)}
            ${masteryBadge(mInfo)}
          </div>
          <div class="tsu-item-title">${escape(book.title || p.book)}${mark}</div>
          <div class="tsu-item-meta">
            <span>${p.blackfirst ? 'Black to play' : 'White to play'}</span>
            <span>·</span>
            <span>${p.best_line.length} moves</span>
            ${inGames ? `<span>·</span><span style="color:var(--accent);font-weight:700">In ${inGames} game${inGames > 1 ? 's' : ''}</span>` : rel.reasons[0] ? `<span>·</span><span>${escape(rel.reasons[0])}</span>` : ''}
          </div>
        </button>`;
      }).join('');
    }

    if (pagerEl) {
      pagerEl.innerHTML = `
        <button type="button" data-tsu="lib-prev" ${page <= 1 ? 'disabled' : ''}>← Prev</button>
        <span>Page ${page} of ${maxPage}</span>
        <button type="button" data-tsu="lib-next" ${page >= maxPage ? 'disabled' : ''}>Next →</button>
      `;
    }
  }

  function renderSprintBar() {
    const bar = mountEl.querySelector('#tsu-sprint-bar');
    if (!bar) return;
    if (!state.sprint) {
      bar.classList.add('tsu-hidden');
      bar.innerHTML = '';
      return;
    }
    const s = state.sprint;
    bar.classList.remove('tsu-hidden');
    bar.innerHTML = `
      <div><strong>${escape(s.title)}</strong> · Problem ${s.idx + 1} / ${s.items.length} · ${s.ok} solved · ${s.fail} missed</div>
      <div style="display:flex;gap:6px">
        <button type="button" class="button outline" style="min-height:28px;padding:0 9px;font-size:11px" data-tsu="next-item" ${s.idx + 1 >= s.items.length ? 'disabled' : ''}>Next →</button>
        <button type="button" class="button outline" style="min-height:28px;padding:0 9px;font-size:11px" data-tsu="exit-sprint">Exit</button>
      </div>
    `;
  }

  function renderStage() {
    const stageEl = mountEl.querySelector('#tsu-stage');
    if (!stageEl) return;

    if (!state.session) {
      stageEl.innerHTML = `<div class="card tsu-empty">${state.subtab === 'missed'
        ? 'Select a problem from your Top 100 Most Missed library on the left—or click <strong>Work on Top 100 Missed</strong> above—to start practicing.'
        : state.subtab === 'games'
          ? 'Select a matched game moment on the left—or scan your OGS games above—to start solving.'
          : 'Select a problem from the 101weiqi library on the left to start solving.'}</div>`;
      return;
    }

    const s = state.session;
    const p = s.problem;
    const book = state.bookBySlug[p.book] || {};
    const meta = state.categoryMap.get(p.id);
    const mInfo = getMasteryInfo(state.progress[String(p.id)]);
    const gc = s.gameContext;
    const rel = gc && gc.outcome_tag !== 'LIVE_POSITION'
      ? getMatchRelevance(gc)
      : getLibraryRelevance(p);
    const isLive = gc?.outcome_tag === 'LIVE_POSITION';
    const missedEntry = state.subtab === 'missed' ? missedLib.get(p.id) : null;
    const dailyItem = state.subtab === 'daily'
      ? (state.dailySet?.items || []).find(it => it.problemId === p.id)
      : null;
    const hasBoardCtx = Boolean((gc?.game_B?.length || 0) + (gc?.game_W?.length || 0) > 0);
    const statusClass = s.status === 'ok' ? 'ok' : s.status === 'fail' ? 'fail' : s.status === 'variation' ? 'variation' : s.status === 'showing_solution' ? 'solution' : '';
    const turnColor = s.firstColor === 1 ? 'Black' : 'White';
    const gamesByPid = getMatchesByPid();
    const sameShapeGames = gamesByPid.get(p.id) || [];
    const motifChips = (meta?.motifs || []).slice(0, 4).map(m => `<span class="tsu-badge tsu-badge-rank">${escape(MOTIF_LABELS[m] || m)}</span>`).join('');
    const relatedVideos = state.videoLessons.length && meta
      ? matchVideosForContext(state.videoLessons, { category: meta.category, motifs: meta.motifs || [], limit: 3 })
      : [];
    const stagePlayingClip = state.activeVideoClip && relatedVideos.some(v => v.id === state.activeVideoClip.id)
      ? state.activeVideoClip
      : null;
    const srsText = mInfo.gameProven
      ? `Proven in OGS game${mInfo.lastGameCorrectName ? ` (${mInfo.lastGameCorrectName})` : ''}`
      : mInfo.isDue
        ? 'Due for review now'
        : mInfo.daysUntilDue > 0
          ? `Next SRS review in ${mInfo.daysUntilDue}d`
          : 'Unpracticed';

    stageEl.innerHTML = `
      ${isLive && state.onReturnToGame ? `
        <div class="tsu-live-bar">
          <div><strong>Tsumego radar finding</strong> · Move ${gc.move_num}${gc.region ? ` · ${escape(gc.region)}` : ''}</div>
          <button type="button" class="button outline" style="min-height:30px;padding:0 10px;font-size:12px" data-tsu="return-to-game">${escape(state.returnLabel || '← Back to game')}</button>
        </div>
      ` : ''}
      <div id="tsu-sprint-bar" class="tsu-sprint-bar ${state.sprint ? '' : 'tsu-hidden'}"></div>
      <div class="card tsu-problem-head">
        <div>
          <h2><span class="stone ${s.firstColor === 1 ? 'black' : 'white'}" style="width:18px;height:18px"></span> ${turnColor} to play · #${p.id}${state.subtab === 'library' && state.lRandomized && !isLive ? ' (Randomized)' : ''}</h2>
          <div class="tsu-item-meta" style="margin-top:4px">
            ${dailyItem ? slotBadge(dailyItem.slotType, dailyItem.slotLabel) : ''}
            ${gc ? outcomeBadge(gc.outcome_tag) : ''}
            ${meta ? `<span class="tsu-badge tsu-badge-cat">${escape(meta.categoryLabel)}</span>` : ''}
            ${relevanceBadge(rel)}
            ${masteryBadge(mInfo)}
            <span class="tsu-badge tsu-badge-rank">${escape(p.level)}</span>
            <span>${escape(book.title || p.book)}</span>
          </div>
        </div>
        <div class="tsu-problem-links">
          ${gc && gc.game_url ? `<a class="tsu-ext-link" href="${escape(gc.game_url)}/${gc.move_num}" target="_blank" rel="noreferrer">OGS Move ${gc.move_num} ↗</a>` : ''}
          <a class="tsu-ext-link" href="https://www.101weiqi.com/q/${p.id}/" target="_blank" rel="noreferrer">101weiqi #${p.id} ↗</a>
        </div>
      </div>

      <div class="card tsu-mastery-strip">
        <div class="tsu-kv"><small>Mastery</small><strong>${escape(mInfo.label)}${mInfo.streak > 0 ? ` · ${mInfo.streak}× clean streak` : ''}</strong></div>
        <div class="tsu-kv"><small>Spaced Review</small><strong>${escape(srsText)}</strong></div>
        <div class="tsu-kv"><small>Game Relevance</small><strong>${rel.relevance}/100 (${escape(rel.tier)})</strong></div>
        <div class="tsu-kv"><small>Why Relevant</small><strong>${escape((dailyItem ? [dailyItem.reason, ...rel.reasons] : rel.reasons).filter(Boolean).slice(0, 2).join(' · ') || (meta ? meta.categoryLabel : p.qtype))}</strong></div>
        ${motifChips ? `<div class="tsu-motif-row">${motifChips}</div>` : ''}
      </div>

      <div class="tsu-board-wrap">
        <div class="board-shell">
          <canvas id="tsu-canvas" class="tsu-canvas" width="540" height="540"></canvas>
        </div>
      </div>

      <div class="tsu-status ${statusClass}">
        <span>${escape(s.statusMsg)}</span>
        <span style="font-size:11px;opacity:.75">${s.movesPlayed.length} ${s.movesPlayed.length === 1 ? 'move' : 'moves'}</span>
      </div>

      <div class="tsu-controls">
        <button type="button" class="button outline" data-tsu="retry">Retry (R)</button>
        <button type="button" class="button outline" data-tsu="hint">Hint (H)</button>
        <button type="button" class="button outline" data-tsu="solution">Solution (S)</button>
        ${gc ? `
          ${hasBoardCtx ? `<button type="button" class="button outline ${state.showGameContext ? 'active-toggle' : ''}" data-tsu="toggle-game">Show Actual Game Board (G)</button>` : ''}
          ${isLive || !gc.actual_pt ? '' : `<button type="button" class="button outline ${state.showActualMove ? 'active-toggle' : ''}" data-tsu="toggle-actual">Mark My Game Move (M)</button>`}
        ` : `
          <button type="button" class="button outline ${state.lRandomized ? 'active-toggle' : ''}" data-tsu="randomize">Randomize (F)</button>
          <button type="button" class="button outline ${state.lFullBoard ? 'active-toggle' : ''}" data-tsu="toggle-full">Full 19×19</button>
        `}
        <span style="margin-left:auto;display:flex;gap:6px">
          <button type="button" class="button outline" data-tsu="prev-item">← Prev</button>
          <button type="button" class="button primary" data-tsu="next-item">Next →</button>
        </span>
      </div>

      ${gc ? (isLive ? `
        <div class="card tsu-context-card">
          <div class="tsu-context-grid">
            <div class="tsu-kv"><small>Game Context</small><strong>${escape(gc.game_name || 'Current game')}</strong></div>
            <div class="tsu-kv"><small>Position</small><strong>Move ${gc.move_num}${gc.region ? ` · ${escape(gc.region)}` : ''}</strong></div>
            <div class="tsu-kv"><small>Shape Match</small><strong>${gc.matched_stones}/${gc.problem_stones} stones (${Math.round((gc.recall || 0) * 100)}%)</strong></div>
            <div class="tsu-kv"><small>${s.status === 'playing' ? 'Vital Point' : 'Tsumego Key'}</small><strong>${s.status === 'playing' ? 'Hidden until solved' : escape(gc.sol0_human)}</strong></div>
          </div>
        </div>
      ` : `
        <div class="card tsu-context-card">
          <div class="tsu-context-grid">
            <div class="tsu-kv"><small>OGS Game</small><strong>${escape(gc.game_name)}</strong></div>
            <div class="tsu-kv"><small>Move & Date</small><strong>Move ${gc.move_num} · ${escape(gc.game_date)}</strong></div>
            <div class="tsu-kv"><small>You Played</small><strong>${gc.player_color === 'B' ? 'Black' : 'White'} ${escape(gc.actual_move)}</strong></div>
            <div class="tsu-kv"><small>Tsumego Key</small><strong>${escape(gc.sol0_human)} (${gc.matched_stones}/${gc.problem_stones} stones)</strong></div>
          </div>
          ${missedEntry?.occurrence_list?.length ? `
            <div>
              <div style="font-size:11px;font-weight:750;color:var(--muted);margin-bottom:5px">Missed ${missedEntry.miss_count}× across historic games (${missedEntry.trap_count} textbook trap${missedEntry.trap_count === 1 ? '' : 's'}):</div>
              <div class="tsu-recur-chips">
                ${missedEntry.occurrence_list.slice(0, 10).map(occ => occ.game_url
                  ? `<a class="tsu-ext-link" href="${escape(occ.game_url)}/${occ.move_num}" target="_blank" rel="noreferrer">${escape(occ.game_name)} (M${occ.move_num} · ${escape(occ.game_date)}) ↗</a>`
                  : `<span class="tsu-badge tsu-badge-rank">${escape(occ.game_name)} (M${occ.move_num})</span>`).join('')}
              </div>
            </div>` : (sameShapeGames.length > 1 ? `
            <div>
              <div style="font-size:11px;font-weight:750;color:var(--muted);margin-bottom:5px">This same shape appeared in ${sameShapeGames.length} of your OGS games:</div>
              <div class="tsu-recur-chips">
                ${sameShapeGames.slice(0, 8).map(om => `<button type="button" data-tsu-match="${escape(om.match_uid)}">${escape(om.game_name)} (M${om.move_num})</button>`).join('')}
              </div>
            </div>` : '')}
        </div>
      `) : (sameShapeGames.length ? `
        <div class="card tsu-context-card">
          <div style="font-size:11.5px;font-weight:750;color:var(--accent)">Appeared in ${sameShapeGames.length} of your scanned OGS games:</div>
          <div class="tsu-recur-chips">
            ${sameShapeGames.slice(0, 8).map(om => `<button type="button" data-tsu-jump-match="${escape(om.match_uid)}">${escape(om.game_name)} · M${om.move_num}</button>`).join('')}
          </div>
        </div>` : '')}
      ${relatedVideos.length ? `
        <div class="card tsu-context-card tsu-stage-videos">
          <div class="tsu-stage-videos-head">
            <span style="font-size:12px;font-weight:750;color:var(--ink)">Video lessons for ${escape(meta?.categoryShort || 'this shape')}</span>
            <button type="button" class="text-button" data-tsu-cat-videos="${escape(meta?.category || 'all')}">Browse all →</button>
          </div>
          ${stagePlayingClip ? `
            <div class="tsu-embed-card">
              <div class="tsu-embed-bar">
                <span><strong>${escape(stagePlayingClip.channelName)}</strong> · ${escape(stagePlayingClip.topic)} (${escape(stagePlayingClip.timestampLabel || formatTimestamp(stagePlayingClip.startSec))})</span>
                <div style="display:flex;gap:8px;align-items:center">
                  <a class="tsu-ext-link" href="${escape(youtubeTimestampUrl(stagePlayingClip.videoId, stagePlayingClip.startSec))}" target="_blank" rel="noreferrer">YouTube ↗</a>
                  <button type="button" class="button outline" style="min-height:26px;padding:0 8px;font-size:11px" data-tsu="close-video">Close</button>
                </div>
              </div>
              <div class="tsu-embed-frame">
                <iframe src="${escape(youtubeEmbedUrl(stagePlayingClip.videoId, stagePlayingClip.startSec))}" title="${escape(stagePlayingClip.videoTitle)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>
              </div>
            </div>` : ''}
          <div class="tsu-stage-video-list">
            ${relatedVideos.map(v => `
              <div class="tsu-stage-video-row">
                <div class="tsu-stage-video-info">
                  <div class="tsu-item-top" style="justify-content:flex-start">
                    <span class="tsu-badge tsu-badge-channel">${escape(v.channelName)}</span>
                    <span class="tsu-badge tsu-badge-time">▶ ${escape(v.timestampLabel || formatTimestamp(v.startSec))}</span>
                    ${(v.concepts || []).slice(0, 2).map(c => `<span class="tsu-badge tsu-badge-rank">${escape(c)}</span>`).join('')}
                  </div>
                  <div class="tsu-stage-video-title">${escape(v.topic)}</div>
                  <div class="tsu-item-meta">${escape(v.videoTitle)}</div>
                </div>
                <div class="tsu-stage-video-actions">
                  <button type="button" class="button outline" style="min-height:30px;padding:0 10px;font-size:11.5px" data-tsu-play-video="${escape(v.id)}">Watch</button>
                  <a class="tsu-ext-link" href="${escape(youtubeTimestampUrl(v.videoId, v.startSec))}" target="_blank" rel="noreferrer">↗</a>
                </div>
              </div>`).join('')}
          </div>
        </div>` : ''}
    `;

    renderSprintBar();

    const canvas = stageEl.querySelector('#tsu-canvas');
    if (state.board) state.board.destroy();
    state.board = new TsumegoBoard(canvas, (gx, gy) => {
      if (!state.session) return;
      if (state.session.playUserMove(gx, gy)) renderStage();
    });
    state.board.setState(state.session.toRenderState());
  }

  function renderVideos() {
    const el = mountEl.querySelector('#tsu-videos');
    if (!el) return;
    const q = state.vSearch.trim().toLowerCase();
    const matched = matchVideosForContext(state.videoLessons, {
      category: state.vCategory === 'all' ? null : state.vCategory,
      profile: state.profile,
      channelId: state.vChannel,
      limit: 200,
      maxPerVideo: 10,
    }).filter((v) => {
      if (!q) return true;
      return (
        (v.topic || '').toLowerCase().includes(q) ||
        (v.videoTitle || '').toLowerCase().includes(q) ||
        (v.channelName || '').toLowerCase().includes(q) ||
        (v.concepts || []).some((c) => c.toLowerCase().includes(q))
      );
    });

    const clip = state.activeVideoClip;
    const weakNote = state.profile?.topWeakCategories?.length
      ? `Prioritized for your weak categories: ${state.profile.topWeakCategories.map(c => `<strong>${escape(c.shortLabel)}</strong>`).join(' · ')}`
      : 'Timestamped tsumego & tactical chapters from Dwyrin, Telegraph Go, and Go Magic — mapped to all 8 tactical categories.';

    el.innerHTML = `
      <section class="card tsu-scanner">
        <div class="tsu-scanner-row">
          <div style="display:grid;gap:3px;flex:1;min-width:240px">
            <div style="font-size:14.5px;font-weight:750;color:var(--ink)">Timestamped Go YouTube Lessons (${matched.length} clips)</div>
            <div style="font-size:12px;color:var(--muted)">${weakNote}</div>
          </div>
          <div class="tsu-scan-meta" style="gap:6px">
            <select id="tsu-v-channel" class="tsu-select" aria-label="Filter by YouTube channel">
              <option value="all" ${state.vChannel === 'all' ? 'selected' : ''}>All 3 Channels</option>
              ${YOUTUBE_CHANNELS.map(ch => `<option value="${escape(ch.id)}" ${state.vChannel === ch.id ? 'selected' : ''}>${escape(ch.name)}</option>`).join('')}
            </select>
            <select id="tsu-v-category" class="tsu-select" aria-label="Filter by tactical category">
              <option value="all" ${state.vCategory === 'all' ? 'selected' : ''}>All 8 Categories</option>
              ${TSUMEGO_CATEGORIES.map(c => `<option value="${escape(c.id)}" ${state.vCategory === c.id ? 'selected' : ''}>${escape(c.label)}</option>`).join('')}
            </select>
            <input id="tsu-v-search" class="tsu-input" type="search" placeholder="Search topic, ko, squeeze…" value="${escape(state.vSearch)}" />
          </div>
        </div>
      </section>

      ${clip ? `
        <section class="card tsu-embed-card" style="margin-bottom:18px">
          <div class="tsu-embed-bar">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="tsu-badge tsu-badge-channel">${escape(clip.channelName)}</span>
              <span class="tsu-badge tsu-badge-time">▶ ${escape(clip.timestampLabel || formatTimestamp(clip.startSec))}</span>
              <span class="tsu-badge tsu-badge-cat">${escape(clip.categoryShort || clip.category)}</span>
              <strong>${escape(clip.topic)}</strong>
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              <a class="tsu-ext-link" href="${escape(youtubeTimestampUrl(clip.videoId, clip.startSec))}" target="_blank" rel="noreferrer">Open on YouTube ↗</a>
              <button type="button" class="button outline" style="min-height:28px;padding:0 10px;font-size:11.5px" data-tsu="close-video">Close player</button>
            </div>
          </div>
          <div class="tsu-embed-frame">
            <iframe src="${escape(youtubeEmbedUrl(clip.videoId, clip.startSec))}" title="${escape(clip.videoTitle)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>
          </div>
          <div class="tsu-embed-foot">
            <span>${escape(clip.videoTitle)}${clip.publishedAt ? ` · ${escape(clip.publishedAt)}` : ''}</span>
            <button type="button" class="button primary" style="min-height:30px;padding:0 11px;font-size:11.5px" data-tsu-cat-sprint="${escape(clip.category)}">Drill ${escape(clip.categoryShort || 'Category')} →</button>
          </div>
        </section>` : ''}

      ${matched.length ? `
        <div class="tsu-videos-grid">
          ${matched.map((v) => {
            const active = clip?.id === v.id ? ' active-video' : '';
            const ts = v.timestampLabel || formatTimestamp(v.startSec);
            return `<article class="card tsu-video-card${active}">
              <div class="tsu-item-top" style="justify-content:flex-start">
                <span class="tsu-badge tsu-badge-channel">${escape(v.channelName)}</span>
                <span class="tsu-badge tsu-badge-time">▶ ${escape(ts)}</span>
                <span class="tsu-badge tsu-badge-cat">${escape(v.categoryShort || v.category)}</span>
              </div>
              <h4 class="tsu-video-topic">${escape(v.topic)}</h4>
              <p class="tsu-video-title">${escape(v.videoTitle)}</p>
              ${(v.concepts?.length || v.matchReasons?.length) ? `
                <div class="tsu-item-meta">
                  ${(v.matchReasons || []).slice(0, 1).map(r => `<span class="tsu-badge tsu-badge-improving">${escape(r)}</span>`).join('')}
                  ${(v.concepts || []).slice(0, 3).map(c => `<span class="tsu-badge tsu-badge-rank">${escape(c)}</span>`).join('')}
                </div>` : ''}
              <div class="tsu-book-actions" style="margin-top:auto">
                <button type="button" class="button primary" data-tsu-play-video="${escape(v.id)}">Watch at ${escape(ts)}</button>
                <button type="button" class="button outline" data-tsu-cat-sprint="${escape(v.category)}">Drill</button>
                <a class="tsu-ext-link" href="${escape(youtubeTimestampUrl(v.videoId, v.startSec))}" target="_blank" rel="noreferrer">YouTube ↗</a>
              </div>
            </article>`;
          }).join('')}
        </div>` : `<div class="card tsu-empty">No indexed video lessons match your current filters.</div>`}
      <footer class="tsu-yt-attribution">
        <span>Video lessons link to and embed official YouTube channels: ${YOUTUBE_CHANNELS.map(ch => `<a href="${escape(ch.url)}" target="_blank" rel="noreferrer">${escape(ch.name)}</a>`).join(' · ')}.</span>
        <span>Powered by YouTube · <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">YouTube Terms of Service</a> · <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google Privacy Policy</a></span>
      </footer>
    `;
  }

  function renderInsights() {
    const el = mountEl.querySelector('#tsu-insights');
    if (!el) return;
    const r = state.scanResult;
    const matches = r?.matches || [];
    const gamesByPid = getMatchesByPid();
    const traps = matches.filter(m => m.outcome_tag === 'PLAYED_TEXTBOOK_TRAP').length;
    const missed = matches.filter(m => m.outcome_tag === 'MISSED_LOCAL' || m.outcome_tag === 'TENUKI_MISSED').length;
    const correct = matches.filter(m => m.outcome_tag === 'PLAYED_CORRECT').length;
    const mastery = summarizeMastery(state.progress);
    const categoryRows = computeCategorySummary(state.problems, state.categoryMap, state.progress, state.profile);

    const bookCounts = new Map();
    const bookMatched = new Map();
    const bookSolved = new Map();
    for (const p of state.problems) {
      bookCounts.set(p.book, (bookCounts.get(p.book) || 0) + 1);
      if (gamesByPid.has(p.id)) bookMatched.set(p.book, (bookMatched.get(p.book) || 0) + 1);
      if (state.progress[String(p.id)]?.solved > 0) bookSolved.set(p.book, (bookSolved.get(p.book) || 0) + 1);
    }

    const recurring = [...gamesByPid.entries()]
      .sort((a, b) => b[1].length - a[1].length || b[1][0].score - a[1][0].score)
      .slice(0, 15);

    el.innerHTML = `
      <div class="tsu-kpi-grid">
        <div class="card tsu-kpi"><small>Game-Proven ★</small><strong style="color:#1b6d4a">${mastery.gameProven}</strong><span>Played right in OGS after miss/drill</span></div>
        <div class="card tsu-kpi"><small>Mastered / Improving</small><strong style="color:var(--accent)">${mastery.mastered} / ${mastery.improving}</strong><span>${mastery.cleanRate}% clean solve rate</span></div>
        <div class="card tsu-kpi"><small>Due for SRS Review</small><strong style="color:#9c5b14">${mastery.dueNow}</strong><span>Spaced-repetition check-ins</span></div>
        <div class="card tsu-kpi"><small>Daily Streak</small><strong style="color:#254f4a">${state.dailyStreak}d</strong><span>${Object.keys(state.dailySet?.completed || {}).length}/${state.dailySet?.items?.length || 8} done today</span></div>
        <div class="card tsu-kpi"><small>OGS Game Moments</small><strong>${r ? `${matches.length}` : '—'}</strong><span>${r ? `${traps} traps · ${missed} missed · ${correct} OK` : 'Scan OGS games to personalize'}</span></div>
      </div>

      <h3 class="tsu-section-title">Quick Practice Sprints</h3>
      <div class="tsu-sprints">
        <button type="button" class="button primary" data-tsu-sprint="daily">Today's Weakness Set (${state.dailySet?.items?.length || 8})</button>
        <button type="button" class="button outline" data-tsu-sprint="srs_due" ${mastery.dueNow + mastery.needsWork ? '' : 'disabled'}>SRS Due Reviews (${mastery.dueNow + mastery.needsWork})</button>
        <button type="button" class="button outline" data-tsu-sprint="top_missed" ${missedLib.stats(state.progress).totalProblems ? '' : 'disabled'}>Work on Top ${missedLib.stats(state.progress).totalProblems || 100} Missed</button>
        <button type="button" class="button outline" data-tsu-sprint="traps" ${traps ? '' : 'disabled'}>Drill Textbook Traps (${Math.min(10, traps)})</button>
        <button type="button" class="button outline" data-tsu-sprint="sweet_spot">SDK Sweet Spot (12k–3k)</button>
      </div>

      <h3 class="tsu-section-title">Tactical Categories · Weaknesses &amp; Improvement</h3>
      <div class="tsu-books-grid">
        ${categoryRows.map((c) => {
          const masteredPct = c.practiced ? Math.round(((c.mastered + c.gameProven + c.improving) / c.practiced) * 100) : 0;
          const weakBadge = c.weaknessScore >= 65
            ? `<span class="tsu-badge tsu-badge-trap">Priority ${c.weaknessScore}</span>`
            : c.weaknessScore >= 35
              ? `<span class="tsu-badge tsu-badge-missed">Watch ${c.weaknessScore}</span>`
              : c.gameTotal > 0
                ? `<span class="tsu-badge tsu-badge-ok">Solid</span>`
                : `<span class="tsu-badge tsu-badge-rank">${c.totalProblems.toLocaleString()} probs</span>`;
          return `<div class="card tsu-book-card">
            <div class="tsu-book-head">
              <div>
                <h4>${escape(c.label)}</h4>
                <div class="tsu-book-cn">${escape(c.description)}</div>
              </div>
              ${weakBadge}
            </div>
            <div class="tsu-item-meta">
              <span><strong>${c.totalProblems.toLocaleString()}</strong> problems</span>
              <span>·</span>
              ${c.gameTotal > 0
                ? `<span>OGS: <strong>${c.gameMisses}</strong> missed / <strong>${c.gameCorrect}</strong> OK (${c.missRate}% miss)</span>`
                : `<span>No OGS misses yet</span>`}
            </div>
            <div class="tsu-item-meta">
              <span>Mastered: <strong>${c.mastered + c.gameProven}</strong></span>
              <span>·</span>
              <span>Improving: <strong>${c.improving}</strong></span>
              ${c.dueNow ? `<span>·</span><span style="color:#9c5b14"><strong>${c.dueNow}</strong> due</span>` : ''}
            </div>
            <div class="tsu-progress-bar"><div class="tsu-progress-fill" style="width:${masteredPct}%"></div></div>
            <div class="tsu-book-actions">
              <button type="button" class="button primary" data-tsu-cat-sprint="${escape(c.id)}">Drill Category</button>
              <button type="button" class="button outline" data-tsu-cat-browse="${escape(c.id)}">Browse</button>
              ${(() => {
                const vCount = state.videoLessons.filter(v => v.category === c.id || (v.secondaryCategories || []).includes(c.id)).length;
                return vCount ? `<button type="button" class="button outline" data-tsu-cat-videos="${escape(c.id)}">Videos (${vCount})</button>` : '';
              })()}
            </div>
          </div>`;
        }).join('')}
      </div>

      ${mastery.improvedList.length ? `
        <h3 class="tsu-section-title">Improved &amp; Game-Proven Blind Spots (${mastery.improvedList.length})</h3>
        <div class="card tsu-table-wrap">
          <table class="tsu-table">
            <thead><tr><th>Problem</th><th>Category</th><th>Status</th><th>Clean Streak</th><th>Game History</th><th></th></tr></thead>
            <tbody>
              ${mastery.improvedList.slice(0, 15).map((item) => {
                const p = state.probById.get(item.problem_id) || {};
                const meta = state.categoryMap.get(item.problem_id);
                return `<tr>
                  <td><strong>#${item.problem_id}</strong> (${escape(p.level || '')})</td>
                  <td>${escape(meta?.categoryShort || p.qtype || '')}</td>
                  <td>${masteryBadge(item)}</td>
                  <td>${item.streak}× (${item.solved} solved)</td>
                  <td>${item.gameProven ? `Played right${item.lastGameCorrectName ? ` in ${escape(item.lastGameCorrectName)}` : ''}` : item.gameMisses ? `Missed in ${item.gameMisses} game${item.gameMisses === 1 ? '' : 's'}` : 'Recovered from practice miss'}</td>
                  <td><button type="button" class="button outline" style="min-height:28px;padding:0 10px;font-size:11px" data-tsu-open-prob="${item.problem_id}">Practice</button></td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>` : ''}

      <h3 class="tsu-section-title">Telegraph Go's 7 Recommended 101weiqi Books</h3>
      <div class="tsu-books-grid">
        ${state.books.map((b) => {
          const total = bookCounts.get(b.slug) || 0;
          const matched = bookMatched.get(b.slug) || 0;
          const solved = bookSolved.get(b.slug) || 0;
          const pct = total ? Math.round((solved / total) * 100) : 0;
          return `<div class="card tsu-book-card">
            <div class="tsu-book-head">
              <div>
                <h4>${escape(b.title)}</h4>
                <div class="tsu-book-cn">${escape(b.chinese)} · ~${escape(b.avg_rank)}</div>
              </div>
              <span class="tsu-badge tsu-badge-rank">${escape(b.tier)}</span>
            </div>
            <div class="tsu-item-meta">
              <span><strong>${total.toLocaleString()}</strong> problems</span>
              <span>·</span>
              <span><strong>${matched}</strong> matched in games</span>
              <span>·</span>
              <span><strong>${solved}</strong> solved (${pct}%)</span>
            </div>
            <div class="tsu-progress-bar"><div class="tsu-progress-fill" style="width:${pct}%"></div></div>
            <div class="tsu-book-actions">
              <button type="button" class="button primary" data-tsu-book-sprint="${escape(b.slug)}">10-Problem Sprint</button>
              <button type="button" class="button outline" data-tsu-book-browse="${escape(b.slug)}">Browse</button>
              <a class="tsu-ext-link" href="${escape(b.url)}" target="_blank" rel="noreferrer">101weiqi ↗</a>
            </div>
          </div>`;
        }).join('')}
      </div>

      ${recurring.length ? `
        <h3 class="tsu-section-title">Most Recurring Tsumego Across Your OGS Games</h3>
        <div class="card tsu-table-wrap">
          <table class="tsu-table">
            <thead><tr><th>Problem</th><th>Category</th><th>Relevance</th><th>Games</th><th>Traps / Missed / OK</th><th>Mastery</th><th></th></tr></thead>
            <tbody>
              ${recurring.map(([pid, ms]) => {
                const p = state.probById.get(pid) || {};
                const meta = state.categoryMap.get(pid);
                const mInfo = getMasteryInfo(state.progress[String(pid)]);
                const rel = getMatchRelevance(ms[0]);
                const tCnt = ms.filter(x => x.outcome_tag === 'PLAYED_TEXTBOOK_TRAP').length;
                const mCnt = ms.filter(x => x.outcome_tag === 'MISSED_LOCAL' || x.outcome_tag === 'TENUKI_MISSED').length;
                const okCnt = ms.filter(x => x.outcome_tag === 'PLAYED_CORRECT').length;
                return `<tr>
                  <td><strong>#${pid}</strong> (${escape(p.level || '')})</td>
                  <td>${escape(meta?.categoryShort || p.qtype || '')}</td>
                  <td>${relevanceBadge(rel)}</td>
                  <td><strong>${ms.length}</strong></td>
                  <td>${tCnt} / ${mCnt} / ${okCnt}</td>
                  <td>${masteryBadge(mInfo) || '<span class="tsu-badge tsu-badge-rank">New</span>'}</td>
                  <td><button type="button" class="button outline" style="min-height:28px;padding:0 10px;font-size:11px" data-tsu-jump-match="${escape(ms[0].match_uid)}">Practice</button></td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>` : ''}
    `;
  }

  function renderAll() {
    if (!state.mounted) return;
    if (state.libLoading) {
      mountEl.innerHTML = '<div class="card tsu-empty">Loading 5,635 problems from the 101weiqi library…</div>';
      return;
    }
    if (state.libError) {
      mountEl.innerHTML = `<div class="card tsu-empty">${escape(state.libError)}</div>`;
      return;
    }

    const bookOptions = `<option value="all">All 7 Books</option>${state.books.map(b => `<option value="${escape(b.slug)}">${escape(b.title)}</option>`).join('')}`;
    const catOptions = `<option value="all">All 8 Categories</option>${TSUMEGO_CATEGORIES.map(c => `<option value="${escape(c.id)}">${escape(c.label)}</option>`).join('')}`;
    const qtypes = [...new Set(state.problems.map(p => p.qtype).filter(Boolean))].sort();

    mountEl.innerHTML = `
      <div class="tsu-header">
        <div>
          <div class="eyebrow"><span></span> TSUMEGO STUDIO · PERSONALIZED MASTERY</div>
          <h1 style="font-family:'Space Grotesk Variable',sans-serif;line-height:1;font-size:clamp(38px,5vw,60px);letter-spacing:-.075em;margin:10px 0 8px">Study Tsumego<span style="color:#5e8d79">.</span></h1>
          <p style="font-size:14px;color:var(--muted);margin:0">5,635 categorized problems ranked by relevance to your games, with daily weakness sets and spaced mastery.</p>
        </div>
        <div class="tsu-header-right">
          <div class="tsu-subnav" role="tablist">
            <button type="button" class="${state.subtab === 'daily' ? 'active' : ''}" data-tsu-tab="daily">Daily <span class="tsu-pill" id="tsu-daily-pill">0/8</span></button>
            <button type="button" class="${state.subtab === 'missed' ? 'active' : ''}" data-tsu-tab="missed">Top 100 Missed <span class="tsu-pill" id="tsu-missed-pill">0</span></button>
            <button type="button" class="${state.subtab === 'games' ? 'active' : ''}" data-tsu-tab="games">From OGS Games <span class="tsu-pill" id="tsu-games-pill">0</span></button>
            <button type="button" class="${state.subtab === 'library' ? 'active' : ''}" data-tsu-tab="library">Library <span class="tsu-pill" id="tsu-lib-pill">5,635</span></button>
            <button type="button" class="${state.subtab === 'videos' ? 'active' : ''}" data-tsu-tab="videos">Video Lessons <span class="tsu-pill" id="tsu-videos-pill">0</span></button>
            <button type="button" class="${state.subtab === 'insights' ? 'active' : ''}" data-tsu-tab="insights">Categories &amp; Mastery</button>
          </div>
          <div class="tsu-stats-strip">
            <span class="tsu-stat-chip">Mastered <b id="tsu-mastered-count">0</b></span>
            <span class="tsu-stat-chip">Solved <b id="tsu-solved-count">0</b></span>
            <span class="tsu-stat-chip">SRS Due <b id="tsu-review-count">0</b></span>
            <button type="button" class="tsu-sound-btn" data-tsu="sound">${state.soundEnabled ? 'Sound on' : 'Muted'}</button>
          </div>
        </div>
      </div>

      ${state.subtab === 'daily' ? `
        <section id="tsu-daily-banner" class="card tsu-scanner"></section>
        <div class="tsu-split">
          <section class="card tsu-list-card">
            <div class="tsu-list-head">
              <div class="tsu-list-title"><h3>Daily Weakness Queue</h3><span id="tsu-daily-list-count">0/8 completed</span></div>
            </div>
            <div id="tsu-daily-list" class="tsu-list-scroll"></div>
          </section>
          <section id="tsu-stage" class="tsu-stage"></section>
        </div>
      ` : state.subtab === 'missed' ? `
        <section id="tsu-missed-banner" class="card tsu-scanner"></section>
        <div class="tsu-split">
          <section class="card tsu-list-card">
            <div class="tsu-list-head">
              <div class="tsu-list-title"><h3>Most Missed Across Games</h3><span id="tsu-missed-list-count">0 of 100</span></div>
              <div class="tsu-filters">
                <select id="tsu-m-category" class="tsu-select">${catOptions}</select>
                <select id="tsu-m-status" class="tsu-select">
                  <option value="all" ${state.mStatus === 'all' ? 'selected' : ''}>All Status</option>
                  <option value="unsolved" ${state.mStatus === 'unsolved' ? 'selected' : ''}>Unsolved</option>
                  <option value="review" ${state.mStatus === 'review' ? 'selected' : ''}>Needs Work / Due</option>
                  <option value="improved" ${state.mStatus === 'improved' ? 'selected' : ''}>Improved ★</option>
                  <option value="solved" ${state.mStatus === 'solved' ? 'selected' : ''}>Solved</option>
                </select>
                <select id="tsu-m-book" class="tsu-select">${bookOptions}</select>
                <select id="tsu-m-sort" class="tsu-select">
                  <option value="relevance" ${state.mSort === 'relevance' ? 'selected' : ''}>Most Relevant</option>
                  <option value="most_missed" ${state.mSort === 'most_missed' ? 'selected' : ''}>Most Missed</option>
                  <option value="most_traps" ${state.mSort === 'most_traps' ? 'selected' : ''}>Most Traps</option>
                  <option value="unsolved" ${state.mSort === 'unsolved' ? 'selected' : ''}>Unsolved First</option>
                  <option value="recent" ${state.mSort === 'recent' ? 'selected' : ''}>Most Recent</option>
                  <option value="hardest" ${state.mSort === 'hardest' ? 'selected' : ''}>Hardest First</option>
                </select>
              </div>
            </div>
            <div id="tsu-missed-list" class="tsu-list-scroll"></div>
          </section>
          <section id="tsu-stage" class="tsu-stage"></section>
        </div>
      ` : state.subtab === 'games' ? `
        <section id="tsu-scanner" class="card tsu-scanner"></section>
        <div class="tsu-split">
          <section class="card tsu-list-card">
            <div class="tsu-list-head">
              <div class="tsu-list-title"><h3>Matched Game Moments</h3><span id="tsu-games-list-count">0 moments</span></div>
              <div class="tsu-filters">
                <select id="tsu-g-outcome" class="tsu-select">
                  <option value="missed_all" ${state.gOutcome === 'missed_all' ? 'selected' : ''}>Missed & Traps</option>
                  <option value="PLAYED_TEXTBOOK_TRAP" ${state.gOutcome === 'PLAYED_TEXTBOOK_TRAP' ? 'selected' : ''}>Textbook Traps Only</option>
                  <option value="MISSED_LOCAL" ${state.gOutcome === 'MISSED_LOCAL' ? 'selected' : ''}>Missed Local</option>
                  <option value="TENUKI_MISSED" ${state.gOutcome === 'TENUKI_MISSED' ? 'selected' : ''}>Tenuki Missed</option>
                  <option value="PLAYED_CORRECT" ${state.gOutcome === 'PLAYED_CORRECT' ? 'selected' : ''}>Played Correct</option>
                  <option value="all" ${state.gOutcome === 'all' ? 'selected' : ''}>All Outcomes</option>
                </select>
                <select id="tsu-g-category" class="tsu-select">${catOptions}</select>
                <select id="tsu-g-book" class="tsu-select">${bookOptions}</select>
                <select id="tsu-g-sort" class="tsu-select">
                  <option value="relevance" ${state.gSort === 'relevance' ? 'selected' : ''}>Most Relevant</option>
                  <option value="score" ${state.gSort === 'score' ? 'selected' : ''}>Best Shape Match</option>
                  <option value="recent" ${state.gSort === 'recent' ? 'selected' : ''}>Most Recent</option>
                  <option value="hardest" ${state.gSort === 'hardest' ? 'selected' : ''}>Hardest First</option>
                </select>
                <label class="tsu-check" style="grid-column:1/-1"><input id="tsu-g-dedup" type="checkbox" ${state.gDedup ? 'checked' : ''} /> Unique shapes</label>
              </div>
            </div>
            <div id="tsu-games-list" class="tsu-list-scroll"></div>
          </section>
          <section id="tsu-stage" class="tsu-stage"></section>
        </div>
      ` : state.subtab === 'library' ? `
        <div class="tsu-split">
          <section class="card tsu-list-card">
            <div class="tsu-list-head">
              <div class="tsu-list-title"><h3>101weiqi Library</h3><span id="tsu-lib-list-count">0 problems</span></div>
              <div class="tsu-filters">
                <select id="tsu-l-category" class="tsu-select">${catOptions}</select>
                <select id="tsu-l-sort" class="tsu-select">
                  <option value="relevance" ${state.lSort === 'relevance' ? 'selected' : ''}>Most Relevant to Me</option>
                  <option value="default" ${state.lSort === 'default' ? 'selected' : ''}>Book Order</option>
                  <option value="easiest" ${state.lSort === 'easiest' ? 'selected' : ''}>Easiest First</option>
                  <option value="hardest" ${state.lSort === 'hardest' ? 'selected' : ''}>Hardest First</option>
                </select>
                <select id="tsu-l-book" class="tsu-select">${bookOptions}</select>
                <select id="tsu-l-rank" class="tsu-select">
                  <option value="sweet_spot" ${state.lRank === 'sweet_spot' ? 'selected' : ''}>8k Sweet Spot (12k–3k)</option>
                  <option value="all" ${state.lRank === 'all' ? 'selected' : ''}>All Ranks</option>
                  <option value="beginner" ${state.lRank === 'beginner' ? 'selected' : ''}>Beginner (≤13k)</option>
                  <option value="ddk" ${state.lRank === 'ddk' ? 'selected' : ''}>DDK (12k–10k)</option>
                  <option value="sdk" ${state.lRank === 'sdk' ? 'selected' : ''}>SDK (9k–1k)</option>
                  <option value="dan" ${state.lRank === 'dan' ? 'selected' : ''}>Dan (1d+)</option>
                </select>
                <select id="tsu-l-type" class="tsu-select">
                  <option value="all">All 101weiqi Types</option>
                  ${qtypes.map(t => `<option value="${escape(t)}" ${state.lType === t ? 'selected' : ''}>${escape(t)}</option>`).join('')}
                </select>
                <select id="tsu-l-status" class="tsu-select">
                  <option value="all" ${state.lStatus === 'all' ? 'selected' : ''}>All Mastery</option>
                  <option value="unsolved" ${state.lStatus === 'unsolved' ? 'selected' : ''}>Unsolved</option>
                  <option value="review" ${state.lStatus === 'review' ? 'selected' : ''}>Needs Work / SRS Due</option>
                  <option value="improved" ${state.lStatus === 'improved' ? 'selected' : ''}>Improved ★</option>
                  <option value="mastered" ${state.lStatus === 'mastered' ? 'selected' : ''}>Mastered / Proven</option>
                  <option value="in_games" ${state.lStatus === 'in_games' ? 'selected' : ''}>In My OGS Games</option>
                </select>
                <input id="tsu-l-search" class="tsu-input" style="grid-column:1/-1" type="search" placeholder="Search problem #ID (e.g. 27425)" value="${escape(state.lSearch)}" />
              </div>
            </div>
            <div id="tsu-lib-list" class="tsu-list-scroll"></div>
            <div id="tsu-lib-pager" class="tsu-pager"></div>
          </section>
          <section id="tsu-stage" class="tsu-stage"></section>
        </div>
      ` : state.subtab === 'videos' ? `
        <section id="tsu-videos"></section>
      ` : `
        <section id="tsu-insights"></section>
      `}
    `;

    // Sync dropdown values
    const mc = mountEl.querySelector('#tsu-m-category');
    if (mc) mc.value = state.mCategory;
    const gcSel = mountEl.querySelector('#tsu-g-category');
    if (gcSel) gcSel.value = state.gCategory;
    const lc = mountEl.querySelector('#tsu-l-category');
    if (lc) lc.value = state.lCategory;
    const mb = mountEl.querySelector('#tsu-m-book');
    if (mb) mb.value = state.mBook;
    const gb = mountEl.querySelector('#tsu-g-book');
    if (gb) gb.value = state.gBook;
    const lb = mountEl.querySelector('#tsu-l-book');
    if (lb) lb.value = state.lBook;

    renderTopStats();
    if (state.subtab === 'daily') {
      renderDailyBanner();
      renderDailyList();
      renderStage();
    } else if (state.subtab === 'missed') {
      renderMissedSummary();
      renderMissedList();
      renderStage();
    } else if (state.subtab === 'games') {
      renderScanner();
      renderGamesList();
      renderStage();
    } else if (state.subtab === 'library') {
      renderLibraryList();
      renderStage();
    } else if (state.subtab === 'videos') {
      renderVideos();
    } else {
      renderInsights();
    }
  }

  // ---------------- EVENTS ----------------

  mountEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;

    if (btn.dataset.tsuTab) {
      state.subtab = btn.dataset.tsuTab;
      state.sprint = null;
      if (state.subtab === 'daily') rebuildProfileAndDaily();
      if (state.subtab === 'missed') { syncHistoryMisses(); applyMissedFilter(); }
      renderAll();
      if (state.subtab === 'daily' && state.dailySet?.items?.length) {
        const pid = state.dailySet.items.some(it => it.problemId === state.selectedDailyPid)
          ? state.selectedDailyPid
          : (state.dailySet.items.find(it => !state.dailySet.completed?.[String(it.problemId)])?.problemId || state.dailySet.items[0].problemId);
        await selectDailyProblem(pid);
      } else if (state.subtab === 'missed' && state.filteredMissed.length) {
        const pid = state.filteredMissed.some(e => e.problem_id === state.selectedMissedPid)
          ? state.selectedMissedPid
          : state.filteredMissed[0].problem_id;
        await selectMissedProblem(pid);
      } else if (state.subtab === 'games' && state.filteredMatches.length) {
        const uid = state.filteredMatches.some(m => m.match_uid === state.selectedMatchUid)
          ? state.selectedMatchUid
          : state.filteredMatches[0].match_uid;
        await selectMatch(uid);
      } else if (state.subtab === 'library' && state.filteredProblems.length) {
        const pid = state.filteredProblems.some(p => p.id === state.selectedProblemId)
          ? state.selectedProblemId
          : state.filteredProblems[0].id;
        await selectLibraryProblem(pid);
      }
      return;
    }

    if (btn.dataset.tsuDaily) {
      state.sprint = null;
      await selectDailyProblem(Number(btn.dataset.tsuDaily));
      return;
    }
    if (btn.dataset.tsuCatSprint) {
      await startSprint('category', btn.dataset.tsuCatSprint);
      return;
    }
    if (btn.dataset.tsuCatBrowse) {
      state.subtab = 'library';
      state.lCategory = btn.dataset.tsuCatBrowse;
      state.lBook = 'all';
      state.lRank = 'all';
      state.lType = 'all';
      state.lStatus = 'all';
      state.lSort = 'relevance';
      state.lSearch = '';
      state.lPage = 1;
      applyLibraryFilter();
      renderAll();
      if (state.filteredProblems.length) await selectLibraryProblem(state.filteredProblems[0].id);
      return;
    }
    if (btn.dataset.tsuCatVideos) {
      state.subtab = 'videos';
      state.vCategory = btn.dataset.tsuCatVideos;
      state.vChannel = 'all';
      state.vSearch = '';
      renderAll();
      return;
    }
    if (btn.dataset.tsuPlayVideo) {
      const clip = state.videoLessons.find((v) => v.id === btn.dataset.tsuPlayVideo) || null;
      state.activeVideoClip = clip;
      if (state.subtab === 'videos') renderVideos();
      else renderStage();
      return;
    }
    if (btn.dataset.tsuOpenProb) {
      state.sprint = null;
      state.subtab = 'library';
      state.lCategory = 'all';
      state.lBook = 'all';
      state.lRank = 'all';
      state.lType = 'all';
      state.lStatus = 'all';
      state.lSearch = '';
      applyLibraryFilter();
      renderAll();
      await selectLibraryProblem(Number(btn.dataset.tsuOpenProb));
      return;
    }

    if (btn.dataset.tsuMissed) {
      state.sprint = null;
      await selectMissedProblem(Number(btn.dataset.tsuMissed));
      return;
    }
    if (btn.dataset.tsuMatch) {
      state.sprint = null;
      await selectMatch(btn.dataset.tsuMatch);
      return;
    }
    if (btn.dataset.tsuJumpMatch) {
      state.sprint = null;
      state.subtab = 'games';
      state.gOutcome = 'all';
      state.gBook = 'all';
      state.gDedup = false;
      applyGamesFilter();
      renderAll();
      await selectMatch(btn.dataset.tsuJumpMatch);
      return;
    }
    if (btn.dataset.tsuProb) {
      state.sprint = null;
      await selectLibraryProblem(Number(btn.dataset.tsuProb));
      return;
    }
    if (btn.dataset.tsuSprint) {
      await startSprint(btn.dataset.tsuSprint);
      return;
    }
    if (btn.dataset.tsuBookSprint) {
      await startSprint('book', btn.dataset.tsuBookSprint);
      return;
    }
    if (btn.dataset.tsuBookBrowse) {
      state.subtab = 'library';
      state.lBook = btn.dataset.tsuBookBrowse;
      state.lRank = 'all';
      state.lType = 'all';
      state.lStatus = 'all';
      state.lSearch = '';
      state.lPage = 1;
      applyLibraryFilter();
      renderAll();
      if (state.filteredProblems.length) await selectLibraryProblem(state.filteredProblems[0].id);
      return;
    }

    switch (btn.dataset.tsu) {
      case 'close-video':
        state.activeVideoClip = null;
        if (state.subtab === 'videos') renderVideos();
        else renderStage();
        break;
      case 'regen-daily':
        rebuildProfileAndDaily({ forceDaily: true });
        state.selectedDailyPid = null;
        renderAll();
        if (state.dailySet?.items?.length) await selectDailyProblem(state.dailySet.items[0].problemId);
        break;
      case 'start-scan': startOgsScan(); break;
      case 'cancel-scan': cancelOgsScan(); break;
      case 'clear-missed':
        if (confirm('Clear your saved Top 100 Most Missed library?')) {
          missedLib.clear();
          state.selectedMissedPid = null;
          state.sprint = null;
          state.session = null;
          applyMissedFilter();
          renderAll();
        }
        break;
      case 'sound':
        state.soundEnabled = setSoundEnabled(!state.soundEnabled);
        if (state.session) state.session.soundEnabled = state.soundEnabled;
        btn.textContent = state.soundEnabled ? 'Sound on' : 'Muted';
        break;
      case 'retry':
        if (state.session) { state.session.reset(); renderStage(); }
        break;
      case 'hint':
        if (state.session) { state.session.triggerHint(); renderStage(); }
        break;
      case 'solution':
        if (state.session) { state.session.showSolution(); renderStage(); }
        break;
      case 'toggle-game':
        if (state.session) {
          state.showGameContext = !state.showGameContext;
          state.session.showGameContext = state.showGameContext;
          state.session.reset();
          renderStage();
        }
        break;
      case 'toggle-actual':
        if (state.session) {
          state.showActualMove = !state.showActualMove;
          state.session.showActualMove = state.showActualMove;
          renderStage();
        }
        break;
      case 'randomize':
        if (state.session && state.selectedProblemId) {
          state.lRandomized = true;
          state.lSym = Math.floor(Math.random() * 8);
          state.lSwap = Math.random() < 0.5;
          await selectLibraryProblem(state.selectedProblemId, true);
        }
        break;
      case 'toggle-full':
        if (state.session) {
          state.lFullBoard = !state.lFullBoard;
          state.session.fullBoard = state.lFullBoard;
          renderStage();
        }
        break;
      case 'prev-item': await stepList(-1); break;
      case 'next-item': await stepList(1); break;
      case 'exit-sprint':
        state.sprint = null;
        renderSprintBar();
        break;
      case 'return-to-game': {
        const back = state.onReturnToGame;
        state.liveMatch = null;
        state.onReturnToGame = null;
        if (back) back();
        break;
      }
      case 'lib-prev':
        if (state.lPage > 1) { state.lPage--; renderLibraryList(); }
        break;
      case 'lib-next':
        state.lPage++; renderLibraryList();
        break;
    }
  });

  mountEl.addEventListener('change', async (e) => {
    const id = e.target.id;
    if (id === 'tsu-m-category') { state.mCategory = e.target.value; applyMissedFilter(); renderMissedList(); }
    else if (id === 'tsu-m-status') { state.mStatus = e.target.value; applyMissedFilter(); renderMissedList(); }
    else if (id === 'tsu-m-book') { state.mBook = e.target.value; applyMissedFilter(); renderMissedList(); }
    else if (id === 'tsu-m-sort') { state.mSort = e.target.value; applyMissedFilter(); renderMissedList(); }
    else if (id === 'tsu-g-outcome') { state.gOutcome = e.target.value; applyGamesFilter(); renderGamesList(); }
    else if (id === 'tsu-g-category') { state.gCategory = e.target.value; applyGamesFilter(); renderGamesList(); }
    else if (id === 'tsu-g-book') { state.gBook = e.target.value; applyGamesFilter(); renderGamesList(); }
    else if (id === 'tsu-g-sort') { state.gSort = e.target.value; applyGamesFilter(); renderGamesList(); }
    else if (id === 'tsu-g-dedup') { state.gDedup = e.target.checked; applyGamesFilter(); renderGamesList(); }
    else if (id === 'tsu-l-category') { state.lCategory = e.target.value; state.lPage = 1; applyLibraryFilter(); renderLibraryList(); }
    else if (id === 'tsu-l-sort') { state.lSort = e.target.value; state.lPage = 1; applyLibraryFilter(); renderLibraryList(); }
    else if (id === 'tsu-l-book') { state.lBook = e.target.value; state.lPage = 1; applyLibraryFilter(); renderLibraryList(); }
    else if (id === 'tsu-l-rank') { state.lRank = e.target.value; state.lPage = 1; applyLibraryFilter(); renderLibraryList(); }
    else if (id === 'tsu-l-type') { state.lType = e.target.value; state.lPage = 1; applyLibraryFilter(); renderLibraryList(); }
    else if (id === 'tsu-l-status') { state.lStatus = e.target.value; state.lPage = 1; applyLibraryFilter(); renderLibraryList(); }
    else if (id === 'tsu-v-channel') { state.vChannel = e.target.value; renderVideos(); }
    else if (id === 'tsu-v-category') { state.vCategory = e.target.value; renderVideos(); }
    else if (id === 'tsu-scan-limit') { state.scanLimit = Number(e.target.value) || 50; }
  });

  mountEl.addEventListener('input', (e) => {
    if (e.target.id === 'tsu-l-search') {
      state.lSearch = e.target.value;
      state.lPage = 1;
      applyLibraryFilter();
      renderLibraryList();
    } else if (e.target.id === 'tsu-v-search') {
      state.vSearch = e.target.value;
      renderVideos();
    } else if (e.target.id === 'tsu-scan-user') {
      state.scanUsername = e.target.value;
    }
  });

  mountEl.addEventListener('keydown', (e) => {
    if (e.target.id === 'tsu-scan-user' && e.key === 'Enter') {
      e.preventDefault();
      startOgsScan();
    }
  });

  document.addEventListener('keydown', async (e) => {
    if (!state.active || !state.session) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target?.tagName)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'r') { state.session.reset(); renderStage(); }
    else if (k === 'h') { state.session.triggerHint(); renderStage(); }
    else if (k === 's') { state.session.showSolution(); renderStage(); }
    else if (k === 'g' && state.session.gameContext) {
      state.showGameContext = !state.showGameContext;
      state.session.showGameContext = state.showGameContext;
      state.session.reset();
      renderStage();
    } else if (k === 'm' && state.session.gameContext && state.session.gameContext.outcome_tag !== 'LIVE_POSITION') {
      state.showActualMove = !state.showActualMove;
      state.session.showActualMove = state.showActualMove;
      renderStage();
    } else if (k === 'f' && state.subtab === 'library' && state.selectedProblemId && !state.liveMatch) {
      state.lRandomized = true;
      state.lSym = Math.floor(Math.random() * 8);
      state.lSwap = Math.random() < 0.5;
      await selectLibraryProblem(state.selectedProblemId, true);
    } else if (e.key === 'ArrowLeft') { e.preventDefault(); await stepList(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); await stepList(1); }
  });

  return {
    async activate() {
      state.mounted = true;
      state.active = true;
      state.soundEnabled = isSoundEnabled();
      if (state.session) state.session.soundEnabled = state.soundEnabled;
      mountEl.classList.remove('tsu-hidden');
      await ensureLibraryLoaded();
      const soundBtn = mountEl.querySelector('[data-tsu="sound"]');
      if (soundBtn) soundBtn.textContent = state.soundEnabled ? 'Sound on' : 'Muted';
      if (state.board) setTimeout(() => state.board.draw(), 20);
    },
    deactivate() {
      state.active = false;
      mountEl.classList.add('tsu-hidden');
    },
    async openLiveMatch(match, { onReturnToGame, returnLabel } = {}) {
      if (!match) return;
      state.mounted = true;
      state.active = true;
      state.soundEnabled = isSoundEnabled();
      state.subtab = 'library';
      state.sprint = null;
      mountEl.classList.remove('tsu-hidden');
      await ensureLibraryLoaded();
      const prob = state.probById.get(match.problem_id);
      if (!prob) return;
      state.liveMatch = match;
      state.onReturnToGame = onReturnToGame || null;
      state.returnLabel = returnLabel || '← Back to game';
      state.selectedProblemId = prob.id;
      state.showGameContext = false;
      state.showActualMove = false;
      const andata = await loadAndata(prob.book, prob.id);
      if (state.liveMatch !== match) return;
      state.session = new TsumegoSession(prob, {
        andata,
        sym: match.sym,
        dx: match.dx,
        dy: match.dy,
        colorSwapped: match.color_swapped,
        gameContext: match,
        showGameContext: false,
        showActualMove: false,
        soundEnabled: state.soundEnabled,
        onFinish: recordResult,
      });
      renderAll();
      if (state.board) setTimeout(() => state.board.draw(), 20);
    },
    recordHistoryMatches(matches) {
      if (!Array.isArray(matches) || !matches.length) return;
      missedLib.recordMatches(matches);
      const syncRes = syncGameOutcomesToProgress(state.progress, matches);
      if (syncRes.updated > 0) saveProgress(state.progress);
      if (state.problems.length) rebuildProfileAndDaily();
      if (state.mounted) {
        applyMissedFilter();
        renderTopStats();
        if (state.subtab === 'daily') {
          renderDailyBanner();
          renderDailyList();
        } else if (state.subtab === 'missed') {
          renderMissedSummary();
          renderMissedList();
        }
      }
    },
    getDailySummary() {
      return dailyStore.getSummary();
    },
    async openDaily() {
      state.subtab = 'daily';
      state.sprint = null;
      await this.activate();
      rebuildProfileAndDaily();
      renderAll();
      if (state.dailySet?.items?.length) {
        const firstOpen = state.dailySet.items.find(it => !state.dailySet.completed?.[String(it.problemId)]) || state.dailySet.items[0];
        await selectDailyProblem(firstOpen.problemId);
      }
    },
    getMissedStats() {
      return missedLib.stats(state.progress);
    },
    async openTopMissed() {
      state.subtab = 'missed';
      state.sprint = null;
      await this.activate();
      syncHistoryMisses();
      applyMissedFilter();
      renderAll();
      if (state.filteredMissed.length) await selectMissedProblem(state.filteredMissed[0].problem_id);
    },
    getProgress() {
      return state.progress;
    },
    async openOgsScanner() {
      state.subtab = 'games';
      state.sprint = null;
      await this.activate();
      renderAll();
    },
    syncSessionUser(username) {
      if (username && !state.scanUsername) {
        state.scanUsername = username;
        if (state.active && state.subtab === 'games') renderScanner();
      }
    },
  };
}
