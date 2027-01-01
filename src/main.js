import { columns, coordinate, opening, localPosition, onlinePosition, play, history, pack, GobanSocket } from './game.js';
import { matchSizes, matchSpeeds, matchSystems, matchClockLabel, matchPreferences, isCorrespondence, watchMatch } from './matchmaking.js';
import { clockDisplay } from './clock.js';
import { maxChatLength, chatMessage, addChatMessage, makeChatPayload } from './chat.js';
import { ogsRank } from './rank.js';
import { friendCalls } from './calls.js';
import { createTsumegoController } from './tsumego-view.js';
import { createJosekiController } from './joseki-view.js';
import { createReviewController } from './review-view.js';
import { buildSgfFromMoves, shouldPromptPostGameReview } from './postgame.js';
import { loadConfirmMovePref, saveConfirmMovePref, resolveBoardTap } from './confirm-move.js';
import { createJosekiFetcher, scanGameJoseki, josekiCategoryLabel } from './joseki-radar.js';
import { playStoneSound, isSoundEnabled, setSoundEnabled, bindAudioUnlock } from './sound.js';
import { createGameHistory, formatHistoryDate } from './history.js';

bindAudioUnlock();

const paths = {
  board:'<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18m6-18v18M3 9h18M3 15h18"/><circle cx="15" cy="9" r="2.3" fill="currentColor" stroke="none"/>',
  puzzle:'<circle cx="9" cy="9" r="3.2" fill="currentColor" stroke="none"/><circle cx="15" cy="15" r="3.2"/><path d="M3 12h4m10 0h4M12 3v4m0 10v4"/>',
  book:'<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  history:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>', plus:'<path d="M12 5v14M5 12h14"/>', arrow:'<path d="M5 12h14m-6-6 6 6-6 6"/>', external:'<path d="M13 5h6v6m0-6-9 9m7-1v6H5V7h6"/>',
  left:'<path d="m15 18-6-6 6-6"/>', right:'<path d="m9 18 6-6-6-6"/>', first:'<path d="M5 6v12m13 0-6-6 6-6"/>', last:'<path d="M19 6v12M6 18l6-6-6-6"/>', undo:'<path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12"/>', skip:'<path d="m5 5 10 7-10 7zM19 5v14"/>',
  layers:'<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>', info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>', close:'<path d="m6 6 12 12M6 18 18 6"/>', flag:'<path d="M5 21V4m0 1c6-4 8 4 14 0v10c-6 4-8-4-14 0"/>',
  volume:'<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>',
  mute:'<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m22 9-6 6m0-6 6 6"/>'
};
const icon = name => `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const OGS = 'https://online-go.com';
const LIVE_TSUMEGO_KEY = 'gotogether-live-tsumego';
const LEGACY_LIVE_TSUMEGO_KEY = 'sente-live-tsumego';
const LOCAL_GAME_KEY = 'gotogether-local';
const LEGACY_LOCAL_GAME_KEY = 'sente-local';
const newLocalGameId = () => `local:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const gameHistory = createGameHistory();
const promptedReviews = new Set();
const detectCoarsePointer = () => Boolean(typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || window.innerWidth <= 820));
const state = {
  size:19, localMoves:[...opening], localGameId:newLocalGameId(), localStartedAt:Date.now(),
  review:null, online:null, session:null, notice:'', mode:'home',
  confirmMove: loadConfirmMovePref({ coarsePointer: detectCoarsePointer(), narrowViewport: typeof window !== 'undefined' && window.innerWidth <= 820 }),
  pendingMove: null,
};
const activeGamesUi = { loading:false, error:'', games:[], filter:'all', loadedFor:null, checked:false };
const historyUi = {filter:'all', selectedId:null, scanningGameId:null, scanStatus:'', lastSyncSig:''};
const match = {phase:'idle', message:'', userId:null, watcher:null};
const fetchJosekiPosition = createJosekiFetcher();
const liveTsumego = {
  enabled: (() => { try { return (localStorage.getItem(LIVE_TSUMEGO_KEY) ?? localStorage.getItem(LEGACY_LIVE_TSUMEGO_KEY)) !== 'off'; } catch { return true; } })(),
  worker: null,
  requestId: 0,
  scanRequestId: 0,
  lastKey: '',
  gameKey: '',
  loading: false,
  error: '',
  matches: [],
  queued: new Map(),
  dismissed: new Set(),
  highlightId: null,
  lastAnnouncedId: null,
  josekiRequestId: 0,
  josekiLastKey: '',
  josekiLoading: false,
  josekiFindings: [],
  josekiQueued: new Map(),
  josekiDismissed: new Set(),
  highlightJosekiId: null,
};
try {
  const stored = JSON.parse(localStorage.getItem(LOCAL_GAME_KEY) ?? localStorage.getItem(LEGACY_LOCAL_GAME_KEY));
  if ([9,13,19].includes(stored?.size) && Array.isArray(stored.moves)) {
    localPosition(stored.size, stored.moves);
    state.size = stored.size;
    state.localMoves = stored.moves;
    if (typeof stored.id === 'string' && stored.id) state.localGameId = stored.id;
    if (Number.isFinite(Number(stored.startedAt))) state.localStartedAt = Number(stored.startedAt);
  }
} catch { /* use the sample opening */ }
let local = localPosition(state.size,state.localMoves);
const app = document.querySelector('#app');
app.innerHTML = `<header class="top"><div class="top-inner">
  <a class="brand" href="/" data-action="home" aria-label="GoTogether home"><span>${icon('board')}</span>GoTogether<span class="brand-dot">.</span></a>
  <nav aria-label="Main navigation"><button class="nav-active" data-action="home">${icon('globe')} Active Games <span id="nav-active-pill" class="nav-pill" hidden>0</span></button><button data-action="local">${icon('board')} Practice Board</button><button data-action="friends">Friends</button><button data-action="history">${icon('history')} History <span id="nav-history-pill" class="nav-pill" hidden>0</span></button><button data-action="tsumego">${icon('puzzle')} Tsumego</button><button data-action="joseki">${icon('book')} Joseki</button><button data-action="review">${icon('layers')} Review</button></nav>
  <button class="button outline connect" data-action="online">${icon('globe')} <span id="account-label">Connect OGS</span></button>
</div></header>
<main class="layout"><div id="home-view"></div><div id="play-view" class="tsu-hidden"><div class="intro"><div><div class="eyebrow"><span></span> PLAY &amp; STUDY TOGETHER</div><h1>Play Go<span>.</span></h1><p>Play together locally or on OGS, with friends and live tsumego.</p></div><div class="intro-actions"><button class="button outline" data-action="home">← Active Games</button><button class="button outline" data-action="friends">Play a friend</button><button class="button primary find-match-hero" data-action="online">${icon('globe')} Find a match</button></div></div>
<div class="workspace"><section class="board-column" aria-label="Go board"><div class="board-shell" id="board"></div><div id="confirm-bar" class="confirm-bar" hidden></div><div class="board-caption"><span>${icon('board')} <span id="board-meta"></span></span><span>${icon('info')} <span id="board-hint"></span></span></div></section><aside class="sidebar" aria-label="Game information"><div class="sidebar" id="sidebar"></div><section id="live-tsumego" class="card live-tsumego" aria-labelledby="live-tsumego-title"></section><section id="game-chat" class="card" aria-labelledby="game-chat-title" hidden><h3 id="game-chat-title">Game chat</h3><div class="chat-log" role="log" aria-label="Game messages" tabindex="0"></div><p class="chat-empty">No messages yet.</p><form id="send-chat"><label class="sr-only" for="chat-draft">Message to your opponent</label><div class="inline"><input id="chat-draft" name="message" maxlength="${maxChatLength}" placeholder="Write a message…" autocomplete="off" required><button class="button primary" type="submit">Send</button></div></form><p class="chat-status" role="status"></p></section></aside></div></div><div id="history-view" class="tsu-hidden"></div><div id="tsumego-view" class="tsu-hidden"></div><div id="joseki-view" class="tsu-hidden"></div><div id="review-view" class="tsu-hidden"></div>
<footer><span>GOTOGETHER <b>·</b> GO / BADUK / WEIQI</span><a href="${OGS}" target="_blank" rel="noreferrer">Online Go Server ${icon('external')}</a></footer></main>
<section id="friend-call" class="card" aria-labelledby="call-title" hidden><h2 id="call-title">Friend call</h2><p data-call-status role="status"></p><div class="call-videos"><video data-call-remote autoplay playsinline hidden></video><video data-call-local autoplay playsinline muted hidden></video><audio data-call-audio autoplay></audio></div><div class="match-submit"><button class="button primary" data-call-action="accept" hidden>Accept</button><button class="button outline" data-call-action="mute" hidden>Mute</button><button class="button outline" data-call-action="end">Hang up</button></div></section>
<dialog id="dialog"><div id="dialog-body"></div></dialog><div id="announcement" class="sr-only" role="status"></div>`;
const calls=friendCalls(document.querySelector('#friend-call'),api,()=>{
  if(dialog.querySelector('h2')?.textContent==='OGS friends') dialog.close();
  document.querySelector('#announcement').textContent='Incoming call from an OGS friend.';
});
const dialog = document.querySelector('#dialog');
const sidebar = document.querySelector('#sidebar');
const liveTsumegoPanel = document.querySelector('#live-tsumego');
const chatPanel = document.querySelector('#game-chat');
const chatLog = chatPanel.querySelector('.chat-log');
const chatDraft = chatPanel.querySelector('#chat-draft');
const chatSend = chatPanel.querySelector('button');
const board = document.querySelector('#board');
const confirmBar = document.querySelector('#confirm-bar');
const label = document.querySelector('#account-label');
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  if (state.mode === 'home') renderHome();
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  if (state.mode === 'home') renderHome();
});
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, { once: true });
}
const homeView = document.querySelector('#home-view');
const playView = document.querySelector('#play-view');
const historyView = document.querySelector('#history-view');
const tsumegoView = document.querySelector('#tsumego-view');
const josekiView = document.querySelector('#joseki-view');
const reviewView = document.querySelector('#review-view');
const navActivePill = document.querySelector('#nav-active-pill');
const navHistoryPill = document.querySelector('#nav-history-pill');
const tsumego = createTsumegoController({ mountEl: tsumegoView, getSession: () => state.session, getHistoryGames: () => gameHistory.list() });
const joseki = createJosekiController({ mountEl: josekiView });
const reviewCtrl = createReviewController({ mountEl: reviewView, getSession: () => state.session });
function updateActiveGamesBadge() {
  if (!navActivePill) return;
  const total = activeGamesUi.games.length;
  const yourTurn = activeGamesUi.games.filter(g => g.isYourTurn).length;
  navActivePill.textContent = String(yourTurn || total);
  navActivePill.hidden = total === 0;
  navActivePill.classList.toggle('nav-pill-turn', yourTurn > 0);
  navActivePill.title = yourTurn
    ? `${yourTurn} ${yourTurn === 1 ? 'game' : 'games'} awaiting your move (${total} active)`
    : `${total} active OGS ${total === 1 ? 'game' : 'games'}`;
}
async function loadActiveGames({ force = false } = {}) {
  const uid = state.session?.user?.id ?? null;
  if (!uid) {
    activeGamesUi.games = [];
    activeGamesUi.loadedFor = null;
    activeGamesUi.loading = false;
    activeGamesUi.error = '';
    activeGamesUi.checked = true;
    updateActiveGamesBadge();
    if (state.mode === 'home') renderHome();
    return;
  }
  if (!force && activeGamesUi.loadedFor === uid && activeGamesUi.checked && !activeGamesUi.error) {
    if (state.mode === 'home') renderHome();
    return;
  }
  activeGamesUi.loading = true;
  activeGamesUi.error = '';
  if (state.mode === 'home') renderHome();
  try {
    const { games } = await api('/api/ogs/games');
    if (state.session?.user?.id !== uid) return;
    activeGamesUi.games = Array.isArray(games) ? games : [];
    activeGamesUi.loadedFor = uid;
    activeGamesUi.checked = true;
    activeGamesUi.error = '';
  } catch (error) {
    if (state.session?.user?.id !== uid) return;
    activeGamesUi.error = error.message || 'Could not load your active OGS games.';
    activeGamesUi.checked = true;
  } finally {
    if (state.session?.user?.id === uid) {
      activeGamesUi.loading = false;
      updateActiveGamesBadge();
      if (state.mode === 'home') renderHome();
    }
  }
}
function formatActivePlayer(player, fallback, isYou) {
  const name = player?.username || fallback;
  const rank = player ? ogsRank(player) : null;
  return `${escape(name)}${rank ? ` <small>${escape(rank)}</small>` : ''}${isYou ? ' <small class="home-you">(you)</small>' : ''}`;
}
function renderHome() {
  const user = state.session?.user || null;
  const configured = Boolean(state.session?.configured);
  const dailySummary = tsumego.getDailySummary();
  const games = activeGamesUi.games;
  const yourTurnCount = games.filter(g => g.isYourTurn).length;
  const corrCount = games.filter(g => g.correspondence === true).length;
  const liveCount = games.filter(g => g.correspondence === false).length;
  const filtered = games.filter(g => {
    if (activeGamesUi.filter === 'turn') return Boolean(g.isYourTurn);
    if (activeGamesUi.filter === 'correspondence') return g.correspondence === true;
    if (activeGamesUi.filter === 'live') return g.correspondence === false;
    return true;
  });

  const installBtnHtml = deferredInstallPrompt
    ? '<button id="install-app" class="button outline" data-action="install-app">Install app</button>'
    : '';

  let mainBody = '';
  if (user) {
    const toolbar = `
      <div class="home-toolbar">
        <div class="hist-filter-row" role="tablist" aria-label="Filter active games">
          <button type="button" class="hist-filter${activeGamesUi.filter === 'all' ? ' active' : ''}" data-home-filter="all">All (${games.length})</button>
          <button type="button" class="hist-filter${activeGamesUi.filter === 'turn' ? ' active' : ''}${yourTurnCount ? ' has-turn' : ''}" data-home-filter="turn">Your turn (${yourTurnCount})</button>
          <button type="button" class="hist-filter${activeGamesUi.filter === 'correspondence' ? ' active' : ''}" data-home-filter="correspondence">Correspondence (${corrCount})</button>
          <button type="button" class="hist-filter${activeGamesUi.filter === 'live' ? ' active' : ''}" data-home-filter="live">Live (${liveCount})</button>
        </div>
        <div class="home-toolbar-right">
          <span class="home-signed-in">Signed in as <strong>${escape(user.username)}</strong></span>
          <button type="button" class="button outline home-refresh-btn" data-action="refresh-active-games" ${activeGamesUi.loading ? 'disabled' : ''}>${activeGamesUi.loading ? 'Refreshing…' : 'Refresh'}</button>
        </div>
      </div>
    `;
    let cardsHtml = '';
    if (activeGamesUi.loading && !games.length) {
      cardsHtml = '<div class="card home-empty-card"><p>Loading your active OGS live and correspondence games…</p></div>';
    } else if (activeGamesUi.error && !games.length) {
      cardsHtml = `<div class="card home-empty-card"><p>${escape(activeGamesUi.error)}</p><div class="home-empty-actions"><button type="button" class="button primary" data-action="refresh-active-games">Try again</button><button type="button" class="button outline" data-action="online">OGS options</button></div></div>`;
    } else if (filtered.length) {
      cardsHtml = `<div class="home-games-grid">${filtered.map(g => {
        const sizeLabel = g.width && g.height ? `${g.width}×${g.height}` : '';
        const speedLabel = g.correspondence === true
          ? 'Correspondence'
          : g.speed === 'blitz' ? 'Blitz'
          : g.speed === 'rapid' ? 'Rapid'
          : g.correspondence === false ? 'Live' : '';
        const hasPlayers = Boolean(g.black || g.white);
        return `<article class="card home-game-card${g.isYourTurn ? ' your-turn' : ''}">
          <div class="home-game-badges">
            ${g.isYourTurn === true ? '<span class="home-pill turn">Your turn</span>' : g.isYourTurn === false ? '<span class="home-pill">Waiting</span>' : ''}
            ${speedLabel ? `<span class="home-pill ${g.correspondence ? 'corr' : 'live'}">${escape(speedLabel)}</span>` : ''}
            ${sizeLabel ? `<span class="home-pill">${escape(sizeLabel)}</span>` : ''}
            ${Number.isInteger(g.moveCount) ? `<span class="home-pill">Move ${g.moveCount}</span>` : ''}
            ${g.ranked ? '<span class="home-pill">Ranked</span>' : ''}
          </div>
          <h2 class="home-game-title">${escape(g.name || `Game #${g.id}`)}</h2>
          ${hasPlayers ? `<div class="home-game-players">
            <span><i class="stone black"></i> ${formatActivePlayer(g.black, 'Black', g.yourColor === 'B')}</span>
            <span class="home-vs">vs</span>
            <span><i class="stone white"></i> ${formatActivePlayer(g.white, 'White', g.yourColor === 'W')}</span>
          </div>` : `<div class="home-game-players"><span>OGS game #${Number(g.id)}</span></div>`}
          <div class="home-game-actions">
            <button type="button" class="button ${g.isYourTurn ? 'primary' : 'outline'}" data-game="${Number(g.id)}">Open &amp; Play ${icon('arrow')}</button>
            <a class="icon-link" href="${OGS}/game/${Number(g.id)}" target="_blank" rel="noreferrer" title="Open on OGS" aria-label="Open game #${Number(g.id)} on OGS">${icon('external')}</a>
          </div>
        </article>`;
      }).join('')}</div>`;
    } else if (games.length) {
      cardsHtml = `<div class="card home-empty-card"><p>No active games match this filter.</p><div class="home-empty-actions"><button type="button" class="button outline" data-home-filter="all">Show all ${games.length} active games</button></div></div>`;
    } else {
      cardsHtml = `<div class="card home-empty-card">
        <h3>No active games right now</h3>
        <p>Start a live or correspondence match on OGS, challenge a friend, or warm up on the practice board.</p>
        <div class="home-empty-actions">
          <button type="button" class="button primary" data-action="online">${icon('globe')} Find a match</button>
          <button type="button" class="button outline" data-action="friends">Play a friend</button>
          <button type="button" class="button outline" data-action="local">${icon('board')} Practice Board</button>
        </div>
      </div>`;
    }
    mainBody = `${toolbar}${activeGamesUi.error && games.length ? `<p class="notice" role="status">${escape(activeGamesUi.error)}</p>` : ''}${cardsHtml}`;
  } else if (!activeGamesUi.checked && state.session === null) {
    mainBody = '<div class="card home-empty-card"><p>Checking your OGS connection…</p></div>';
  } else {
    mainBody = `
      <section class="card home-connect-card">
        <div class="home-connect-copy">
          <span class="tag"><i></i>LIVE &amp; CORRESPONDENCE</span>
          <h2>Your active OGS games, front and center</h2>
          <p>Connect your Online Go Server account to jump directly into correspondence turns and live matches without digging through menus.</p>
        </div>
        <div class="home-connect-actions">
          ${configured
            ? `<a class="button primary find-match-hero" href="/api/ogs/login">${icon('globe')} Connect OGS account</a>`
            : `<button type="button" class="button primary find-match-hero" data-action="online">${icon('globe')} Find a match</button>`}
          <button type="button" class="button outline" data-action="local">${icon('board')} Open Practice Board</button>
        </div>
      </section>
    `;
  }

  homeView.innerHTML = `
    <div class="intro">
      <div>
        <div class="eyebrow"><span></span> ONLINE GO SERVER · LIVE &amp; CORRESPONDENCE</div>
        <h1>Active Games<span>.</span></h1>
        <p>${user ? 'Jump straight into your correspondence turns and live games on OGS.' : 'See your live and correspondence OGS games right here, or study on the practice board.'}</p>
      </div>
      <div class="intro-actions">
        ${installBtnHtml}
        <button class="button outline" data-action="friends">Play a friend</button>
        <button class="button primary find-match-hero" data-action="online">${icon('globe')} Find a match</button>
      </div>
    </div>
    ${mainBody}
    <section class="card home-quickbar">
      <form id="home-open-game" class="home-open-form">
        <label for="home-game-id">Open any OGS game by link or ID</label>
        <div class="inline">
          <input id="home-game-id" name="game" required placeholder="https://online-go.com/game/… or game ID">
          <button class="button outline" type="submit">Open</button>
        </div>
        <small id="home-game-error" role="status"></small>
      </form>
      <div class="home-shortcuts">
        <button type="button" class="button outline" data-action="daily-tsumego">${icon('puzzle')} Daily Tsumego (${dailySummary.doneCount}/${dailySummary.totalCount})${dailySummary.streak ? ` · ${dailySummary.streak}d` : ''}</button>
        <button type="button" class="button outline" data-action="local">${icon('board')} Practice Board</button>
        <button type="button" class="button outline" data-action="review">${icon('layers')} AI Review</button>
      </div>
    </section>
  `;
}
function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('.top nav button').forEach(b => {
    const active =
      (mode === 'home' && b.dataset.action === 'home') ||
      (mode === 'tsumego' && b.dataset.action === 'tsumego') ||
      (mode === 'joseki' && b.dataset.action === 'joseki') ||
      (mode === 'review' && b.dataset.action === 'review') ||
      (mode === 'history' && b.dataset.action === 'history') ||
      (mode === 'play' && !state.online && b.dataset.action === 'local') ||
      (mode === 'play' && state.online && b.dataset.action === 'home');
    b.classList.toggle('nav-active', active);
  });
  homeView.classList.toggle('tsu-hidden', mode !== 'home');
  playView.classList.toggle('tsu-hidden', mode !== 'play');
  historyView.classList.toggle('tsu-hidden', mode !== 'history');
  if (mode === 'tsumego') {
    joseki.deactivate();
    reviewCtrl.deactivate();
    tsumego.activate();
  } else if (mode === 'joseki') {
    tsumego.deactivate();
    reviewCtrl.deactivate();
    joseki.activate();
  } else if (mode === 'review') {
    tsumego.deactivate();
    joseki.deactivate();
    reviewCtrl.activate();
  } else {
    tsumego.deactivate();
    joseki.deactivate();
    reviewCtrl.deactivate();
  }
  if (mode === 'home') renderHome();
  if (mode === 'history') renderHistory();
}
function openMatchedTsumego(item, { from = 'play' } = {}) {
  if (!item) return;
  state.mode = 'tsumego';
  document.querySelectorAll('.top nav button').forEach(b => {
    b.classList.toggle('nav-active', b.dataset.action === 'tsumego');
  });
  homeView.classList.add('tsu-hidden');
  playView.classList.add('tsu-hidden');
  historyView.classList.add('tsu-hidden');
  joseki.deactivate();
  reviewCtrl.deactivate();
  tsumego.openLiveMatch(item, {
    onReturnToGame: () => setMode(from),
    returnLabel: from === 'history' ? '← Back to history' : '← Back to game',
  });
}
function openMatchedJoseki(finding, { from = 'play' } = {}) {
  if (!finding?.parent_node_id) return;
  state.mode = 'joseki';
  document.querySelectorAll('.top nav button').forEach(b => {
    b.classList.toggle('nav-active', b.dataset.action === 'joseki');
  });
  homeView.classList.add('tsu-hidden');
  playView.classList.add('tsu-hidden');
  historyView.classList.add('tsu-hidden');
  tsumego.deactivate();
  reviewCtrl.deactivate();
  const who = finding.player_color === 'W' ? 'White' : 'Black';
  const wiserText = (finding.wiser_moves || []).map(w => w.coord).join(', ');
  const contextNote = `Move ${finding.move_num} · ${finding.corner}: ${who} played ${finding.played_move} (${josekiCategoryLabel(finding.played_category)})${wiserText ? ` — wiser joseki: ${wiserText}` : ''}`;
  void joseki.openPosition(finding.parent_node_id, {
    sym: finding.sym,
    colorSwapped: finding.color_swapped,
    contextNote,
    returnLabel: from === 'history' ? '← Back to history' : '← Back to game',
    onReturnToGame: () => setMode(from),
  });
}
const active = () => state.online?.engine || local;
const turnName = color => color === 2 ? 'White' : 'Black';
const finishedLocal = () => state.localMoves.length >= 2 && state.localMoves.slice(-2).every(([x]) => x < 0);
const isPlayer = () => Boolean(state.online?.engine && Number(state.session?.user?.id) > 0 && [state.online.engine.players?.black?.id,state.online.engine.players?.white?.id].some(id => Number(id) === Number(state.session.user.id)));
const isFairPlayPaused = () => Boolean(state.online?.engine && isPlayer() && state.online.engine.phase === 'play');
const currentGameId = () => state.online ? `ogs:${state.online.id}` : state.localGameId;
function currentGameSnapshot(engine, moves) {
  const remote = state.online;
  if (remote?.engine) {
    return {
      id: `ogs:${remote.id}`,
      source: 'ogs',
      ogsId: remote.id,
      url: `${OGS}/game/${remote.id}`,
      size: engine.width,
      rules: engine.rules || 'japanese',
      komi: engine.komi,
      name: engine.game_name || `OGS game #${remote.id}`,
      black: engine.players?.black?.username || 'Black',
      white: engine.players?.white?.username || 'White',
      moves: moves.map(m => [m.x, m.y]),
      moveCount: moves.length,
      status: engine.phase === 'finished' ? 'Finished' : engine.phase === 'stone removal' ? 'Stone removal' : 'In progress',
    };
  }
  if (!remote) {
    return {
      id: state.localGameId,
      source: 'local',
      ogsId: null,
      url: '',
      size: state.size,
      rules: engine.rules || 'japanese',
      komi: engine.komi,
      name: 'Practice game',
      black: 'Black',
      white: 'White',
      moves: state.localMoves,
      moveCount: state.localMoves.length,
      status: finishedLocal() ? 'Both players passed' : 'In progress',
      startedAt: state.localStartedAt,
    };
  }
  return null;
}
function updateHistoryBadge() {
  if (!navHistoryPill) return;
  const { totalGames, totalFindings } = gameHistory.stats();
  navHistoryPill.textContent = String(totalFindings || totalGames);
  navHistoryPill.hidden = totalGames === 0;
  navHistoryPill.title = totalFindings
    ? `${totalGames} games · ${totalFindings} tsumego radar findings`
    : `${totalGames} played ${totalGames === 1 ? 'game' : 'games'}`;
}
function syncCurrentGameToHistory(engine, moves) {
  const snap = currentGameSnapshot(engine, moves);
  if (!snap) return;
  const sig = `${snap.id}:${snap.moveCount}:${snap.status}:${snap.name}:${snap.black}:${snap.white}`;
  if (sig === historyUi.lastSyncSig) return;
  historyUi.lastSyncSig = sig;
  gameHistory.upsertGame(snap);
  updateHistoryBadge();
  if (state.mode === 'history') renderHistory();
}
function isFairPlayHiddenInHistory(game) {
  return Boolean(
    game &&
    game.source === 'ogs' &&
    state.online?.engine &&
    Number(state.online.id) === Number(game.ogsId) &&
    isFairPlayPaused()
  );
}
function visibleLiveMatches() {
  if (!liveTsumego.enabled || isFairPlayPaused()) return { items: [], fromQueue: false };
  const live = liveTsumego.matches.filter(m => !liveTsumego.dismissed.has(m.problem_id));
  if (live.length) return { items: live, fromQueue: false };
  if (state.online?.engine && state.online.engine.phase !== 'play' && liveTsumego.queued.size) {
    const queued = [...liveTsumego.queued.values()]
      .filter(m => !liveTsumego.dismissed.has(m.problem_id))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    if (queued.length) return { items: queued, fromQueue: true };
  }
  return { items: [], fromQueue: false };
}
function visibleLiveJoseki(loc) {
  if (!liveTsumego.enabled || isFairPlayPaused()) return [];
  const source = liveTsumego.josekiFindings.length
    ? liveTsumego.josekiFindings
    : (state.online?.engine && state.online.engine.phase !== 'play' ? [...liveTsumego.josekiQueued.values()] : []);
  const active = source.filter(f => !liveTsumego.josekiDismissed.has(f.id));
  if (!active.length) return [];
  // Prioritize findings right around the current move; otherwise show the 2 most recent in the game
  const near = active.filter(f => Math.abs(f.move_num - loc) <= 2);
  const chosen = near.length ? near : active;
  return [...chosen].sort((a, b) => b.move_num - a.move_num).slice(0, 2);
}
function ensureLiveTsumegoWorker() {
  if (liveTsumego.worker || typeof Worker === 'undefined') return liveTsumego.worker;
  const worker = new Worker('/src/tsumego-worker.js', { type: 'module' });
  worker.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg) return;
    if (msg.type === 'scan-moves-loading' && msg.requestId === liveTsumego.scanRequestId) {
      historyUi.scanStatus = 'Indexing 5,635 tsumego patterns…';
      if (state.mode === 'history') renderHistory();
      return;
    }
    if (msg.type === 'scan-moves-done' && msg.requestId === liveTsumego.scanRequestId) {
      const target = gameHistory.get(msg.gameId);
      const enriched = (msg.matches || []).map(m => ({
        ...m,
        game_name: target?.name || 'Practice game',
        game_url: target?.url || '',
      }));
      if (target && enriched.length) {
        gameHistory.recordFindings(target.id, target, enriched);
        tsumego.recordHistoryMatches(enriched.map(m => ({
          ...m,
          game_key: target.source === 'ogs' && target.ogsId ? `ogs:${target.ogsId}` : `local:${target.id}`,
          game_id: target.source === 'ogs' ? target.ogsId : target.id,
          game_date: target.updatedAt ? new Date(target.updatedAt).toISOString().slice(0, 10) : '',
        })));
        updateHistoryBadge();
      }
      const after = gameHistory.get(msg.gameId);
      const tCount = after?.findings?.length || 0;
      const jCount = after?.josekiFindings?.length || 0;
      historyUi.scanningGameId = null;
      const parts = [];
      if (tCount) parts.push(`${tCount} tsumego`);
      if (jCount) parts.push(`${jCount} wiser joseki`);
      historyUi.scanStatus = parts.length
        ? `Scan complete — ${parts.join(' and ')} ${tCount + jCount === 1 ? 'finding' : 'findings'} recorded.`
        : 'Scan complete — no textbook tsumego or joseki deviations matched in this game.';
      if (state.mode === 'history') renderHistory();
      return;
    }
    if (msg.type === 'scan-moves-error' && msg.requestId === liveTsumego.scanRequestId) {
      historyUi.scanningGameId = null;
      historyUi.scanStatus = msg.message || 'Could not scan this game.';
      if (state.mode === 'history') renderHistory();
      return;
    }
    if (msg.requestId !== liveTsumego.requestId) return;
    if (msg.type === 'position-loading') {
      liveTsumego.loading = true;
      liveTsumego.error = '';
      renderLiveTsumego();
    } else if (msg.type === 'position-matches') {
      liveTsumego.loading = false;
      liveTsumego.error = '';
      const remote = state.online;
      const engine = active();
      const gameName = remote ? (engine.game_name || `OGS game #${remote.id}`) : 'Practice game';
      const gameUrl = remote ? `${OGS}/game/${remote.id}` : '';
      const enriched = (msg.matches || []).map(m => ({ ...m, game_name: gameName, game_url: gameUrl }));
      if (enriched.length) {
        const snap = currentGameSnapshot(engine, history(engine));
        if (snap) {
          gameHistory.recordFindings(snap.id, snap, enriched);
          updateHistoryBadge();
          if (state.mode === 'history') renderHistory();
        }
      }
      if (isFairPlayPaused()) {
        liveTsumego.matches = [];
        for (const m of enriched) {
          const prev = liveTsumego.queued.get(m.problem_id);
          if (!prev || m.score > prev.score) liveTsumego.queued.set(m.problem_id, m);
        }
      } else {
        const hadHighlight = liveTsumego.highlightId !== null;
        liveTsumego.matches = enriched;
        if (hadHighlight && !enriched.some(m => m.problem_id === liveTsumego.highlightId)) {
          liveTsumego.highlightId = null;
          render();
          return;
        }
        const top = enriched.find(m => !liveTsumego.dismissed.has(m.problem_id));
        if (top && top.problem_id !== liveTsumego.lastAnnouncedId) {
          liveTsumego.lastAnnouncedId = top.problem_id;
          document.querySelector('#announcement').textContent = `Relevant tsumego detected: ${top.level} ${top.qtype} in the ${top.region.toLowerCase()}.`;
        }
      }
      renderLiveTsumego();
    } else if (msg.type === 'position-error') {
      liveTsumego.loading = false;
      liveTsumego.error = msg.message || 'Could not check tsumego patterns.';
      renderLiveTsumego();
    }
  });
  worker.addEventListener('error', () => {
    liveTsumego.loading = false;
    liveTsumego.error = 'Tsumego radar could not start in this browser.';
    if (historyUi.scanningGameId) {
      historyUi.scanningGameId = null;
      historyUi.scanStatus = 'Tsumego radar could not start in this browser.';
      if (state.mode === 'history') renderHistory();
    }
    renderLiveTsumego();
  });
  liveTsumego.worker = worker;
  return worker;
}
function scheduleLiveTsumego(engine, moves, loc) {
  const remote = state.online;
  const live = remote?.engine || !remote;
  const gameKey = currentGameId();
  if (liveTsumego.gameKey !== gameKey) {
    liveTsumego.gameKey = gameKey;
    liveTsumego.lastKey = '';
    liveTsumego.matches = [];
    liveTsumego.queued.clear();
    liveTsumego.josekiLastKey = '';
    liveTsumego.josekiFindings = [];
    liveTsumego.josekiQueued.clear();
    liveTsumego.josekiDismissed.clear();
    liveTsumego.highlightJosekiId = null;
    const saved = gameHistory.get(gameKey);
    if (saved?.findings?.length) {
      for (const f of saved.findings) liveTsumego.queued.set(f.problem_id, f);
    }
    if (saved?.josekiFindings?.length) {
      for (const f of saved.josekiFindings) liveTsumego.josekiQueued.set(f.id, f);
    }
    liveTsumego.dismissed.clear();
    liveTsumego.highlightId = null;
    liveTsumego.lastAnnouncedId = null;
    liveTsumego.error = '';
  }
  if (!liveTsumego.enabled || !live || engine.width !== 19 || engine.height !== 19) {
    liveTsumego.matches = [];
    liveTsumego.highlightId = null;
    liveTsumego.loading = false;
    liveTsumego.lastKey = '';
    liveTsumego.josekiFindings = [];
    liveTsumego.highlightJosekiId = null;
    liveTsumego.josekiLoading = false;
    liveTsumego.josekiLastKey = '';
    renderLiveTsumego();
    return;
  }
  scheduleLiveJoseki(engine, moves, loc);
  const flat = new Int8Array(361);
  let stones = 0;
  let sig = '';
  for (let y = 0; y < 19; y++) {
    const row = engine.board[y];
    for (let x = 0; x < 19; x++) {
      const v = row[x] || 0;
      flat[y * 19 + x] = v;
      if (v) stones++;
      sig += v;
    }
  }
  const paused = isFairPlayPaused();
  const posKey = `${gameKey}:${loc}:${engine.player}:${paused ? 'p' : 'l'}:${sig}`;
  if (posKey === liveTsumego.lastKey) {
    renderLiveTsumego();
    return;
  }
  liveTsumego.lastKey = posKey;
  if (stones < 5) {
    liveTsumego.matches = [];
    liveTsumego.highlightId = null;
    liveTsumego.loading = false;
    renderLiveTsumego();
    return;
  }
  const worker = ensureLiveTsumegoWorker();
  if (!worker) {
    renderLiveTsumego();
    return;
  }
  const current = moves[loc - 1];
  const lastMove = current && current.x >= 0 ? [current.x, current.y] : null;
  const reqId = ++liveTsumego.requestId;
  const ranking = typeof state.session?.user?.ranking === 'number' ? state.session.user.ranking : undefined;
  worker.postMessage({
    type: 'match-position',
    requestId: reqId,
    board: flat,
    toPlay: engine.player,
    lastMove,
    moveNum: loc,
    ranking,
    maxResults: 3,
  });
  renderLiveTsumego();
}
function scheduleLiveJoseki(engine, moves, loc) {
  const gameKey = currentGameId();
  const paused = isFairPlayPaused();
  const prefix = moves.slice(0, Math.min(loc, 72));
  const moveSig = prefix.map(m => `${m.x},${m.y}`).join(';');
  const key = `${gameKey}:${loc}:${paused ? 'p' : 'l'}:${moveSig}`;
  if (key === liveTsumego.josekiLastKey) return;
  liveTsumego.josekiLastKey = key;

  if (prefix.length < 2) {
    liveTsumego.josekiFindings = [];
    liveTsumego.josekiLoading = false;
    liveTsumego.highlightJosekiId = null;
    return;
  }

  const reqId = ++liveTsumego.josekiRequestId;
  liveTsumego.josekiLoading = true;
  const movePairs = prefix.map(m => [m.x, m.y]);
  scanGameJoseki(movePairs, fetchJosekiPosition, { maxMove: 72 })
    .then((found) => {
      if (reqId !== liveTsumego.josekiRequestId || currentGameId() !== gameKey) return;
      liveTsumego.josekiLoading = false;
      const remote = state.online;
      const curEngine = active();
      const gameName = remote ? (curEngine.game_name || `OGS game #${remote.id}`) : 'Practice game';
      const gameUrl = remote ? `${OGS}/game/${remote.id}` : '';
      const enriched = found.map(f => ({ ...f, game_name: gameName, game_url: gameUrl }));
      if (enriched.length) {
        const snap = currentGameSnapshot(curEngine, history(curEngine));
        if (snap) {
          gameHistory.recordJosekiFindings(snap.id, snap, enriched);
          updateHistoryBadge();
          if (state.mode === 'history') renderHistory();
        }
      }
      if (isFairPlayPaused()) {
        liveTsumego.josekiFindings = [];
        for (const f of enriched) liveTsumego.josekiQueued.set(f.id, f);
      } else {
        const hadHighlight = liveTsumego.highlightJosekiId !== null;
        liveTsumego.josekiFindings = enriched;
        if (hadHighlight && !enriched.some(f => f.id === liveTsumego.highlightJosekiId)) {
          liveTsumego.highlightJosekiId = null;
          render();
          return;
        }
      }
      renderLiveTsumego();
    })
    .catch(() => {
      if (reqId !== liveTsumego.josekiRequestId) return;
      liveTsumego.josekiLoading = false;
      renderLiveTsumego();
    });
}
function renderLiveTsumego() {
  const engine = active();
  const remote = state.online;
  const is19 = engine.width === 19 && engine.height === 19;
  const paused = isFairPlayPaused();
  const loc = state.review ?? history(engine).length;
  const { items, fromQueue } = visibleLiveMatches();
  const josekiItems = visibleLiveJoseki(loc);
  const header = `<div class="card-header"><h3 id="live-tsumego-title">${icon('puzzle')} Tsumego &amp; Joseki radar</h3><button type="button" class="live-toggle${liveTsumego.enabled ? ' active' : ''}" data-action="toggle-live-tsumego" aria-pressed="${liveTsumego.enabled ? 'true' : 'false'}">${liveTsumego.enabled ? 'On' : 'Off'}</button></div>`;
  let body = '';
  if (!liveTsumego.enabled) {
    body = '<p class="live-tsumego-note">Alerts off. Turn on to surface relevant 19×19 tsumego and wiser joseki while you play.</p>';
  } else if (!is19) {
    body = '<p class="live-tsumego-note">Live tsumego and joseki radar is available on 19×19 boards.</p>';
  } else if (paused) {
    const qt = liveTsumego.queued.size;
    const qj = liveTsumego.josekiQueued.size;
    const queuedParts = [];
    if (qt) queuedParts.push(`<strong>${qt}</strong> tsumego`);
    if (qj) queuedParts.push(`<strong>${qj}</strong> wiser joseki`);
    body = `<p class="live-tsumego-note">Fair-play mode: live alerts pause during active OGS play.${queuedParts.length ? ` ${queuedParts.join(' &amp; ')} saved for post-game review.` : ''}</p>`;
  } else if (liveTsumego.loading && !josekiItems.length) {
    body = '<p class="live-tsumego-note">Indexing 5,635 tsumego patterns…</p>';
  } else if (liveTsumego.error && !josekiItems.length) {
    body = `<p class="live-tsumego-note">${escape(liveTsumego.error)}</p>`;
  } else if (items.length || josekiItems.length) {
    const tsumegoCards = items.map(m => {
      const highlighted = !fromQueue && liveTsumego.highlightId === m.problem_id;
      const contextPill = fromQueue
        ? `<span class="live-pill">Move ${m.move_num}</span>`
        : m.near_last
          ? '<span class="live-pill hot">Near last move</span>'
          : '<span class="live-pill">On board</span>';
      return `<article class="live-tsumego-item">
        <div class="live-tsumego-top">
          <div class="live-pills">${contextPill}<span class="live-pill rank">${escape(m.level)} · ${escape(m.qtype)}</span></div>
          <button type="button" class="icon-link live-dismiss" data-live-dismiss="${m.problem_id}" aria-label="Dismiss tsumego #${m.problem_id}" title="Dismiss">${icon('close')}</button>
        </div>
        <div class="live-tsumego-title"><span class="stone ${m.to_play === 'W' ? 'white' : 'black'}"></span><strong>${m.to_play === 'W' ? 'White' : 'Black'} to play · ${escape(m.region)}</strong></div>
        <div class="live-tsumego-meta">${escape(m.book_title)} · #${m.problem_id} · ${m.matched_stones}/${m.problem_stones} stones</div>
        <div class="live-tsumego-actions">
          ${fromQueue ? '' : `<button type="button" class="button outline${highlighted ? ' active-toggle' : ''}" data-live-highlight="${m.problem_id}">${highlighted ? 'Hide area' : 'Highlight area'}</button>`}
          <button type="button" class="button primary" data-live-practice="${m.problem_id}">Practice</button>
        </div>
      </article>`;
    });
    const josekiCards = josekiItems.map(j => {
      const highlighted = liveTsumego.highlightJosekiId === j.id;
      const isSevere = j.played_category === 'MISTAKE' || j.played_category === 'TENUKI_MISTAKE';
      const wiserCoords = (j.wiser_moves || []).map(w => w.coord).join(', ');
      return `<article class="live-tsumego-item">
        <div class="live-tsumego-top">
          <div class="live-pills">
            <span class="live-pill joseki">Joseki</span>
            <span class="live-pill${j.move_num === loc ? ' hot' : ''}">Move ${j.move_num}</span>
            <span class="live-pill ${isSevere ? 'mistake' : 'rank'}">${escape(josekiCategoryLabel(j.played_category))}</span>
          </div>
          <button type="button" class="icon-link live-dismiss" data-live-joseki-dismiss="${escape(j.id)}" aria-label="Dismiss joseki alert" title="Dismiss">${icon('close')}</button>
        </div>
        <div class="live-tsumego-title"><span class="stone ${j.player_color === 'W' ? 'white' : 'black'}"></span><strong>Wiser joseki · ${escape(j.corner)}</strong></div>
        <div class="live-tsumego-meta">Played <b>${escape(j.played_move)}</b> · Wiser: <b>${escape(wiserCoords)}</b></div>
        ${j.summary ? `<p class="live-joseki-summary">${escape(j.summary)}</p>` : ''}
        <div class="live-tsumego-actions">
          <button type="button" class="button outline${highlighted ? ' active-toggle' : ''}" data-live-joseki-highlight="${escape(j.id)}">${highlighted ? 'Hide wiser' : 'Highlight wiser'}</button>
          <button type="button" class="button primary" data-live-joseki-open="${escape(j.id)}">Explore joseki</button>
        </div>
      </article>`;
    });
    body = `<div class="live-tsumego-list">${[...josekiCards, ...tsumegoCards].join('')}</div>`;
  } else {
    body = `<p class="live-tsumego-note">${remote && !remote.ready ? 'Waiting for board position…' : 'Watching the board — you’ll be alerted when a textbook tsumego or wiser joseki appears.'}</p>`;
  }
  const savedGame = gameHistory.get(currentGameId());
  const savedCount = (savedGame?.findings?.length || 0) + (savedGame?.josekiFindings?.length || 0);
  const footer = !paused && savedCount
    ? `<button type="button" class="live-history-link" data-action="history" data-history-focus="${escape(currentGameId())}">${savedCount} radar ${savedCount === 1 ? 'finding' : 'findings'} in this game →</button>`
    : '';
  liveTsumegoPanel.innerHTML = `${header}${body}${footer}`;
  liveTsumegoPanel.classList.toggle('has-match', items.length > 0 || josekiItems.length > 0);
}
function scanHistoricalGame(gameId) {
  const game = gameHistory.get(gameId);
  if (!game || game.size !== 19 || !game.moves?.length) return;
  const worker = ensureLiveTsumegoWorker();
  if (!worker) {
    historyUi.scanStatus = 'Tsumego radar worker is unavailable in this browser.';
    renderHistory();
    return;
  }
  historyUi.scanningGameId = gameId;
  historyUi.scanStatus = `Scanning ${game.moves.length} moves for tsumego & wiser joseki…`;
  renderHistory();
  const reqId = ++liveTsumego.scanRequestId;
  const ranking = typeof state.session?.user?.ranking === 'number' ? state.session.user.ranking : undefined;
  worker.postMessage({
    type: 'scan-moves',
    requestId: reqId,
    gameId,
    moves: game.moves,
    ranking,
  });
  // Run Joseki Radar scan in parallel against OJE
  scanGameJoseki(game.moves, fetchJosekiPosition, { maxMove: 72 })
    .then((found) => {
      const target = gameHistory.get(gameId);
      if (target && found.length) {
        const enriched = found.map(f => ({ ...f, game_name: target.name, game_url: target.url || '' }));
        gameHistory.recordJosekiFindings(target.id, target, enriched);
        updateHistoryBadge();
        if (state.mode === 'history') renderHistory();
      }
    })
    .catch(() => {});
}
function openHistoricalGame(gameId, { moveNum = null, highlightProblemId = null, highlightJosekiId = null } = {}) {
  const game = gameHistory.get(gameId);
  if (!game) return;
  if (game.source === 'ogs' && game.ogsId) {
    openGame(game.ogsId, { moveNum, highlightProblemId, highlightJosekiId });
    return;
  }
  leaveOnline();
  state.size = [9, 13, 19].includes(game.size) ? game.size : 19;
  state.localMoves = Array.isArray(game.moves) ? game.moves.map(m => [m[0], m[1]]) : [];
  state.localGameId = game.id;
  state.localStartedAt = game.startedAt || Date.now();
  local = localPosition(state.size, state.localMoves);
  state.review = moveNum !== null
    ? (moveNum >= state.localMoves.length ? null : Math.max(0, moveNum))
    : null;
  save();
  if (highlightProblemId) {
    const finding = (game.findings || []).find(f => f.problem_id === highlightProblemId);
    liveTsumego.gameKey = game.id;
    liveTsumego.dismissed.delete(highlightProblemId);
    if (finding) liveTsumego.matches = [finding];
    liveTsumego.highlightId = highlightProblemId;
    liveTsumego.highlightJosekiId = null;
  }
  if (highlightJosekiId) {
    const jFinding = (game.josekiFindings || []).find(f => f.id === highlightJosekiId);
    liveTsumego.gameKey = game.id;
    liveTsumego.josekiDismissed.delete(highlightJosekiId);
    if (jFinding) liveTsumego.josekiFindings = [jFinding];
    liveTsumego.highlightJosekiId = highlightJosekiId;
    liveTsumego.highlightId = null;
  }
  setMode('play');
  render();
}
function renderHistory() {
  const allGames = gameHistory.list();
  const stats = gameHistory.stats();
  const filtered = allGames.filter(g => {
    if (historyUi.filter === 'findings') return ((g.findings?.length || 0) + (g.josekiFindings?.length || 0)) > 0;
    if (historyUi.filter === 'local') return g.source === 'local';
    if (historyUi.filter === 'ogs') return g.source === 'ogs';
    return true;
  });
  if (!filtered.some(g => g.id === historyUi.selectedId)) {
    historyUi.selectedId = filtered[0]?.id || null;
  }
  const selected = filtered.find(g => g.id === historyUi.selectedId) || null;
  const progress = tsumego.getProgress();
  const hiddenForFairPlay = isFairPlayHiddenInHistory(selected);
  const findings = selected ? [...(selected.findings || [])].sort((a, b) => a.move_num - b.move_num || b.score - a.score) : [];
  const josekiFindings = selected ? [...(selected.josekiFindings || [])].sort((a, b) => a.move_num - b.move_num) : [];
  const scanningThis = selected && historyUi.scanningGameId === selected.id;
  const canScan = selected && selected.size === 19 && (selected.moves?.length || 0) >= 2 && !hiddenForFairPlay;

  historyView.innerHTML = `
    <div class="tsu-header">
      <div>
        <div class="eyebrow"><span></span> GAME ARCHIVE · TSUMEGO &amp; JOSEKI RADAR</div>
        <h1 style="font-family:'Space Grotesk Variable',sans-serif;line-height:1;font-size:clamp(38px,5vw,60px);letter-spacing:-.075em;margin:10px 0 8px">Game History<span style="color:#5e8d79">.</span></h1>
        <p style="font-size:14px;color:var(--muted);margin:0">Review your played games along with tsumego radar findings and wiser joseki opportunities.</p>
      </div>
      <div class="tsu-header-right">
        <div class="tsu-stats-strip">
          <span class="tsu-stat-chip">Games <b>${stats.totalGames}</b></span>
          <span class="tsu-stat-chip">With findings <b>${stats.gamesWithFindings}</b></span>
          <span class="tsu-stat-chip">Radar findings <b>${stats.totalFindings}</b></span>
        </div>
        <button type="button" class="button outline" data-action="open-ogs-scanner">Scan OGS archive →</button>
      </div>
    </div>

    <div class="tsu-split">
      <section class="card tsu-list-card">
        <div class="tsu-list-head">
          <div class="tsu-list-title"><h3>Played Games</h3><span>${filtered.length} ${filtered.length === 1 ? 'game' : 'games'}</span></div>
          <div class="hist-filter-row" role="tablist" aria-label="Filter game history">
            <button type="button" class="hist-filter${historyUi.filter === 'all' ? ' active' : ''}" data-hist-filter="all">All (${allGames.length})</button>
            <button type="button" class="hist-filter${historyUi.filter === 'findings' ? ' active' : ''}" data-hist-filter="findings">With findings (${stats.gamesWithFindings})</button>
            <button type="button" class="hist-filter${historyUi.filter === 'local' ? ' active' : ''}" data-hist-filter="local">Local</button>
            <button type="button" class="hist-filter${historyUi.filter === 'ogs' ? ' active' : ''}" data-hist-filter="ogs">OGS</button>
          </div>
        </div>
        <div class="tsu-list-scroll">
          ${filtered.length ? filtered.map(g => {
            const sel = g.id === selected?.id ? ' selected' : '';
            const fCount = (g.findings?.length || 0) + (g.josekiFindings?.length || 0);
            const masked = isFairPlayHiddenInHistory(g);
            return `<button type="button" class="tsu-item${sel}" data-hist-select="${escape(g.id)}">
              <div class="tsu-item-top">
                <span class="tsu-badge ${g.source === 'ogs' ? 'tsu-badge-live' : 'tsu-badge-rank'}">${g.source === 'ogs' ? 'OGS' : 'LOCAL'}</span>
                <span class="tsu-badge tsu-badge-rank">${g.size}×${g.size}</span>
                ${masked
                  ? '<span class="tsu-badge tsu-badge-tenuki">Fair-play hidden</span>'
                  : fCount
                    ? `<span class="tsu-badge tsu-badge-recur">${fCount} ${fCount === 1 ? 'finding' : 'findings'}</span>`
                    : ''}
              </div>
              <div class="tsu-item-title">${escape(g.name)}</div>
              <div class="tsu-item-meta">
                <span>${escape(g.black)} vs ${escape(g.white)}</span>
                <span>·</span>
                <span>${g.moveCount} ${g.moveCount === 1 ? 'move' : 'moves'}</span>
                <span>·</span>
                <span>${escape(formatHistoryDate(g.updatedAt))}</span>
              </div>
            </button>`;
          }).join('') : `<div class="tsu-empty">${allGames.length ? 'No games match this filter.' : 'No played games recorded yet. Play a local or OGS game and it will appear here along with any tsumego radar findings.'}</div>`}
        </div>
      </section>

      <section class="hist-detail">
        ${selected ? `
          <div class="card hist-game-head">
            <div class="hist-game-info">
              <div class="tsu-item-top" style="margin-bottom:6px">
                <span class="tsu-badge ${selected.source === 'ogs' ? 'tsu-badge-live' : 'tsu-badge-rank'}">${selected.source === 'ogs' ? 'ONLINE GO SERVER' : 'LOCAL PLAY'}</span>
                <span class="tsu-badge tsu-badge-rank">${selected.size}×${selected.size} · ${escape(selected.rules)} · ${selected.komi} komi</span>
                <span class="tsu-badge tsu-badge-rank">${escape(selected.status)}</span>
              </div>
              <h2>${escape(selected.name)}</h2>
              <p class="hist-game-sub">
                <span><i class="stone black"></i> ${escape(selected.black)}</span>
                <span>vs</span>
                <span><i class="stone white"></i> ${escape(selected.white)}</span>
                <span>·</span>
                <span>${selected.moveCount} ${selected.moveCount === 1 ? 'move' : 'moves'}</span>
                <span>·</span>
                <span>${escape(formatHistoryDate(selected.updatedAt))}</span>
              </p>
            </div>
            <div class="hist-game-actions">
              <button type="button" class="button primary" data-hist-open="${escape(selected.id)}">Open on board</button>
              ${canScan ? `<button type="button" class="button outline" data-hist-scan="${escape(selected.id)}" ${scanningThis ? 'disabled' : ''}>${scanningThis ? 'Scanning…' : ((findings.length || josekiFindings.length) ? 'Rescan moves' : 'Scan moves')}</button>` : ''}
              ${!hiddenForFairPlay && ((selected.source === 'ogs' && selected.ogsId) || (selected.moves?.length || 0) >= 4) ? `<button type="button" class="button outline" data-hist-review="${escape(selected.id)}">Conceptual Review</button>` : ''}
              ${selected.url ? `<a class="button outline" href="${escape(selected.url)}" target="_blank" rel="noreferrer">OGS ${icon('external')}</a>` : ''}
              <button type="button" class="button outline hist-delete" data-hist-delete="${escape(selected.id)}">Remove</button>
            </div>
          </div>
          ${historyUi.scanStatus ? `<div class="hist-status" role="status">${escape(historyUi.scanStatus)}</div>` : ''}
          <div class="hist-findings-section">
            <div class="hist-findings-head">
              <h3>${icon('puzzle')} Tsumego radar findings</h3>
              <span>${hiddenForFairPlay ? 'Paused during live OGS game' : `${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}`}</span>
            </div>
            ${hiddenForFairPlay ? `
              <div class="card tsu-empty">Fair-play mode: radar findings for this active OGS game stay hidden until the game finishes.</div>
            ` : findings.length ? `
              <div class="hist-findings-grid">
                ${findings.map(f => {
                  const st = progress[String(f.problem_id)];
                  const statusBadge = st?.solved > 0
                    ? '<span class="tsu-badge tsu-badge-ok">Solved</span>'
                    : st?.last_result === 'fail'
                      ? '<span class="tsu-badge tsu-badge-trap">Due review</span>'
                      : '';
                  return `<article class="card hist-finding-card">
                    <div class="live-pills">
                      <span class="live-pill hot">Move ${f.move_num}</span>
                      <span class="live-pill rank">${escape(f.level)} · ${escape(f.qtype)}</span>
                      ${f.near_last ? '<span class="live-pill">Near last move</span>' : ''}
                      ${statusBadge}
                    </div>
                    <div class="live-tsumego-title">
                      <span class="stone ${f.to_play === 'W' ? 'white' : 'black'}"></span>
                      <strong>${f.to_play === 'W' ? 'White' : 'Black'} to play · ${escape(f.region)}</strong>
                    </div>
                    <div class="live-tsumego-meta">${escape(f.book_title)} · #${f.problem_id} · ${f.matched_stones}/${f.problem_stones} stones (${Math.round((f.recall || 0) * 100)}%)</div>
                    <div class="hist-finding-actions">
                      <button type="button" class="button outline" data-hist-view-move="${escape(selected.id)}" data-hist-move="${f.move_num}" data-hist-pid="${f.problem_id}">View move ${f.move_num}</button>
                      <button type="button" class="button primary" data-hist-practice="${escape(selected.id)}" data-hist-pid="${f.problem_id}">Practice tsumego</button>
                    </div>
                  </article>`;
                }).join('')}
              </div>
            ` : `
              <div class="card tsu-empty">
                ${selected.size !== 19
                  ? 'Tsumego radar matches 19×19 board positions.'
                  : canScan
                    ? 'No tsumego findings recorded yet for this game. Click <strong>Scan moves</strong> above to check every move against all 5,635 tsumego and Joseki Explorer.'
                    : 'Play at least 2 moves on a 19×19 board to detect tsumego &amp; joseki radar findings.'}
              </div>
            `}
          </div>
          <div class="hist-findings-section">
            <div class="hist-findings-head">
              <h3>${icon('book')} Wiser joseki opportunities</h3>
              <span>${hiddenForFairPlay ? 'Paused during live OGS game' : `${josekiFindings.length} ${josekiFindings.length === 1 ? 'opportunity' : 'opportunities'}`}</span>
            </div>
            ${hiddenForFairPlay ? `
              <div class="card tsu-empty">Fair-play mode: joseki opportunities for this active OGS game stay hidden until the game finishes.</div>
            ` : josekiFindings.length ? `
              <div class="hist-findings-grid">
                ${josekiFindings.map(j => {
                  const isSevere = j.played_category === 'MISTAKE' || j.played_category === 'TENUKI_MISTAKE';
                  const wiserCoords = (j.wiser_moves || []).map(w => w.coord).join(', ');
                  return `<article class="card hist-finding-card">
                    <div class="live-pills">
                      <span class="live-pill joseki">Joseki</span>
                      <span class="live-pill hot">Move ${j.move_num}</span>
                      <span class="live-pill ${isSevere ? 'mistake' : 'rank'}">${escape(josekiCategoryLabel(j.played_category))}</span>
                    </div>
                    <div class="live-tsumego-title">
                      <span class="stone ${j.player_color === 'W' ? 'white' : 'black'}"></span>
                      <strong>Wiser joseki · ${escape(j.corner)}</strong>
                    </div>
                    <div class="live-tsumego-meta">Played <b>${escape(j.played_move)}</b> · Wiser: <b>${escape(wiserCoords)}</b></div>
                    ${j.summary ? `<p class="live-joseki-summary">${escape(j.summary)}</p>` : ''}
                    <div class="hist-finding-actions">
                      <button type="button" class="button outline" data-hist-joseki-move="${escape(selected.id)}" data-hist-move="${j.move_num}" data-hist-jid="${escape(j.id)}">View move ${j.move_num}</button>
                      <button type="button" class="button primary" data-hist-joseki-open="${escape(selected.id)}" data-hist-jid="${escape(j.id)}">Explore wiser joseki</button>
                    </div>
                  </article>`;
                }).join('')}
              </div>
            ` : `
              <div class="card tsu-empty">
                ${selected.size !== 19
                  ? 'Joseki radar analyzes 19×19 corner sequences.'
                  : canScan
                    ? 'No suboptimal corner joseki recorded yet for this game. Click <strong>Scan moves</strong> above to analyze corner openings against OGS Joseki Explorer.'
                    : 'Play at least 2 moves on a 19×19 board to detect wiser joseki opportunities.'}
              </div>
            `}
          </div>
        ` : `<div class="card tsu-empty">Select a game on the left to review its moves and tsumego radar findings.</div>`}
      </section>
    </div>
  `;
}
function canMove() {
  if (state.review !== null) return false;
  if (!state.online) return !finishedLocal();
  return isPlayer() && state.online.ready && state.online.authenticated && state.online.engine.phase === 'play' && !state.online.pending && Number(state.online.engine.playerToMove()) === Number(state.session.user.id);
}
function render() {
  const engine = active(); const remote = state.online; const moves = history(engine);
  const live = remote?.engine || !remote;
  const w = engine.width, h = engine.height;
  const loc = state.review ?? moves.length;
  engine.jumpToOfficialMoveNumber(loc);
  const allow = canMove();
  if (!allow || !state.confirmMove) state.pendingMove = null;
  if (state.pendingMove) {
    const [px, py] = state.pendingMove;
    if (px < 0 || py < 0 || px >= w || py >= h || engine.board[py][px]) state.pendingMove = null;
  }
  const current = moves[loc - 1];
  const size = Math.max(w,h);
  const unit = 100 / (size + 1.8), x0 = (100 - (w-1)*unit)/2, y0 = (100 - (h-1)*unit)/2;
  const attr = (x,y) => `left:${x}%;top:${y}%`;
  let field = '';
  for (let x=0; x<w; x++) {
    const px=x0+x*unit;
    field += `<line x1="${px}" y1="${y0}" x2="${px}" y2="${100-y0}"/>`;
  }
  for (let y=0; y<h; y++) {
    const py=y0+y*unit;
    field += `<line x1="${x0}" y1="${py}" x2="${100-x0}" y2="${py}"/>`;
  }
  const star = n => n===19 ? [3,9,15] : n===13 ? [3,6,9] : n===9 ? [2,4,6] : [];
  if (w === h) for (const y of star(h)) for (const x of star(w)) {
    if (w !== 19 && (x === (w-1)/2) !== (y === (h-1)/2)) continue;
    field += `<circle cx="${x0+x*unit}" cy="${y0+y*unit}" r="${size===19 ? '.37' : '.48'}"/>`;
  }
  let labels='', points='';
  for (let x=0;x<w;x++) for (const y of [y0*.43,100-y0*.43]) labels += `<span style="${attr(x0+x*unit,y)}">${columns[x]}</span>`;
  for (let y=0;y<h;y++) for (const x of [x0*.43,100-x0*.43]) labels += `<span style="${attr(x,y0+y*unit)}">${h-y}</span>`;
  if (live) for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    const stone = engine.board[y][x]; const last = current?.x===x && current?.y===y;
    const isPending = Boolean(allow && !stone && state.pendingMove && state.pendingMove[0] === x && state.pendingMove[1] === y);
    const pendingCls = isPending ? ` pending ${engine.player===2?'white':'black'}` : '';
    points += `<button class="point${stone ? ` stone ${stone===1?'black':'white'}` : ` empty${pendingCls}`}${last?' latest':''}" type="button" data-point="${x},${y}" tabindex="${x===Math.floor(w/2)&&y===Math.floor(h/2)?0:-1}" ${allow&&!stone?'':'aria-disabled="true"'} style="${attr(x0+x*unit,y0+y*unit)}" aria-label="${coordinate(x,y,h)}${stone ? `, ${turnName(stone)} stone` : isPending ? ', selected move to confirm' : ''}"></button>`;
  }
  let regionOverlay = '';
  const { items: shownLive, fromQueue: shownFromQueue } = visibleLiveMatches();
  const highlighted = !shownFromQueue && shownLive.find(m => m.problem_id === liveTsumego.highlightId);
  const shownJoseki = visibleLiveJoseki(loc);
  const highlightedJoseki = shownJoseki.find(j => j.id === liveTsumego.highlightJosekiId);
  if (live && highlighted?.bbox && w === 19 && h === 19) {
    const [bx1, by1, bx2, by2] = highlighted.bbox;
    const left = Math.max(1, x0 + (bx1 - 0.55) * unit);
    const top = Math.max(1, y0 + (by1 - 0.55) * unit);
    const right = Math.min(99, x0 + (bx2 + 0.55) * unit);
    const bottom = Math.min(99, y0 + (by2 + 0.55) * unit);
    regionOverlay = `<div class="tsumego-region" aria-hidden="true" style="left:${left}%;top:${top}%;width:${right - left}%;height:${bottom - top}%"></div>`;
  } else if (live && highlightedJoseki && w === 19 && h === 19) {
    if (highlightedJoseki.bbox) {
      const [bx1, by1, bx2, by2] = highlightedJoseki.bbox;
      const left = Math.max(1, x0 + (bx1 - 0.55) * unit);
      const top = Math.max(1, y0 + (by1 - 0.55) * unit);
      const right = Math.min(99, x0 + (bx2 + 0.55) * unit);
      const bottom = Math.min(99, y0 + (by2 + 0.55) * unit);
      regionOverlay += `<div class="tsumego-region" aria-hidden="true" style="left:${left}%;top:${top}%;width:${right - left}%;height:${bottom - top}%"></div>`;
    }
    if (Array.isArray(highlightedJoseki.played_xy) && highlightedJoseki.played_xy.length === 2) {
      const [px, py] = highlightedJoseki.played_xy;
      regionOverlay += `<div class="joseki-played-ring" aria-hidden="true" style="${attr(x0 + px * unit, y0 + py * unit)}"></div>`;
    }
    (highlightedJoseki.wiser_moves || []).forEach((wm, idx) => {
      if (!Array.isArray(wm.xy) || wm.xy.length !== 2) return;
      const [wx, wy] = wm.xy;
      const cls = wm.category === 'GOOD' ? ' good' : '';
      const lbl = wm.label && wm.label !== '●' && wm.label !== '○' ? wm.label : String(idx + 1);
      regionOverlay += `<div class="joseki-wiser-dot${cls}" aria-hidden="true" style="${attr(x0 + wx * unit, y0 + wy * unit)}">${escape(lbl)}</div>`;
    });
  }
  board.innerHTML = `<div class="wood ${engine.player===2?'white-turn':''}" style="--unit:${unit}%"><svg class="grid" viewBox="0 0 100 100" aria-hidden="true">${field}</svg><div class="coordinates" aria-hidden="true">${labels}</div>${regionOverlay}${points}${live?'':`<div class="board-overlay">${escape(remote.message || 'Loading OGS game…')}</div>`}</div>`;
  if (confirmBar) {
    if (allow && state.pendingMove) {
      const coord = coordinate(state.pendingMove[0], state.pendingMove[1], h);
      confirmBar.hidden = false;
      confirmBar.innerHTML = `<span class="confirm-label"><i class="stone ${engine.player===2?'white':'black'}"></i> Play at <strong>${escape(coord)}</strong>?</span><div class="confirm-actions"><button type="button" class="button outline" data-action="cancel-move">Cancel</button><button type="button" class="button primary" data-action="confirm-move">Confirm move (${escape(coord)})</button></div>`;
    } else {
      confirmBar.hidden = true;
      confirmBar.innerHTML = '';
    }
  }
  document.querySelector('#board-meta').textContent = `${w} × ${h} BOARD · ${String(engine.rules || 'japanese').toUpperCase()} RULES`;
  document.querySelector('#board-hint').textContent = state.review !== null ? 'Reviewing game history' : allow ? (state.confirmMove ? (state.pendingMove ? `Tap ${coordinate(state.pendingMove[0], state.pendingMove[1], h)} again or Confirm move` : 'Tap an intersection to preview, then confirm') : 'Click an intersection to place a stone') : remote ? 'Moves are synchronized with OGS' : 'Start a new game to play again';
  const score = engine.computeScore(true);
  const playerDetails = color => {
    const player=remote?.engine?.players?.[color];
    const rank=ogsRank(player) ?? ogsRank(remote?.engine?.player_pool?.[player?.id]);
    return {name:player?.username || (color==='black'?'Black':'White'),rank};
  };
  const black=playerDetails('black'), white=playerDetails('white');
  const heading = remote ? (engine.game_name || `OGS game #${remote.id}`) : 'Practice board';
  const status = !remote && finishedLocal() ? 'Both players passed' : remote && !remote.ready ? (remote.message || 'Connecting to OGS…') : engine.phase === 'finished' ? 'Game finished' : engine.phase === 'stone removal' ? 'Finish scoring on OGS' : state.review !== null ? `Reviewing move ${loc}` : `${turnName(engine.player)} to play`;
  const playerRow = (color, {name,rank}, prisoners) => `<div class="player${live&&engine.player===color?' current':''}"><span class="stone ${color===1?'black':'white'}"></span><span class="player-name"><strong>${escape(name)}</strong><small>${remote?`${turnName(color)}${remote.engine?` · ${rank || 'Rank unavailable'}`:''}`:'Local player'}</small></span><span class="captures"><b>${prisoners}</b><small>CAPTURES</small></span>${remote?`<span class="player-clock" data-clock="${color===1?'black':'white'}" role="timer" aria-label="${turnName(color)} clock"><b>—</b><small></small></span>`:''}</div>`;
  const button = (action, glyph, text, enable, extra='') => `<button type="button" class="${extra}" data-action="${action}" title="${text}" aria-label="${text}" ${enable?'':'disabled'}>${icon(glyph)}${extra?' '+text:''}</button>`;
  const soundOn = isSoundEnabled();
  const isGameFinished = Boolean((remote && engine.phase === 'finished') || (!remote && finishedLocal()));
  const canReviewNow = isGameFinished && moves.length >= 4 && [9, 13, 19].includes(w) && w === h;
  const findMatchCard = `<button class="online-call" data-action="online"><span class="online-icon">${icon('globe')}</span><span><strong id="match-cta">Find a match</strong><small>Play on the Online Go Server</small></span>${icon('arrow')}</button>`;
  const localSizePicker = !remote ? `<div class="practice-sizes" role="group" aria-label="Reset practice board size">${[9,13,19].map(n=>`<button type="button" class="practice-size-btn${state.size===n?' active':''}" data-size="${n}" title="Start fresh ${n}×${n} practice board">${n}×${n}</button>`).join('')}</div>` : '';
  sidebar.innerHTML = `${!remote ? findMatchCard : ''}<section class="card match"><div class="match-top"><span class="tag"><i></i>${remote?'ONLINE GO SERVER':'PRACTICE BOARD'}</span><span class="match-top-actions">${localSizePicker}<button type="button" class="icon-link sound-toggle${soundOn?'':' muted'}" data-action="toggle-sound" aria-pressed="${soundOn?'true':'false'}" title="${soundOn?'Mute stone sounds':'Enable stone sounds'}" aria-label="${soundOn?'Mute stone sounds':'Enable stone sounds'}">${icon(soundOn?'volume':'mute')}</button>${remote?`<a class="icon-link" href="${OGS}/game/${remote.id}" target="_blank" rel="noreferrer" aria-label="Open game on OGS">${icon('external')}</a>`:''}</span></div><h2>${escape(heading)}</h2><div class="match-meta">${w} × ${h} <b>·</b> ${escape(engine.rules || 'japanese')} rules <b>·</b> ${engine.komi} komi</div><div class="players">${playerRow(1,black,score.black.prisoners)}${playerRow(2,white,score.white.prisoners)}</div><div class="turn"><span class="stone ${engine.player===2?'white':'black'}"></span> ${escape(status)}${remote&&(!remote.ready||engine.phase==='stone removal')?`<a href="${OGS}/game/${remote.id}" target="_blank" rel="noreferrer">Open on OGS ${icon('external')}</a>`:''}</div>${canReviewNow?`<button type="button" class="button primary" style="width:100%;margin-top:10px" data-action="review-current-game">${icon('layers')} Review this game</button>`:''}</section>
  <section class="card moves"><div class="card-header"><h3>${icon('layers')} Move history</h3><span>${moves.length} ${moves.length===1?'move':'moves'}</span></div><div class="move-list">${moves.length ? moves.slice(-8).map(m=>`<button data-move="${m.number}" class="${m.number===loc?'selected':''}" title="Review move ${m.number}"><span>${m.number}</span><i class="stone ${m.color===2?'white':'black'}"></i><b>${coordinate(m.x,m.y,h)}</b></button>`).join('') : '<p>No moves yet.</p>'}</div><div class="move-controls">${button('first','first','First move',loc>0)}${button('prev','left','Previous move',loc>0)}${button('next','right','Next move',loc<moves.length)}${button('last','last','Latest move',loc<moves.length)}</div></section>
  <div class="actions">${remote?button('resign','flag','Resign',isPlayer()&&remote.ready&&!remote.pending&&engine.phase==='play','button outline'):button('undo','undo','Undo',moves.length>0&&state.review===null,'button outline')}${button('pass','skip','Pass',allow,'button outline')}</div>
  <div class="confirm-toggle-row"><span>Confirm move <small>(prevents misclicks)</small></span><button type="button" class="live-toggle${state.confirmMove?' active':''}" data-action="toggle-confirm-move" aria-pressed="${state.confirmMove?'true':'false'}">${state.confirmMove?'On':'Off'}</button></div>
  <div class="notice" role="status">${escape(state.notice)}</div>
  ${remote ? findMatchCard : ''}`;
  updateMatchPanel();
  renderClocks();
  renderChat();
  syncCurrentGameToHistory(engine, moves);
  scheduleLiveTsumego(engine, moves, loc);
}
function renderChat() {
  const remote=state.online;
  chatPanel.hidden=!remote;
  if(!remote) return;
  if(remote.drawnChat!==remote.chat) {
    const follow=chatLog.scrollHeight-chatLog.scrollTop-chatLog.clientHeight<32;
    chatLog.replaceChildren(...remote.chat.map(message=>{
      const row=document.createElement('div');
      const author=document.createElement('strong'); author.textContent=message.username;
      const body=document.createElement('p'); body.textContent=message.body;
      row.append(author,body);
      return row;
    }));
    if(follow) chatLog.scrollTop=chatLog.scrollHeight;
    remote.drawnChat=remote.chat;
  }
  chatPanel.querySelector('.chat-empty').hidden=remote.chat.length>0;
  const canSend=remote.ready&&remote.authenticated&&remote.socket?.connected&&isPlayer();
  chatDraft.disabled=!canSend;
  chatSend.disabled=!canSend||Boolean(remote.chatPending);
  chatPanel.querySelector('.chat-status').textContent=remote.chatStatus || (!remote.ready?'Waiting for OGS…':!canSend?'Only signed-in players in this game can send messages.':'');
}
function finishChat(remote,pending,status='',sent=false) {
  if(state.online!==remote || remote.chatPending!==pending) return;
  clearTimeout(pending.timer);
  remote.chatPending=null;
  remote.chatStatus=status;
  if(sent&&chatDraft.value.trim()===pending.body) chatDraft.value='';
  renderChat();
}
function sendChat() {
  const remote=state.online;
  if(!remote?.ready||!remote.authenticated||!remote.socket?.connected||!isPlayer()||remote.chatPending) return;
  const payload=makeChatPayload(remote.id,remote.engine.last_official_move?.move_number,chatDraft.value);
  if(!payload) { remote.chatStatus=`Write a message of 1–${maxChatLength} characters.`; renderChat(); return; }
  const pending={body:payload.body};
  remote.chatPending=pending;
  remote.chatStatus='Sending…';
  pending.timer=setTimeout(()=>finishChat(remote,pending,'OGS did not confirm delivery. Check the chat before retrying.'),8000);
  renderChat();
  remote.socket.send('game/chat',payload,(_,error)=>{
    if(error) finishChat(remote,pending,'OGS could not send the message.');
    else finishChat(remote,pending,'',true);
  });
}
function renderClocks() {
  const remote = state.online;
  if(!remote) return;
  const now=Date.now();
  for(const node of sidebar.querySelectorAll('[data-clock]')) {
    const clock=clockDisplay({clock:remote.clock, control:remote.engine?.time_control,
      color:node.dataset.clock, phase:remote.engine?.phase, now, drift:remote.socket?.clock_drift,
      frozenAt:remote.clockFrozenAt, stoppedAt:remote.clockStoppedAt, final:remote.finalClock?.[node.dataset.clock]});
    const [time,detail]=node.children;
    if(time.textContent!==clock.label) time.textContent=clock.label;
    if(detail.textContent!==clock.detail) detail.textContent=clock.detail;
    node.classList.toggle('running',Boolean(clock.running));
  }
}
function save() {
  try {
    localStorage.setItem(LOCAL_GAME_KEY, JSON.stringify({
      id: state.localGameId,
      startedAt: state.localStartedAt,
      size: state.size,
      moves: state.localMoves,
    }));
  } catch {}
}
function notice(text) { state.notice = text; render(); }
function leaveOnline() {
  const remote=state.online;
  state.online=null;
  state.pendingMove=null;
  clearInterval(remote?.clockTimer);
  clearTimeout(remote?.chatPending?.timer);
  chatDraft.value='';
  chatLog.replaceChildren();
  remote?.socket?.disconnect();
  state.review=null; state.notice=''; render();
}
function modal(title, content) {
  document.querySelector('#dialog-body').innerHTML = `<div class="modal-header"><h2>${title}</h2><button class="icon-link" data-action="close" aria-label="Close">${icon('close')}</button></div>${content}`;
  if (!dialog.open) dialog.showModal();
}
function newGame() {
  modal('New practice game', '<p>Choose a board size. Two players take turns on this device.</p><div class="sizes">'+[9,13,19].map(n=>`<button class="button ${state.size===n?'primary':'outline'}" data-size="${n}">${n} × ${n}</button>`).join('')+'</div>');
}
function reviewCurrentGame() {
  if (dialog.open) dialog.close();
  const remote = state.online;
  if (remote?.id) {
    setMode('review');
    void reviewCtrl.reviewOgsGame({ ogsGameId: remote.id });
    return;
  }
  const sgf = buildSgfFromMoves({
    size: state.size,
    komi: local.komi,
    rules: local.rules || 'japanese',
    black: 'Black',
    white: 'White',
    moves: state.localMoves,
  });
  setMode('review');
  void reviewCtrl.reviewOgsGame({ sgf, playerName: 'Black' });
}
function promptPostGameReview() {
  const engine = active();
  const remote = state.online;
  const moves = history(engine);
  const gameId = currentGameId();
  const blackName = remote ? (engine.players?.black?.username || 'Black') : 'Black';
  const whiteName = remote ? (engine.players?.white?.username || 'White') : 'White';
  const saved = gameHistory.get(gameId);
  const tCount = Math.max(liveTsumego.queued.size, saved?.findings?.length || 0);
  const jCount = Math.max(liveTsumego.josekiQueued.size, saved?.josekiFindings?.length || 0);
  const radarParts = [];
  if (tCount) radarParts.push(`${tCount} tsumego`);
  if (jCount) radarParts.push(`${jCount} wiser joseki`);
  const radarLine = radarParts.length
    ? `<p style="margin-top:8px;font-size:13px;color:var(--accent)"><strong>Radar unlocked:</strong> ${radarParts.join(' &amp; ')} captured during this game.</p>`
    : '';
  const outcome = remote?.outcome ? ` · ${escape(remote.outcome)}` : '';
  document.querySelector('#announcement').textContent = 'Game finished. Ready to launch conceptual AI review.';
  modal(
    'Game finished — review now?',
    `<p><strong>${escape(blackName)}</strong> vs <strong>${escape(whiteName)}</strong> · ${moves.length} moves${outcome}.</p>
     <p style="color:var(--muted);font-size:13px">Run a KataGo + AI conceptual review with interactive stay-on-page variations while the game is fresh.</p>
     ${radarLine}
     <div class="match-submit" style="margin-top:14px">
       <button type="button" class="button primary" data-action="review-current-game">${icon('layers')} Start Conceptual Review</button>
       <button type="button" class="button outline" data-action="history-current-game">Radar &amp; History</button>
       <button type="button" class="text-button" data-action="close">Stay on board</button>
     </div>`
  );
}
async function api(path, options) {
  const res = await fetch(path, options);
  if (!res.headers.get('content-type')?.includes('application/json')) throw new Error('The Cloudflare API is not running in this preview.');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Unable to reach OGS.');
  return data;
}
function updateMatchPanel() {
  const busy = ['connecting','searching','canceling','uncertain'].includes(match.phase);
  const cta = document.querySelector('#match-cta');
  if (cta) cta.textContent = match.phase==='found'?'Match found':busy?'Match search':'Find a match';
  const panel = document.querySelector('#matchmaking');
  if (!panel) return;
  const status = panel.querySelector('[role=status]');
  status.textContent = match.message;
  const controls = panel.querySelector('.match-controls');
  const found = panel.querySelector('[data-action="open-match"]');
  controls.hidden = busy || match.phase==='found';
  panel.querySelector('[data-action="cancel-match"]').hidden = !busy || match.phase==='canceling';
  found.hidden = match.phase!=='found';
}
function resetMatch(userId = null) {
  match.watcher?.close();
  Object.assign(match,{phase:'idle', message:'', gameId:null, userId, watcher:null});
  updateMatchPanel();
}
function setMatchUpdate(update) { Object.assign(match,update); updateMatchPanel(); }
const matchKey = id => `gotogether-match-${id}`;
function startMatch(preferences, resume=false) {
  const userId = state.session?.user?.id;
  if(!userId || userId!==match.userId || match.watcher) return;
  setMatchUpdate({phase:'connecting',message:resume?'Checking your OGS search…':'Connecting to OGS…'});
  const remember = value => {
    try {
      if(value) localStorage.setItem(matchKey(userId),JSON.stringify(value));
      else localStorage.removeItem(matchKey(userId));
    } catch { /* storage may be unavailable */ }
  };
  try {
    match.watcher = watchMatch({socket:new GobanSocket('wss://wss.online-go.com',{quiet:true}),
      credentials:()=>api('/api/ogs/socket'), userId, preferences, resume, remember,
      onUpdate(update) {
        if(match.userId!==userId) return;
        if(['found','idle','error'].includes(update.phase)) match.watcher=null;
        setMatchUpdate(update);
        if(update.phase==='found') {
          if(!isCorrespondence(preferences)) {
            document.querySelector('#announcement').textContent='OGS match found. Opening the game.';
            resetMatch(userId);
            openGame(update.gameId);
          } else {
            document.querySelector('#announcement').textContent='OGS match found. Open the match from Active Games.';
            void loadActiveGames({ force: true });
          }
        }
      }});
  } catch { setMatchUpdate({phase:'error',message:'Could not start OGS matchmaking. Try again or use OGS.'}); }
}
async function session() {
  const data = await api('/api/session');
  state.session = data; label.textContent = data.user?.username || 'Connect OGS';
  calls.setAccount(data.user);
  if (data.user?.username) tsumego.syncSessionUser(data.user.username);
  const userId = data.user?.id ?? null;
  if(match.userId!==userId) resetMatch(userId);
  if (userId) {
    void loadActiveGames();
  } else {
    activeGamesUi.games = [];
    activeGamesUi.loadedFor = null;
    activeGamesUi.loading = false;
    activeGamesUi.error = '';
    activeGamesUi.checked = true;
    updateActiveGamesBadge();
    if (state.mode === 'home') renderHome();
  }
  return data;
}
function matchPanel() {
  const options=(map,selected)=>Object.entries(map).map(([value,label])=>`<option value="${value}"${selected===value?' selected':''}>${label}</option>`).join('');
  const rankOptions=Array.from({length:10},(_,i)=>`<option${i===3?' selected':''}>${i}</option>`).join('');
  const clockChoices=Object.entries(matchSpeeds).filter(([speed])=>speed!=='correspondence').flatMap(([speed,label])=>
    Object.entries(matchSystems).map(([system,systemLabel])=>`<label><input type="checkbox" name="clocks" value="${speed}:${system}"${speed==='rapid'&&system==='fischer'?' checked':''}>${label} · ${systemLabel}<small data-clock-preset="${speed}:${system}"></small></label>`)).join('');
  return `<section id="matchmaking" aria-labelledby="match-heading"><h3 id="match-heading">Find a match</h3>
  <form id="find-match" class="match-controls">
    <label>Clock selection <select name="mode"><option value="exact">Exact</option><option value="flexible">Flexible</option><option value="multiple">Multiple</option></select></label>
    <div class="match-fields" data-single-clock>
      <label>Board size <select name="size">${matchSizes.map(n=>`<option value="${n}"${n===19?' selected':''}>${n} × ${n}</option>`).join('')}</select></label>
      <label>Game speed <select name="speed">${options(matchSpeeds,'rapid')}</select></label>
      <label>Time control <select name="system">${options(matchSystems,'fischer')}</select></label>
    </div>
    <div class="match-fields" data-multiple-clocks hidden>
      <fieldset><legend>Board sizes</legend>${matchSizes.map(n=>`<label><input type="checkbox" name="sizes" value="${n}"${n===19?' checked':''}>${n} × ${n}</label>`).join('')}</fieldset>
      <fieldset><legend>Acceptable clocks</legend>${clockChoices}</fieldset>
    </div>
    <p id="match-clock-hint">Keep this tab open. Timed matches open automatically.</p>
    <details><summary>Handicap and opponent rank</summary><div class="match-fields">
      <label>Handicap <select name="handicap"><option value="standard">Standard</option><option value="enabled">Required</option><option value="disabled">Disabled</option></select></label>
      <label>Ranks weaker <select name="lower">${rankOptions}</select></label>
      <label>Ranks stronger <select name="upper">${rankOptions}</select></label>
    </div></details>
    <div class="match-submit"><button class="button primary" type="submit">Find a match</button><button type="button" class="button outline" data-action="friends">Play a friend</button></div>
  </form><p role="status"></p><button class="button outline" data-action="cancel-match" hidden>Cancel search</button><button class="button primary" data-action="open-match" hidden>Open match ${icon('arrow')}</button></section>`;
}
function refreshMatchFields(form) {
  const {mode,speed,system,size}=form.elements;
  const multiple=mode.value==='multiple';
  const correspondence=!multiple&&speed.value==='correspondence';
  form.querySelector('[data-single-clock]').hidden=multiple;
  form.querySelector('[data-multiple-clocks]').hidden=!multiple;
  if(correspondence) system.value='fischer';
  system.options[1].disabled=correspondence;
  for(const option of system.options) {
    const timing=matchClockLabel([Number(size.value)],speed.value,option.value);
    option.textContent=matchSystems[option.value]+(timing?` · ${timing}`:'');
  }
  const sizes=new FormData(form).getAll('sizes').map(Number);
  for(const node of form.querySelectorAll('[data-clock-preset]')) {
    const [pace,control]=node.dataset.clockPreset.split(':');
    node.textContent=matchClockLabel(sizes,pace,control);
  }
  form.querySelector('#match-clock-hint').textContent=correspondence?'Daily game. OGS may match you after you leave this page.':multiple?'Choose the board sizes and clocks you’re willing to play. Keep this tab open.':mode.value==='flexible'?'Accepts either listed clock at this speed. Keep this tab open.':'Keep this tab open. Timed matches open automatically.';
}
async function friendsDialog() {
  modal('OGS friends','<p id="friends-content" role="status">Loading your OGS friends…</p>');
  const target=dialog.querySelector('#friends-content');
  const shown=()=>dialog.open&&target.isConnected;
  try {
    const {user,configured}=await session();
    if(!shown()) return;
    if(!user) {
      target.textContent=configured?'Connect your OGS account to view your friends.':'OGS sign-in has not been configured on this deployment.';
      if(configured) target.insertAdjacentHTML('afterend','<a class="button primary" href="/api/ogs/login">Connect OGS account</a>');
      return;
    }
    const {friends}=await api('/api/ogs/friends');
    if(!shown()||state.session?.user?.id!==user.id) return;
    if(!friends.length) { target.textContent=`OGS returned no friends for ${user.username}. Check that you’re signed in to the right account.`; return; }
    friends.sort((a,b)=>a.username.localeCompare(b.username));
    const list=friends.map(friend=>{
      const rank=ogsRank(friend);
      return `<li><a href="${OGS}/player/${Number(friend.id)}" target="_blank" rel="noreferrer"><strong>${escape(friend.username)}</strong>${rank?`<small>${escape(rank)}</small>`:''}${icon('external')}</a><button class="button outline" data-action="challenge-friend" data-friend-id="${Number(friend.id)}" data-friend-name="${escape(friend.username)}">Challenge</button><button class="button outline" data-action="call-friend" data-friend-id="${Number(friend.id)}" data-friend-name="${escape(friend.username)}">Call</button></li>`;
    }).join('');
    target.textContent=`${friends.length} OGS ${friends.length===1?'friend':'friends'}`;
    target.insertAdjacentHTML('afterend',`<ul class="friends-list" aria-label="OGS friends">${list}</ul>`);
  } catch(error) {
    if(!shown()) return;
    target.textContent=error.message || 'Could not load your friends from OGS.';
    target.insertAdjacentHTML('afterend','<button class="button outline" data-action="friends">Try again</button>');
  }
}
function callDialog(friendId,name) {
  if(!Number.isSafeInteger(friendId)||friendId<=0) return;
  modal('Call a friend',`<p>Call <strong>${escape(name)}</strong> while they’re signed in to GoTogether. Your browser will ask for microphone or camera access. Your friend must accept before media is shared.</p><div class="match-submit"><button class="button primary" data-action="start-call" data-friend-id="${friendId}" data-mode="audio">Audio call</button><button class="button outline" data-action="start-call" data-friend-id="${friendId}" data-mode="video">Video call</button><button class="text-button" data-action="friends">Back to friends</button></div>`);
}
let challengePending=false;
function challengeDialog(friendId, name) {
  if(!Number.isSafeInteger(friendId)||friendId<=0) return;
  modal('Challenge a friend',`<p>Invite <strong>${escape(name)}</strong> to an unranked correspondence game. The clock starts at 3 days, adds 1 day per move, and caps at 7 days.</p>
    <form id="challenge-friend-form" data-friend-id="${friendId}"><label for="challenge-size">Board size</label><div class="inline match-submit"><select id="challenge-size" name="size">${matchSizes.map(n=>`<option value="${n}"${n===19?' selected':''}>${n} × ${n}</option>`).join('')}</select><button class="button primary" type="submit">Send correspondence challenge</button></div><p role="status"></p></form>
    <div class="modal-footer"><button class="text-button" data-action="friends">Back to friends</button><a href="${OGS}/player/${friendId}" target="_blank" rel="noreferrer">Live challenge on OGS ${icon('external')}</a></div>`);
}
async function sendFriendChallenge(form) {
  const status=form.querySelector('[role=status]');
  if(challengePending) { status.textContent='A challenge is already being sent.'; return; }
  const friendId=Number(form.dataset.friendId), size=Number(new FormData(form).get('size'));
  const submit=form.querySelector('button[type=submit]');
  challengePending=true;
  submit.disabled=true;
  status.textContent='Sending challenge to OGS…';
  try {
    await api('/api/ogs/challenge',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({friendId,size})});
    status.textContent='Challenge sent. The game will appear in Online once your friend accepts.';
    submit.textContent='Challenge sent';
    form.querySelector('select').disabled=true;
    document.querySelector('#announcement').textContent='OGS friend challenge sent.';
  } catch(error) {
    status.textContent=error.message;
    submit.disabled=false;
  } finally { challengePending=false; }
}
async function onlineDialog() {
  modal('Play on OGS','<p>Checking the Online Go Server connection…</p>');
  let s, problem='';
  try { s = await session(); } catch (error) { problem = error.message; }
  if (!dialog.open || dialog.querySelector('h2')?.textContent !== 'Play on OGS') return;
  const login = s?.user ? `<p>Connected as <strong>${escape(s.user.username)}</strong>. Open one of your games below or paste its link.</p>` : `<p>Connect your OGS account to play your existing games here. Public games can be viewed without signing in.</p>${s?.configured?'<a class="button primary" href="/api/ogs/login">Connect OGS account</a>':`<p class="muted">${escape(problem || 'OGS sign-in has not been configured on this deployment.')}</p>`}`;
  const gameList = s?.user ? '<div id="ogs-games" class="ogs-games">Loading your games…</div>' : '';
  const matchmaking = s?.user ? matchPanel() : '';
  modal('Play on OGS', `${login}${matchmaking}${gameList}<form id="open-game"><label for="game-id">OGS game link or ID</label><div class="inline"><input id="game-id" name="game" required placeholder="https://online-go.com/game/…"><button class="button primary" type="submit">Open</button></div><small id="game-error" role="status"></small></form><div class="modal-footer"><a href="${OGS}/play" target="_blank" rel="noreferrer">More match options on OGS ${icon('external')}</a>${s?.user?'<button class="text-button" data-action="logout">Disconnect OGS</button>':''}</div>`);
  if (s?.user) {
    refreshMatchFields(document.querySelector('#find-match'));
    updateMatchPanel();
    if(!match.watcher && match.phase==='idle') {
      try {
        const saved=JSON.parse(localStorage.getItem(matchKey(s.user.id)));
        if(saved?.size_speed_options?.length && /^[\da-f-]{36}$/i.test(saved.uuid ?? '')) startMatch(saved,true);
      } catch { /* ignore an invalid saved request */ }
    }
    const target = document.querySelector('#ogs-games');
    try {
      const {games} = await api('/api/ogs/games');
      activeGamesUi.games = Array.isArray(games) ? games : [];
      activeGamesUi.loadedFor = s.user.id;
      activeGamesUi.checked = true;
      updateActiveGamesBadge();
      if (state.mode === 'home') renderHome();
      target.innerHTML = games.length ? games.map(g=>`<button data-game="${Number(g.id)}"><span>${escape(g.name || `Game #${g.id}`)}${g.correspondence?' <small class="ogs-game-tag">Corr</small>':''}${g.isYourTurn?' <small class="ogs-game-tag turn">Your turn</small>':''}</span> ${icon('arrow')}</button>`).join('') : 'No active games.';
    }
    catch(error) { target.textContent = error.message; }
  }
}
function openGame(id, pendingReview = null) {
  dialog.close(); leaveOnline();
  const remote = {id, ready:false, pending:false, clockFrozenAt:null, chat:[], pendingReview}; state.online = remote;
  setMode('play');
  remote.clockTimer=setInterval(renderClocks,250);
  render();
  const socket = remote.socket = new GobanSocket('wss://wss.online-go.com', {quiet:true});
  const prefix = `game/${id}`;
  const live = () => state.online === remote;
  const loading = setTimeout(()=>{if(live()&&!remote.ready){ remote.message='Could not load this game'; render(); }},12000);
  const subscribe = async () => {
    if (!live()) return;
    let jwt = '';
    if (state.session?.user) {
      try { jwt = (await api('/api/ogs/socket')).jwt; } catch(error) { if(live()) state.notice = error.message; }
    }
    if (!live() || !socket.connected) return;
    remote.authenticated = Boolean(jwt);
    socket.authenticate({jwt, client:'GoTogether',client_version:'0.1.0'});
    socket.send('game/connect',{game_id:id,chat:true});
  };
  socket.on('connect', subscribe);
  const reload = () => { if(live()&&socket.connected) socket.send('game/connect',{game_id:id,chat:true}); };
  socket.on('disconnect',()=>{
    if(!live()) return;
    remote.clockFrozenAt??=Date.now(); remote.ready=false; remote.pending=false; remote.message='Reconnecting to OGS…';
    if(remote.chatPending) finishChat(remote,remote.chatPending,'Connection lost. Check the chat before retrying.');
    render();
  });
  socket.on(`${prefix}/reset-chats`,()=>{if(live()){remote.chat=[];renderChat();}});
  socket.on(`${prefix}/chat`,event=>{
    if(!live()) return;
    const message=chatMessage(event);
    const next=addChatMessage(remote.chat,message);
    if(next===remote.chat) return;
    remote.chat=next;
    if(remote.chatPending?.body===message.body && Number(state.session?.user?.id)===message.playerId) finishChat(remote,remote.chatPending,'',true);
    else renderChat();
  });
  socket.on(`${prefix}/chat/remove`,event=>{
    if(live()&&Array.isArray(event?.chat_ids)) {
      remote.chat=remote.chat.filter(message=>!event.chat_ids.includes(message.id));
      renderChat();
    }
  });
  socket.on(`${prefix}/gamedata`,data=>{
    if(!live()) return;
    try {
      const wasLoaded = Boolean(remote.hadData);
      const prevPhase = remote.engine?.phase;
      const prevMoves = remote.hadData && remote.engine ? history(remote.engine).length : null;
      const prevScore = remote.hadData && remote.engine ? remote.engine.computeScore(true) : null;
      remote.engine=onlinePosition(data); remote.engine.setLastOfficialMove(); remote.ready=true; remote.pending=false;
      if (data.outcome) remote.outcome = String(data.outcome);
      const nextMoves = history(remote.engine);
      if (prevMoves !== null && nextMoves.length > prevMoves) {
        const latest = nextMoves[nextMoves.length - 1];
        if (latest && latest.x >= 0 && latest.y >= 0) {
          const nextScore = remote.engine.computeScore(true);
          const captured = prevScore ? Math.max(0, (nextScore.black.prisoners - prevScore.black.prisoners) + (nextScore.white.prisoners - prevScore.white.prisoners)) : 0;
          playStoneSound('move', { captured });
        }
      }
      remote.hadData = true;
      if(data.clock) { remote.clock=data.clock; remote.clockFrozenAt=null; }
      remote.finalClock=data.final_clock;
      const pr = remote.pendingReview;
      remote.pendingReview = null;
      if (pr && pr.moveNum !== null && pr.moveNum !== undefined) {
        state.review = pr.moveNum >= nextMoves.length ? null : Math.max(0, pr.moveNum);
        if (pr.highlightProblemId) {
          const saved = gameHistory.get(`ogs:${remote.id}`);
          const finding = (saved?.findings || []).find(f => f.problem_id === pr.highlightProblemId);
          if (finding) liveTsumego.matches = [finding];
          liveTsumego.highlightId = pr.highlightProblemId;
          liveTsumego.highlightJosekiId = null;
        }
        if (pr.highlightJosekiId) {
          const saved = gameHistory.get(`ogs:${remote.id}`);
          const jFinding = (saved?.josekiFindings || []).find(f => f.id === pr.highlightJosekiId);
          if (jFinding) liveTsumego.josekiFindings = [jFinding];
          liveTsumego.highlightJosekiId = pr.highlightJosekiId;
          liveTsumego.highlightId = null;
        }
      } else {
        state.review = null;
      }
      clearTimeout(loading); render();
      if (wasLoaded && shouldPromptPostGameReview({
        gameId: `ogs:${remote.id}`,
        wasFinished: prevPhase === 'finished',
        isFinished: remote.engine.phase === 'finished',
        moveCount: nextMoves.length,
        promptedIds: promptedReviews,
      })) {
        promptedReviews.add(`ogs:${remote.id}`);
        promptPostGameReview();
      }
    } catch { remote.message='This OGS game could not be displayed'; render(); }
  });
  socket.on(`${prefix}/clock`,clock=>{
    if(!live()||!clock) return;
    remote.clock=clock; remote.clockFrozenAt=null; renderClocks();
  });
  socket.on(`${prefix}/move`,data=>{
    if(!live()||!remote.engine) return;
    try {
      const engine=remote.engine;
      if(data.move_number<=engine.last_official_move.move_number) return;
      if(data.move_number!==engine.last_official_move.move_number+1) { reload(); return; }
      engine.jumpToLastOfficialMove();
      const m=engine.decodeMoves(data.move)[0];
      const before=engine.computeScore(true);
      engine.place(m.x,m.y,false,false,true,true,true); engine.setLastOfficialMove(); remote.pending=false; state.notice='';
      if(m.x>=0 && m.y>=0) {
        const after=engine.computeScore(true);
        const captured=Math.max(0,(after.black.prisoners-before.black.prisoners)+(after.white.prisoners-before.white.prisoners));
        playStoneSound('move',{captured});
      }
      render();
    } catch { reload(); }
  });
  socket.on(`${prefix}/phase`,phase=>{
    if(!live()||!remote.engine) return;
    const wasFinished = remote.engine.phase === 'finished';
    if(phase==='play') remote.clockStoppedAt=undefined;
    else if(remote.engine.phase==='play') remote.clockStoppedAt=Date.now()-socket.clock_drift;
    remote.engine.phase=phase; remote.pending=false; render();
    if (shouldPromptPostGameReview({
      gameId: `ogs:${remote.id}`,
      wasFinished,
      isFinished: phase === 'finished',
      moveCount: history(remote.engine).length,
      promptedIds: promptedReviews,
    })) {
      promptedReviews.add(`ogs:${remote.id}`);
      promptPostGameReview();
    }
  });
  socket.on(`${prefix}/undo_accepted`,reload);
  socket.on(`${prefix}/error`,error=>{if(live()){remote.pending=false;notice(typeof error==='string'?error:'OGS rejected the request.');}});
}
function submit(x,y) {
  if(!canMove()) return;
  state.pendingMove = null;
  if(!state.online) {
    try {
      const wasFinished = finishedLocal();
      const before=local.computeScore(true);
      play(local,x,y);
      state.localMoves.push([x,y]);
      if(x>=0 && y>=0) {
        const after=local.computeScore(true);
        const captured=Math.max(0,(after.black.prisoners-before.black.prisoners)+(after.white.prisoners-before.white.prisoners));
        playStoneSound('move',{captured});
      }
      save(); notice('');
      if (shouldPromptPostGameReview({
        gameId: state.localGameId,
        wasFinished,
        isFinished: finishedLocal(),
        moveCount: state.localMoves.length,
        promptedIds: promptedReviews,
      })) {
        promptedReviews.add(state.localGameId);
        promptPostGameReview();
      }
    }
    catch(error) { notice('That intersection is not a legal move.'); }
    return;
  }
  const remote=state.online;
  // OGS is authoritative; don't change the displayed position until its move event arrives.
  if(x>=0 && remote.engine.board[y][x]) return;
  sendMove(remote,'game/move',{move:pack(x,y)});
}
function sendMove(remote, command, fields={}) {
  if(!remote.authenticated||!remote.socket.connected) { notice('Connect your OGS account before sending a move.'); return; }
  const pending = Symbol(command);
  remote.pending=pending; notice('Sending to OGS…');
  const stillPending = () => state.online===remote && remote.pending===pending;
  const timer=setTimeout(()=>{
    if(!stillPending()) return;
    remote.pending=false;
    remote.ready=false;
    notice('No confirmation yet. Check the game on OGS before trying again.');
    if(remote.socket.connected) remote.socket.send('game/connect',{game_id:remote.id,chat:true});
  },8000);
  remote.socket.send(command,{game_id:remote.id,...fields},(_,error)=>{
    if(error && stillPending()) { clearTimeout(timer); remote.pending=false; notice(error.message || 'OGS rejected the request.'); }
  });
}
function handleBoardPoint(x, y) {
  if (!canMove()) return;
  const decision = resolveBoardTap({
    enabled: state.confirmMove,
    pendingMove: state.pendingMove,
    xy: [x, y],
  });
  if (decision.action === 'submit') {
    submit(x, y);
    return;
  }
  if (decision.action === 'stage') {
    const engine = active();
    if (engine.board[y]?.[x]) return;
    state.pendingMove = [x, y];
    state.notice = '';
    render();
  }
}
function review(n) { state.pendingMove = null; const max=history(active()).length; state.review=n>=max?null:Math.max(0,n); render(); }
app.addEventListener('change',e=>{
  if(e.target.form?.id==='find-match' && ['mode','speed','size','sizes'].includes(e.target.name)) refreshMatchFields(e.target.form);
});
app.addEventListener('submit',e=>{
  if(e.target.id==='send-chat') { e.preventDefault(); sendChat(); return; }
  if(e.target.id==='challenge-friend-form') { e.preventDefault(); sendFriendChallenge(e.target); return; }
  if(e.target.id==='find-match') {
    e.preventDefault();
    const form=new FormData(e.target);
    const mode=form.get('mode'), speed=form.get('speed'), system=form.get('system');
    const multiple=mode==='multiple';
    const sizes=(multiple?form.getAll('sizes'):[form.get('size')]).map(Number);
    const clocks=multiple?form.getAll('clocks').map(value=>{
      const [speed,system]=value.split(':');
      return {speed,system};
    }):[{speed,system}];
    if(mode==='flexible' && speed!=='correspondence') clocks.push({speed,system:system==='fischer'?'byoyomi':'fischer'});
    try {
      if(!globalThis.crypto?.randomUUID) throw new Error('Matchmaking needs a secure preview URL.');
      startMatch(matchPreferences({sizes,clocks,lower:Number(form.get('lower')),upper:Number(form.get('upper')),handicap:form.get('handicap')},crypto.randomUUID()));
    } catch(error) { setMatchUpdate({phase:'error',message:error.message}); }
    return;
  }
  if(e.target.id!=='open-game' && e.target.id!=='home-open-game') return;
  e.preventDefault(); const value=new FormData(e.target).get('game').trim();
  const id=Number(value.match(/^(?:https:\/\/(?:www\.)?online-go\.com\/game\/)?([1-9]\d{0,11})(?:\/?(?:[?#].*)?)$/)?.[1]);
  const errEl = e.target.id === 'home-open-game' ? document.querySelector('#home-game-error') : document.querySelector('#game-error');
  if(id) { if (errEl) errEl.textContent = ''; openGame(id); }
  else if (errEl) errEl.textContent='Enter a numeric game ID or an online-go.com/game link.';
});
app.addEventListener('click',async e=>{
  const brandLink = e.target.closest('a.brand[data-action="home"]');
  if (brandLink) {
    e.preventDefault();
    setMode('home');
    if (state.session?.user) void loadActiveGames({ force: true });
    return;
  }
  const el=e.target.closest('button'); if(!el) return;
  if(el.dataset.homeFilter) {
    activeGamesUi.filter = el.dataset.homeFilter;
    renderHome();
    return;
  }
  if(el.dataset.point && el.getAttribute('aria-disabled')!=='true') {
    const p=el.dataset.point; handleBoardPoint(...p.split(',').map(Number));
    if(e.detail===0) board.querySelector(`[data-point="${p}"]`)?.focus();
  }
  if(el.dataset.move) review(Number(el.dataset.move));
  if(el.dataset.game) openGame(Number(el.dataset.game));
  if(el.dataset.size) {
    dialog.close();
    leaveOnline();
    state.size=Number(el.dataset.size);
    state.localMoves=[];
    state.localGameId=newLocalGameId();
    state.localStartedAt=Date.now();
    local=localPosition(state.size);
    save();
    render();
    return;
  }
  if(el.dataset.histFilter) {
    historyUi.filter = el.dataset.histFilter;
    historyUi.scanStatus = '';
    renderHistory();
    return;
  }
  if(el.dataset.histSelect) {
    historyUi.selectedId = el.dataset.histSelect;
    historyUi.scanStatus = '';
    renderHistory();
    return;
  }
  if(el.dataset.histOpen) {
    openHistoricalGame(el.dataset.histOpen);
    return;
  }
  if(el.dataset.histScan) {
    scanHistoricalGame(el.dataset.histScan);
    return;
  }
  if(el.dataset.histReview) {
    const game = gameHistory.get(el.dataset.histReview);
    if (game?.source === 'ogs' && game.ogsId) {
      setMode('review');
      void reviewCtrl.reviewOgsGame({ ogsGameId: game.ogsId });
    } else if (game && (game.moves?.length || 0) >= 4) {
      const sgf = buildSgfFromMoves(game);
      setMode('review');
      void reviewCtrl.reviewOgsGame({ sgf, playerName: game.black || 'Black' });
    }
    return;
  }
  if(el.dataset.histDelete) {
    const id = el.dataset.histDelete;
    gameHistory.remove(id);
    if (historyUi.selectedId === id) historyUi.selectedId = null;
    historyUi.scanStatus = '';
    updateHistoryBadge();
    renderHistory();
    return;
  }
  if(el.dataset.histViewMove) {
    openHistoricalGame(el.dataset.histViewMove, {
      moveNum: Number(el.dataset.histMove),
      highlightProblemId: Number(el.dataset.histPid) || null,
    });
    return;
  }
  if(el.dataset.histPractice) {
    const game = gameHistory.get(el.dataset.histPractice);
    const pid = Number(el.dataset.histPid);
    const finding = (game?.findings || []).find(f => f.problem_id === pid);
    if (finding) openMatchedTsumego(finding, { from: 'history' });
    return;
  }
  if(el.dataset.histJosekiMove) {
    openHistoricalGame(el.dataset.histJosekiMove, {
      moveNum: Number(el.dataset.histMove),
      highlightJosekiId: el.dataset.histJid || null,
    });
    return;
  }
  if(el.dataset.histJosekiOpen) {
    const game = gameHistory.get(el.dataset.histJosekiOpen);
    const jid = el.dataset.histJid;
    const jFinding = (game?.josekiFindings || []).find(f => f.id === jid);
    if (jFinding) openMatchedJoseki(jFinding, { from: 'history' });
    return;
  }
  if(el.dataset.liveHighlight) {
    const pid = Number(el.dataset.liveHighlight);
    liveTsumego.highlightId = liveTsumego.highlightId === pid ? null : pid;
    if (liveTsumego.highlightId !== null) liveTsumego.highlightJosekiId = null;
    render();
    return;
  }
  if(el.dataset.liveDismiss) {
    const pid = Number(el.dataset.liveDismiss);
    liveTsumego.dismissed.add(pid);
    if (liveTsumego.highlightId === pid) { liveTsumego.highlightId = null; render(); }
    else renderLiveTsumego();
    return;
  }
  if(el.dataset.livePractice) {
    const pid = Number(el.dataset.livePractice);
    const { items } = visibleLiveMatches();
    const item = items.find(m => m.problem_id === pid);
    if (item) openMatchedTsumego(item, { from: 'play' });
    return;
  }
  if(el.dataset.liveJosekiHighlight) {
    const jid = el.dataset.liveJosekiHighlight;
    liveTsumego.highlightJosekiId = liveTsumego.highlightJosekiId === jid ? null : jid;
    if (liveTsumego.highlightJosekiId !== null) liveTsumego.highlightId = null;
    render();
    return;
  }
  if(el.dataset.liveJosekiDismiss) {
    const jid = el.dataset.liveJosekiDismiss;
    liveTsumego.josekiDismissed.add(jid);
    if (liveTsumego.highlightJosekiId === jid) { liveTsumego.highlightJosekiId = null; render(); }
    else renderLiveTsumego();
    return;
  }
  if(el.dataset.liveJosekiOpen) {
    const jid = el.dataset.liveJosekiOpen;
    const loc = state.review ?? history(active()).length;
    const jFinding = visibleLiveJoseki(loc).find(f => f.id === jid);
    if (jFinding) openMatchedJoseki(jFinding, { from: 'play' });
    return;
  }
  const max=history(active()).length, n=state.review??max;
  switch(el.dataset.action) {
    case 'toggle-sound': {
      const next = setSoundEnabled(!isSoundEnabled());
      if (next) playStoneSound('move', { enabled: true });
      render();
      break;
    }
    case 'toggle-confirm-move':
      state.confirmMove = saveConfirmMovePref(!state.confirmMove);
      if (!state.confirmMove) state.pendingMove = null;
      render();
      break;
    case 'confirm-move':
      if (state.pendingMove) {
        const [px, py] = state.pendingMove;
        submit(px, py);
      }
      break;
    case 'cancel-move':
      state.pendingMove = null;
      render();
      break;
    case 'toggle-live-tsumego':
      liveTsumego.enabled = !liveTsumego.enabled;
      try { localStorage.setItem(LIVE_TSUMEGO_KEY, liveTsumego.enabled ? 'on' : 'off'); } catch {}
      liveTsumego.lastKey = '';
      liveTsumego.josekiLastKey = '';
      if (!liveTsumego.enabled) {
        liveTsumego.matches = [];
        liveTsumego.highlightId = null;
        liveTsumego.loading = false;
        liveTsumego.josekiFindings = [];
        liveTsumego.highlightJosekiId = null;
        liveTsumego.josekiLoading = false;
      }
      render();
      break;
    case 'home':
      setMode('home');
      if (state.session?.user) void loadActiveGames({ force: true });
      break;
    case 'refresh-active-games':
      void loadActiveGames({ force: true });
      break;
    case 'local': setMode('play'); leaveOnline(); setMode('play'); break;
    case 'online': onlineDialog(); break;
    case 'friends': friendsDialog(); break;
    case 'history':
      if (el.dataset.historyFocus) historyUi.selectedId = el.dataset.historyFocus;
      historyUi.scanStatus = '';
      setMode('history');
      break;
    case 'open-ogs-scanner':
      setMode('tsumego');
      void tsumego.openOgsScanner();
      break;
    case 'tsumego': setMode('tsumego'); break;
    case 'daily-tsumego':
      setMode('tsumego');
      void tsumego.openDaily();
      break;
    case 'joseki': setMode('joseki'); break;
    case 'review': setMode('review'); break;
    case 'review-current-game': reviewCurrentGame(); break;
    case 'history-current-game':
      if (dialog.open) dialog.close();
      historyUi.selectedId = currentGameId();
      historyUi.scanStatus = '';
      setMode('history');
      break;
    case 'call-friend': callDialog(Number(el.dataset.friendId),el.dataset.friendName); break;
    case 'start-call': dialog.close(); void calls.start(Number(el.dataset.friendId),el.dataset.mode); break;
    case 'challenge-friend': challengeDialog(Number(el.dataset.friendId),el.dataset.friendName); break;
    case 'cancel-match': match.watcher?.cancel(); break;
    case 'open-match':
      if(match.phase==='found' && match.gameId) {
        const id=match.gameId;
        resetMatch(match.userId);
        openGame(id);
      }
      break;
    case 'close': dialog.close(); break;
    case 'install-app':
      if (deferredInstallPrompt) {
        const promptEvent = deferredInstallPrompt;
        deferredInstallPrompt = null;
        if (state.mode === 'home') renderHome();
        try {
          await promptEvent.prompt();
          await promptEvent.userChoice;
        } catch { /* ignore canceled prompt */ }
      }
      break;
    case 'new': newGame(); break;
    case 'first': review(0); break;
    case 'prev': review(n-1); break;
    case 'next': review(n+1); break;
    case 'last': review(max); break;
    case 'undo': state.pendingMove = null; state.localMoves.pop(); local=localPosition(state.size,state.localMoves);save();notice(''); break;
    case 'pass': submit(-1,-1); break;
    case 'resign': if(state.online&&isPlayer()&&confirm('Resign this OGS game?')) sendMove(state.online,'game/resign'); break;
    case 'logout': try { await calls.hangUp(); await api('/api/ogs/logout',{method:'POST'});calls.setAccount(null);state.session=null;resetMatch();label.textContent='Connect OGS';activeGamesUi.games=[];activeGamesUi.loadedFor=null;activeGamesUi.checked=true;updateActiveGamesBadge();leaveOnline();if(state.mode==='home') renderHome();onlineDialog(); } catch(error) { modal('Play on OGS',`<p>${escape(error.message)}</p>`); } break;
  }
});
board.addEventListener('keydown',e=>{
  const pt=e.target.dataset.point, dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
  if(!pt||!dir) return; e.preventDefault();
  const [x,y]=pt.split(',').map(Number); const next=board.querySelector(`[data-point="${x+dir[0]},${y+dir[1]}"]`);
  if(next){e.target.tabIndex=-1;next.tabIndex=0;next.focus();}
});
document.addEventListener('keydown', e => {
  if (state.mode !== 'play' || !state.pendingMove || dialog.open) return;
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target?.tagName)) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    state.pendingMove = null;
    render();
  } else if (e.key === 'Enter' && !e.target?.closest('button')) {
    e.preventDefault();
    const [px, py] = state.pendingMove;
    submit(px, py);
  }
});
render();
setMode('home');
updateHistoryBadge();
session().catch(()=>{
  activeGamesUi.checked = true;
  if (state.mode === 'home') renderHome();
});
const authStatus = new URLSearchParams(location.search).get('ogs');
if(authStatus) {
  historyReplace();
  const messages = new Map([
    ['not-configured','This Worker is missing its OGS settings. Check the deployed Worker secrets.'],
    ['state-mismatch','The sign-in attempt expired or its cookie was missing. Start again from this site in the same tab.'],
    ['access-denied','OGS sign-in was canceled or access was denied. Try again if you want to connect.'],
    ['authorize-rejected','OGS did not authorize this request. Verify the application type and exact redirect URI.'],
    ['client-rejected','OGS rejected the client credentials. Check that the deployed client ID and client secret are a matching pair.'],
    ['grant-rejected','OGS rejected the authorization code. Start a fresh sign-in and verify the exact redirect URI.'],
    ['token-unreachable','The Worker did not get an HTTP response from the OGS token endpoint. Try again shortly.'],
    ['token-timeout','The OGS token exchange took too long. Start a fresh sign-in to retry.'],
    ['token-redirected','The OGS token endpoint sent an unexpected redirect. GoTogether did not forward your credentials.'],
    ['token-rejected','OGS did not issue an access token. Check that the app uses the authorization code grant.'],
    ['profile-forbidden','OGS issued an access token but refused to let it read your profile.'],
    ['profile-unavailable','OGS issued an access token, but the Worker could not read your OGS profile.']
  ]);
  if (authStatus !== 'connected') {
    onlineDialog().then(()=>{
      const error = dialog.querySelector('#game-error');
      if(dialog.open && error) error.textContent=messages.get(authStatus) || 'OGS sign-in could not be completed. Please try again.';
    });
  }
}
function historyReplace() { window.history.replaceState(null,'',location.pathname); }
