// GoTogether Tsumego Studio controller — OGS Game Matches, 5,635-problem 101weiqi Library, and Insights & Books
import { TsumegoSession } from './tsumego-engine.js';
import { TsumegoBoard } from './tsumego-board.js';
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

export function createTsumegoController({ mountEl, getSession }) {
  const state = {
    mounted: false,
    active: false,
    subtab: 'games', // 'games' | 'library' | 'insights'
    libLoading: false,
    libError: '',
    books: [],
    bookBySlug: {},
    problems: [],
    probById: new Map(),
    andataCache: new Map(),
    progress: loadProgress(),
    soundEnabled: isSoundEnabled(),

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
    gBook: 'all',
    gSort: 'score',
    gDedup: true,
    filteredMatches: [],
    selectedMatchUid: null,
    showGameContext: false,
    showActualMove: false,

    // Filters: Library view
    lBook: 'all',
    lRank: 'sweet_spot',
    lType: 'all',
    lStatus: 'all',
    lSearch: '',
    lPage: 1,
    filteredProblems: [],
    selectedProblemId: null,
    lFullBoard: false,
    lRandomized: false,
    lSym: 0,
    lSwap: false,

    // Sprint queue
    sprint: null, // { title, items: [{ problemId, matchUid? }], idx, ok, fail }

    // Live mid-game match opened from Play or History view
    liveMatch: null,
    onReturnToGame: null,
    returnLabel: '← Back to game',

    // Active interactive session + board
    session: null,
    board: null,
  };

  function getMatchesByPid() {
    const map = new Map();
    for (const m of state.scanResult?.matches || []) {
      let arr = map.get(m.problem_id);
      if (!arr) { arr = []; map.set(m.problem_id, arr); }
      arr.push(m);
    }
    return map;
  }

  function recordResult(problemId, result) {
    const key = String(problemId);
    const cur = state.progress[key] || { solved: 0, failed: 0, last_result: '' };
    if (result === 'ok') cur.solved = (cur.solved || 0) + 1;
    else cur.failed = (cur.failed || 0) + 1;
    cur.last_result = result;
    cur.updated_at = Date.now();
    state.progress[key] = cur;
    saveProgress(state.progress);

    if (state.sprint) {
      if (result === 'ok') state.sprint.ok++;
      else state.sprint.fail++;
    }
    renderTopStats();
    if (state.subtab === 'games') renderGamesList();
    if (state.subtab === 'library') renderLibraryList();
    renderSprintBar();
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
      if (cached?.matches) state.scanResult = cached;
    }

    applyGamesFilter();
    applyLibraryFilter();
    renderAll();

    if (state.subtab === 'games' && state.filteredMatches.length && !state.selectedMatchUid) {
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
      return true;
    });

    if (state.gSort === 'recent') {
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
      if (state.lType !== 'all' && p.qtype !== state.lType) return false;
      const rn = p.rank_num ?? -10;
      if (state.lRank === 'sweet_spot' && !(rn >= -12 && rn <= -3)) return false;
      if (state.lRank === 'beginner' && !(rn <= -13)) return false;
      if (state.lRank === 'ddk' && !(rn >= -12 && rn <= -10)) return false;
      if (state.lRank === 'sdk' && !(rn >= -9 && rn <= -1)) return false;
      if (state.lRank === 'dan' && !(rn >= 1)) return false;

      const st = state.progress[String(p.id)];
      if (state.lStatus === 'unsolved' && st?.solved > 0) return false;
      if (state.lStatus === 'review' && st?.last_result !== 'fail') return false;
      if (state.lStatus === 'solved' && !(st?.solved > 0)) return false;
      if (state.lStatus === 'in_games' && !gamesByPid.has(p.id)) return false;

      if (q && !String(p.id).includes(q)) return false;
      return true;
    });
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
        applyGamesFilter();
        applyLibraryFilter();
        renderAll();
        if (state.subtab === 'games' && state.filteredMatches.length) {
          await selectMatch(state.filteredMatches[0].match_uid);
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

    if (mode === 'traps') {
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
    if (first.matchUid) {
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
    if (item.matchUid && state.subtab === 'games') await selectMatch(item.matchUid);
    else await selectLibraryProblem(item.problemId);
  }

  async function stepList(delta) {
    if (state.sprint) return advanceSprint(delta);
    if (state.subtab === 'games') {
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
    const reviewEl = mountEl.querySelector('#tsu-review-count');
    const gamesBadge = mountEl.querySelector('#tsu-games-pill');
    const libBadge = mountEl.querySelector('#tsu-lib-pill');
    const entries = Object.values(state.progress);
    const solved = entries.filter(v => v.solved > 0).length;
    const review = entries.filter(v => v.last_result === 'fail').length;
    if (solvedEl) solvedEl.textContent = String(solved);
    if (reviewEl) reviewEl.textContent = String(review);
    if (gamesBadge) gamesBadge.textContent = String(state.scanResult?.matches?.length || 0);
    if (libBadge) libBadge.textContent = state.problems.length ? state.problems.length.toLocaleString() : '5,635';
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
      const st = state.progress[String(m.problem_id)];
      const mark = st?.solved > 0 ? ' ✓' : st?.last_result === 'fail' ? ' ✗' : '';
      return `<button type="button" class="tsu-item${sel}" data-tsu-match="${escape(m.match_uid)}">
        <div class="tsu-item-top">
          ${outcomeBadge(m.outcome_tag)}
          <span class="tsu-badge tsu-badge-rank">${escape(m.level)} · ${escape(m.qtype)}</span>
          ${m.recurring_games > 1 ? `<span class="tsu-badge tsu-badge-recur">×${m.recurring_games} games</span>` : ''}
        </div>
        <div class="tsu-item-title">${escape(m.game_name)} · Move ${m.move_num}${mark}</div>
        <div class="tsu-item-meta">
          <span>${escape(m.book_title)}</span>
          <span>·</span>
          <span>Played ${escape(m.actual_move)} / Key ${escape(m.sol0_human)}</span>
          <span>·</span>
          <span>${escape(m.game_date)}</span>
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
        const st = state.progress[String(p.id)];
        const mark = st?.solved > 0 ? ' ✓' : st?.last_result === 'fail' ? ' ✗' : '';
        const inGames = gamesByPid.get(p.id)?.length || 0;
        return `<button type="button" class="tsu-item${sel}" data-tsu-prob="${p.id}">
          <div class="tsu-item-top">
            <span class="tsu-badge tsu-badge-rank">#${p.id} · ${escape(p.level)}</span>
            <span class="tsu-badge tsu-badge-rank">${escape(p.qtype)}</span>
            ${inGames ? `<span class="tsu-badge tsu-badge-recur">In ${inGames} game${inGames > 1 ? 's' : ''}</span>` : ''}
          </div>
          <div class="tsu-item-title">${escape(book.title || p.book)}${mark}</div>
          <div class="tsu-item-meta">
            <span>${p.blackfirst ? 'Black to play' : 'White to play'}</span>
            <span>·</span>
            <span>${p.B.length + p.W.length} stones</span>
            <span>·</span>
            <span>${p.best_line.length} move line</span>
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
      stageEl.innerHTML = `<div class="card tsu-empty">${state.subtab === 'games'
        ? 'Select a matched game moment on the left—or scan your OGS games above—to start solving.'
        : 'Select a problem from the 101weiqi library on the left to start solving.'}</div>`;
      return;
    }

    const s = state.session;
    const p = s.problem;
    const book = state.bookBySlug[p.book] || {};
    const gc = s.gameContext;
    const isLive = gc?.outcome_tag === 'LIVE_POSITION';
    const statusClass = s.status === 'ok' ? 'ok' : s.status === 'fail' ? 'fail' : s.status === 'variation' ? 'variation' : s.status === 'showing_solution' ? 'solution' : '';
    const turnColor = s.firstColor === 1 ? 'Black' : 'White';
    const gamesByPid = getMatchesByPid();
    const sameShapeGames = gamesByPid.get(p.id) || [];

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
            ${gc ? outcomeBadge(gc.outcome_tag) : ''}
            <span class="tsu-badge tsu-badge-rank">${escape(p.level)} · ${escape(p.qtype)}</span>
            <span>${escape(book.title || p.book)}</span>
          </div>
        </div>
        <div class="tsu-problem-links">
          ${gc && gc.game_url ? `<a class="tsu-ext-link" href="${escape(gc.game_url)}/${gc.move_num}" target="_blank" rel="noreferrer">OGS Move ${gc.move_num} ↗</a>` : ''}
          <a class="tsu-ext-link" href="https://www.101weiqi.com/q/${p.id}/" target="_blank" rel="noreferrer">101weiqi #${p.id} ↗</a>
        </div>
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
          <button type="button" class="button outline ${state.showGameContext ? 'active-toggle' : ''}" data-tsu="toggle-game">Show Actual Game Board (G)</button>
          ${isLive ? '' : `<button type="button" class="button outline ${state.showActualMove ? 'active-toggle' : ''}" data-tsu="toggle-actual">Mark My Game Move (M)</button>`}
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
          ${sameShapeGames.length > 1 ? `
            <div>
              <div style="font-size:11px;font-weight:750;color:var(--muted);margin-bottom:5px">This same shape appeared in ${sameShapeGames.length} of your OGS games:</div>
              <div class="tsu-recur-chips">
                ${sameShapeGames.slice(0, 8).map(om => `<button type="button" data-tsu-match="${escape(om.match_uid)}">${escape(om.game_name)} (M${om.move_num})</button>`).join('')}
              </div>
            </div>` : ''}
        </div>
      `) : (sameShapeGames.length ? `
        <div class="card tsu-context-card">
          <div style="font-size:11.5px;font-weight:750;color:var(--accent)">Appeared in ${sameShapeGames.length} of your scanned OGS games:</div>
          <div class="tsu-recur-chips">
            ${sameShapeGames.slice(0, 8).map(om => `<button type="button" data-tsu-jump-match="${escape(om.match_uid)}">${escape(om.game_name)} · M${om.move_num}</button>`).join('')}
          </div>
        </div>` : '')}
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

  function renderInsights() {
    const el = mountEl.querySelector('#tsu-insights');
    if (!el) return;
    const r = state.scanResult;
    const matches = r?.matches || [];
    const gamesByPid = getMatchesByPid();
    const traps = matches.filter(m => m.outcome_tag === 'PLAYED_TEXTBOOK_TRAP').length;
    const missed = matches.filter(m => m.outcome_tag === 'MISSED_LOCAL' || m.outcome_tag === 'TENUKI_MISSED').length;
    const correct = matches.filter(m => m.outcome_tag === 'PLAYED_CORRECT').length;
    const entries = Object.values(state.progress);
    const totalSolved = entries.filter(v => v.solved > 0).length;
    const dueReview = entries.filter(v => v.last_result === 'fail').length;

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
        <div class="card tsu-kpi"><small>OGS Games Matched</small><strong>${r ? `${r.gamesWithMatches}/${r.gamesScanned}` : '—'}</strong><span>${r ? `${matches.length} tactical moments` : 'Run an OGS scan first'}</span></div>
        <div class="card tsu-kpi"><small>Textbook Traps</small><strong style="color:#a8332a">${traps}</strong><span>Played known failure branch</span></div>
        <div class="card tsu-kpi"><small>Missed / Tenuki</small><strong style="color:#9c5b14">${missed}</strong><span>Local & tenuki vital points</span></div>
        <div class="card tsu-kpi"><small>Played Correctly</small><strong style="color:#21663c">${correct}</strong><span>Found textbook tesuji in-game</span></div>
        <div class="card tsu-kpi"><small>Library Progress</small><strong style="color:var(--accent)">${totalSolved}</strong><span>of ${state.problems.length.toLocaleString()} solved · ${dueReview} due</span></div>
      </div>

      <h3 class="tsu-section-title">Quick 10-Problem Practice Sprints</h3>
      <div class="tsu-sprints">
        <button type="button" class="button primary" data-tsu-sprint="traps" ${traps ? '' : 'disabled'}>Drill Textbook Traps (${Math.min(10, traps)})</button>
        <button type="button" class="button outline" data-tsu-sprint="recurring" ${recurring.length ? '' : 'disabled'}>Drill Recurring Blind Spots</button>
        <button type="button" class="button outline" data-tsu-sprint="sweet_spot">SDK Sweet Spot (12k–3k)</button>
        <button type="button" class="button outline" data-tsu-sprint="review" ${dueReview ? '' : 'disabled'}>Review Failed (${dueReview})</button>
      </div>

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
            <thead><tr><th>Problem</th><th>Book</th><th>Rank / Type</th><th>Games</th><th>Traps / Missed / OK</th><th>Sample Game</th><th></th></tr></thead>
            <tbody>
              ${recurring.map(([pid, ms]) => {
                const p = state.probById.get(pid) || {};
                const book = state.bookBySlug[p.book] || {};
                const tCnt = ms.filter(x => x.outcome_tag === 'PLAYED_TEXTBOOK_TRAP').length;
                const mCnt = ms.filter(x => x.outcome_tag === 'MISSED_LOCAL' || x.outcome_tag === 'TENUKI_MISSED').length;
                const okCnt = ms.filter(x => x.outcome_tag === 'PLAYED_CORRECT').length;
                return `<tr>
                  <td><strong>#${pid}</strong></td>
                  <td>${escape(book.title || p.book)}</td>
                  <td>${escape(p.level || '')} · ${escape(p.qtype || '')}</td>
                  <td><strong>${ms.length}</strong></td>
                  <td>${tCnt} / ${mCnt} / ${okCnt}</td>
                  <td>${escape(ms[0].game_name)} (M${ms[0].move_num})</td>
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
    const qtypes = [...new Set(state.problems.map(p => p.qtype).filter(Boolean))].sort();

    mountEl.innerHTML = `
      <div class="tsu-header">
        <div>
          <div class="eyebrow"><span></span> TSUMEGO STUDIO · 101WEIQI</div>
          <h1 style="font-family:'Space Grotesk Variable',sans-serif;line-height:1;font-size:clamp(38px,5vw,60px);letter-spacing:-.075em;margin:10px 0 8px">Study Tsumego<span style="color:#5e8d79">.</span></h1>
          <p style="font-size:14px;color:var(--muted);margin:0">5,635 problems from Telegraph Go's 7 books, matched against your real OGS games.</p>
        </div>
        <div class="tsu-header-right">
          <div class="tsu-subnav" role="tablist">
            <button type="button" class="${state.subtab === 'games' ? 'active' : ''}" data-tsu-tab="games">From OGS Games <span class="tsu-pill" id="tsu-games-pill">0</span></button>
            <button type="button" class="${state.subtab === 'library' ? 'active' : ''}" data-tsu-tab="library">101weiqi Library <span class="tsu-pill" id="tsu-lib-pill">5,635</span></button>
            <button type="button" class="${state.subtab === 'insights' ? 'active' : ''}" data-tsu-tab="insights">Insights & Books</button>
          </div>
          <div class="tsu-stats-strip">
            <span class="tsu-stat-chip">Solved <b id="tsu-solved-count">0</b></span>
            <span class="tsu-stat-chip">Review <b id="tsu-review-count">0</b></span>
            <button type="button" class="tsu-sound-btn" data-tsu="sound">${state.soundEnabled ? 'Sound on' : 'Muted'}</button>
          </div>
        </div>
      </div>

      ${state.subtab === 'games' ? `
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
                <select id="tsu-g-book" class="tsu-select">${bookOptions}</select>
                <select id="tsu-g-sort" class="tsu-select">
                  <option value="score" ${state.gSort === 'score' ? 'selected' : ''}>Best Match</option>
                  <option value="recent" ${state.gSort === 'recent' ? 'selected' : ''}>Most Recent</option>
                  <option value="hardest" ${state.gSort === 'hardest' ? 'selected' : ''}>Hardest First</option>
                </select>
                <label class="tsu-check"><input id="tsu-g-dedup" type="checkbox" ${state.gDedup ? 'checked' : ''} /> Unique shapes</label>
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
                  <option value="all">All Types</option>
                  ${qtypes.map(t => `<option value="${escape(t)}" ${state.lType === t ? 'selected' : ''}>${escape(t)}</option>`).join('')}
                </select>
                <select id="tsu-l-status" class="tsu-select">
                  <option value="all" ${state.lStatus === 'all' ? 'selected' : ''}>All Status</option>
                  <option value="unsolved" ${state.lStatus === 'unsolved' ? 'selected' : ''}>Unsolved</option>
                  <option value="review" ${state.lStatus === 'review' ? 'selected' : ''}>Due Review</option>
                  <option value="solved" ${state.lStatus === 'solved' ? 'selected' : ''}>Solved</option>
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
      ` : `
        <section id="tsu-insights"></section>
      `}
    `;

    // Sync book dropdown values
    const gb = mountEl.querySelector('#tsu-g-book');
    if (gb) gb.value = state.gBook;
    const lb = mountEl.querySelector('#tsu-l-book');
    if (lb) lb.value = state.lBook;

    renderTopStats();
    if (state.subtab === 'games') {
      renderScanner();
      renderGamesList();
      renderStage();
    } else if (state.subtab === 'library') {
      renderLibraryList();
      renderStage();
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
      renderAll();
      if (state.subtab === 'games' && state.filteredMatches.length) {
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
      case 'start-scan': startOgsScan(); break;
      case 'cancel-scan': cancelOgsScan(); break;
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
    if (id === 'tsu-g-outcome') { state.gOutcome = e.target.value; applyGamesFilter(); renderGamesList(); }
    else if (id === 'tsu-g-book') { state.gBook = e.target.value; applyGamesFilter(); renderGamesList(); }
    else if (id === 'tsu-g-sort') { state.gSort = e.target.value; applyGamesFilter(); renderGamesList(); }
    else if (id === 'tsu-g-dedup') { state.gDedup = e.target.checked; applyGamesFilter(); renderGamesList(); }
    else if (id === 'tsu-l-book') { state.lBook = e.target.value; state.lPage = 1; applyLibraryFilter(); renderLibraryList(); }
    else if (id === 'tsu-l-rank') { state.lRank = e.target.value; state.lPage = 1; applyLibraryFilter(); renderLibraryList(); }
    else if (id === 'tsu-l-type') { state.lType = e.target.value; state.lPage = 1; applyLibraryFilter(); renderLibraryList(); }
    else if (id === 'tsu-l-status') { state.lStatus = e.target.value; state.lPage = 1; applyLibraryFilter(); renderLibraryList(); }
    else if (id === 'tsu-scan-limit') { state.scanLimit = Number(e.target.value) || 50; }
  });

  mountEl.addEventListener('input', (e) => {
    if (e.target.id === 'tsu-l-search') {
      state.lSearch = e.target.value;
      state.lPage = 1;
      applyLibraryFilter();
      renderLibraryList();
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
