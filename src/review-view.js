// GoTogether Interactive Conceptual Game Review View
// Stay-on-page split layout: sticky interactive Kaya variation board on the left,
// scrollable conceptual teachable moments with inline variation triggers on the right.
import { TsumegoBoard } from './tsumego-board.js';
import { playStoneSound, isSoundEnabled } from './sound.js';
import { parseSgfGame } from './katago-bridge.js';
import { createVariationPlayer } from './review-engine.js';

const escape = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const TAG_LABELS = {
  LIFE_AND_DEATH: 'Life & Death',
  MISSED_KILL: 'Missed Kill',
  TACTICAL_CAPTURE_LOSS: 'Tactical Capture',
  MISSED_TACTICAL_CAPTURE: 'Missed Capture',
  OVER_RESPONDED_TENUKI_AVAILABLE: 'Over-Responded',
  PREMATURE_TENUKI: 'Premature Tenuki',
  DIRECTION_OF_PLAY: 'Direction of Play',
  GOTE_MISTAKE: 'Gote Mistake',
  JOSEKI_DEVIATION: 'Joseki Deviation',
  TSUMEGO_PATTERN: 'Tsumego Pattern',
  LOCAL_SHAPE_EFFICIENCY: 'Shape & Efficiency',
  WHOLE_BOARD_TIMING: 'Whole-Board Timing',
};

function formatTag(tag) {
  return TAG_LABELS[tag] || String(tag || '').replace(/_/g, ' ');
}

function synthesizeMomentCopy(m) {
  if (m.coaching) return m.coaching;
  const topLoss = (m.ownershipClusters || []).find(c => c.kind === 'loss');
  const mover = m.mover || 'Black';
  const opp = mover === 'Black' ? 'White' : 'Black';
  const refCaps = (m.played?.refutationCaptures?.[mover === 'Black' ? 'B' : 'W'] || []);
  const bestCaps = (m.best?.captures?.[mover === 'Black' ? 'W' : 'B'] || []);

  const title = topLoss?.statusFlip === 'MOVER_GROUP_DIED'
    ? `Save Your ${topLoss.region} Group`
    : m.conceptTags?.includes('OVER_RESPONDED_TENUKI_AVAILABLE')
      ? `Tenuki Instead of Answering in ${m.played?.region}`
      : m.conceptTags?.includes('DIRECTION_OF_PLAY')
        ? `Bigger Point in the ${m.best?.region}`
        : `Wiser Shape at ${m.best?.gtp} (${m.best?.region})`;

  let whatHappened = `${mover} played ${m.played?.gtp} (${m.played?.region}), losing ${m.scoreLoss} pts.`;
  if (topLoss) {
    whatHappened += ` ${opp}’s refutation (${(m.played?.refutationPv || []).slice(0, 4).join(' → ')}) creates a ${topLoss.pointSwing}-pt swing in the ${topLoss.region}`;
    if (topLoss.statusFlip === 'MOVER_GROUP_DIED') whatHappened += `, flipping your group dead`;
    whatHappened += '.';
  }
  if (refCaps.length) {
    whatHappened += ` Captures ${refCaps.join(', ')}.`;
  }

  let wiserWhy = `Playing ${m.best?.gtp} (${m.best?.region}) keeps ${m.best?.scoreAfter >= 0 ? '+' : ''}${m.best?.scoreAfter} pts`;
  if (bestCaps.length) wiserWhy += ` and captures ${bestCaps.join(', ')}`;
  wiserWhy += `. Best continuation: ${(m.best?.pv || []).slice(0, 5).join(' → ')}.`;

  return {
    title,
    whatHappened,
    wiserWhy,
    takeaway: `Step through both lines on the left and try your own moves from Move ${m.moveNum}.`,
  };
}

export function createReviewController({ mountEl, getSession = () => null } = {}) {
  const state = {
    mounted: false,
    active: false,
    loading: false,
    generating: false,
    generatingGameId: null,
    generateError: '',
    recentGames: [],
    recentLoadedFor: '',
    apiStatus: null, // { katagoConfigured, llmConfigured, model }
    error: '',
    report: null,
    game: null,
    players: new Map(), // moveNum -> VariationPlayer (preserves custom branches while reading!)
    selectedIdx: 0,
    fullBoard: false,
    showHeatmap: true,
    showNextHint: true,
    statusNote: '',
    whatIfLoading: false,
    whatIfError: '',
    whatIfResult: null,
    whatIfQuestion: '',
    autoTimer: null,
    board: null,
    canvasEl: null,
  };

  async function refreshApiStatus() {
    try {
      const res = await fetch('/api/review/status');
      if (res.ok) {
        state.apiStatus = await res.json();
        if (state.mounted) renderShell();
      }
    } catch { /* ignore */ }
  }

  async function refreshRecentOgsGames() {
    const user = getSession()?.user;
    if (!user?.id) return;
    const key = String(user.id);
    if (state.recentLoadedFor === key) return;
    state.recentLoadedFor = key;
    try {
      const res = await fetch(`/api/ogs/history?player_id=${encodeURIComponent(key)}&limit=6`);
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.games)) {
        state.recentGames = data.games;
        if (state.mounted && state.active) renderShell();
      }
    } catch { /* ignore */ }
  }

  async function runLiveReview({ ogsGameId = null, sgf = '', playerName = '' } = {}) {
    stopAutoPlay();
    state.generating = true;
    state.generatingGameId = ogsGameId || null;
    state.generateError = '';
    state.whatIfResult = null;
    state.whatIfError = '';
    renderShell();
    try {
      const res = await fetch('/api/review', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ogsGameId: ogsGameId || undefined,
          sgf: sgf || undefined,
          playerName: playerName || getSession()?.user?.username || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Review request failed (${res.status}).`);
      state.generating = false;
      state.generatingGameId = null;
      loadReportData(data);
    } catch (err) {
      state.generating = false;
      state.generatingGameId = null;
      state.generateError = err?.message || 'Could not generate review.';
      renderShell();
    }
  }

  async function askCoachAboutVariation() {
    const moment = currentMoment();
    const player = getPlayer(moment);
    if (!moment || !player || !state.report?.sgf) return;
    const view = player.getRenderState();
    const varMoves = view.moves.slice(0, Math.max(1, view.step));
    if (!varMoves.length) return;

    state.whatIfLoading = true;
    state.whatIfError = '';
    state.whatIfResult = null;
    renderStageOnly();
    try {
      const res = await fetch('/api/review/whatif', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sgf: state.report.sgf,
          moveNum: moment.moveNum,
          variationMoves: varMoves,
          question: state.whatIfQuestion || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Coach request failed (${res.status}).`);
      state.whatIfLoading = false;
      state.whatIfResult = data;
      renderStageOnly();
    } catch (err) {
      state.whatIfLoading = false;
      state.whatIfError = err?.message || 'Could not evaluate this variation.';
      renderStageOnly();
    }
  }

  function stopAutoPlay() {
    if (state.autoTimer) {
      clearInterval(state.autoTimer);
      state.autoTimer = null;
    }
  }

  function currentMoment() {
    return state.report?.moments?.[state.selectedIdx] || null;
  }

  function getPlayer(moment) {
    if (!moment || !state.game) return null;
    if (!state.players.has(moment.moveNum)) {
      state.players.set(moment.moveNum, createVariationPlayer({
        game: state.game,
        moment,
        initialBranchId: 'best',
      }));
    }
    return state.players.get(moment.moveNum);
  }

  function loadReportData(data) {
    stopAutoPlay();
    if (!data || !Array.isArray(data.moments) || !data.moments.length || typeof data.sgf !== 'string') {
      throw new Error('Review JSON must include game SGF and at least one analyzed moment.');
    }
    state.report = data;
    state.game = parseSgfGame(data.sgf);
    state.players.clear();
    state.selectedIdx = 0;
    state.statusNote = '';
    state.error = '';
    renderShell();
  }

  async function loadSampleReview() {
    state.loading = true;
    state.error = '';
    renderShell();
    try {
      const res = await fetch('/data/sample-review.json');
      if (!res.ok) throw new Error(`Could not load sample review (${res.status}).`);
      const data = await res.json();
      state.loading = false;
      loadReportData(data);
    } catch (err) {
      state.loading = false;
      state.error = err?.message || 'Could not load conceptual review.';
      renderShell();
    }
  }

  function selectMomentAndBranch(idx, branchId = null, { startAtStep = 0, note = '' } = {}) {
    stopAutoPlay();
    if (!state.report?.moments?.[idx]) return;
    state.selectedIdx = idx;
    const moment = state.report.moments[idx];
    const player = getPlayer(moment);
    if (player && branchId) {
      if (branchId === 'explore') {
        player.selectBranch('best', { startAtStep: 0 });
      } else {
        player.selectBranch(branchId, { startAtStep });
      }
    } else if (player && startAtStep !== null) {
      player.jumpTo(startAtStep);
    }
    state.statusNote = note || '';
    state.whatIfResult = null;
    state.whatIfError = '';
    updateActiveCardHighlight();
    renderStageOnly();
  }

  function handleBoardClick(gx, gy) {
    stopAutoPlay();
    const moment = currentMoment();
    const player = getPlayer(moment);
    if (!player) return;
    const res = player.playMove(gx, gy);
    if (!res.ok) {
      state.statusNote = res.reason || 'Illegal intersection.';
      renderStageOnly();
      return;
    }
    if (isSoundEnabled()) playStoneSound('move', { captured: res.captured || 0 });
    if (res.branched) {
      state.statusNote = `Exploring your variation (${res.gtp}). Keep clicking to play out lines, or switch back to any engine branch.`;
    } else {
      const view = player.getRenderState({ fullBoard: state.fullBoard, showHeatmap: state.showHeatmap, showNextHint: state.showNextHint });
      state.statusNote = `Step ${res.step}/${view.totalSteps}: ${res.gtp} (${view.meta.shortLabel}).`;
    }
    renderStageOnly();
  }

  function toggleAutoPlay() {
    if (state.autoTimer) {
      stopAutoPlay();
      renderStageOnly();
      return;
    }
    const moment = currentMoment();
    const player = getPlayer(moment);
    if (!player) return;
    const cur = player.getRenderState();
    if (cur.step >= cur.totalSteps) player.first();
    state.autoTimer = setInterval(() => {
      if (!state.active) { stopAutoPlay(); return; }
      const p = getPlayer(currentMoment());
      if (!p) { stopAutoPlay(); return; }
      const snap = p.getRenderState();
      if (snap.step >= snap.totalSteps) {
        stopAutoPlay();
        renderStageOnly();
        return;
      }
      p.next();
      if (isSoundEnabled()) playStoneSound('move');
      renderStageOnly();
    }, 680);
    renderStageOnly();
  }

  function updateActiveCardHighlight() {
    const narrative = mountEl.querySelector('#rev-narrative-slot');
    if (!narrative) return;
    const moment = currentMoment();
    const player = getPlayer(moment);
    const activeBranch = player?.getRenderState().activeBranchId || '';
    narrative.querySelectorAll('.rev-moment-card').forEach((card, i) => {
      card.classList.toggle('active', i === state.selectedIdx);
    });
    narrative.querySelectorAll('[data-rev-jump]').forEach((btn) => {
      const isThis = Number(btn.dataset.revMoment) === state.selectedIdx && btn.dataset.revBranch === activeBranch;
      btn.classList.toggle('active', isThis);
    });
  }

  function renderStageOnly() {
    const slot = mountEl.querySelector('#rev-stage-slot');
    const moment = currentMoment();
    const player = getPlayer(moment);
    if (!slot || !moment || !player) return;

    const view = player.getRenderState({
      fullBoard: state.fullBoard,
      showHeatmap: state.showHeatmap,
      showNextHint: state.showNextHint,
    });
    const toPlayLabel = view.nextColor === 2 ? 'White' : 'Black';
    const isCustom = view.activeBranchId === 'custom';
    const capText = (view.captures.B || view.captures.W)
      ? ` · Captures: B ${view.captures.B} / W ${view.captures.W}`
      : '';

    slot.innerHTML = `
      <div class="card tsu-problem-head">
        <div>
          <h2>
            <span class="stone ${view.nextColor === 2 ? 'white' : 'black'}" style="width:18px;height:18px"></span>
            Move ${moment.moveNum} · ${escape(view.meta.shortLabel)}
          </h2>
          <div class="tsu-item-meta" style="margin-top:4px">
            <span class="tsu-badge ${isCustom ? 'tsu-badge-live' : view.meta.kind === 'best' ? 'tsu-badge-ok' : view.meta.kind === 'refutation' ? 'tsu-badge-trap' : 'tsu-badge-rank'}">${escape(view.meta.label)}</span>
            <span>${toPlayLabel} to play · Step ${view.step} of ${view.totalSteps}${escape(capText)}</span>
          </div>
        </div>
        <div class="tsu-problem-links">
          <span class="rev-loss-pill">−${moment.scoreLoss} pts</span>
        </div>
      </div>

      <div class="rev-branch-bar" role="tablist" aria-label="Variation branches">
        ${view.branches.map(b => `
          <button type="button" class="rev-branch-pill ${b.kind}${view.activeBranchId === b.id ? ' active' : ''}" data-rev-select-branch="${escape(b.id)}" title="${escape(b.scoreNote)}">
            ${b.kind === 'best' ? '★ ' : b.kind === 'refutation' ? '× ' : ''}${escape(b.shortLabel)}
          </button>
        `).join('')}
        ${view.hasCustom ? `<button type="button" class="rev-branch-pill custom${isCustom ? ' active' : ''}" data-rev-select-branch="custom">✎ Your Variation</button>` : ''}
      </div>

      <div class="jos-breadcrumbs rev-trail" aria-label="Variation move sequence">
        <button type="button" class="${view.step === 0 ? 'current' : ''}" data-rev-step="0">Start (m${moment.moveNum - 1})</button>
        ${view.moves.map((gtp, idx) => {
          const ply = idx + 1;
          const isFuture = ply > view.step;
          return `<span class="jos-sep">›</span><button type="button" class="${ply === view.step ? 'current' : ''}${isFuture ? ' future' : ''}" data-rev-step="${ply}">${ply}. ${escape(gtp)}</button>`;
        }).join('')}
      </div>

      <div class="tsu-board-wrap">
        <div class="board-shell">
          <canvas id="rev-canvas" class="tsu-canvas" width="540" height="540"></canvas>
        </div>
      </div>

      <div class="tsu-status ${isCustom ? 'variation' : view.meta.kind === 'best' ? 'ok' : view.meta.kind === 'refutation' ? 'fail' : ''}">
        <span>${escape(state.statusNote || (view.step === 0
          ? `Board set right before Move ${moment.moveNum}. Press Next (→) to step through ${view.meta.shortLabel}, or click any intersection to test your own variation.`
          : `Click any empty intersection to branch your own variation from step ${view.step}.`))}</span>
      </div>

      <div class="tsu-controls">
        <button type="button" class="button outline" data-rev-act="first" ${view.step <= 0 ? 'disabled' : ''} title="Start of variation">|◀ Start</button>
        <button type="button" class="button outline" data-rev-act="prev" ${view.step <= 0 ? 'disabled' : ''} title="Previous move (←)">◀ Prev</button>
        <button type="button" class="button primary" data-rev-act="next" ${view.step >= view.totalSteps ? 'disabled' : ''} title="Next move (→)">Next ▶</button>
        <button type="button" class="button outline" data-rev-act="last" ${view.step >= view.totalSteps ? 'disabled' : ''} title="End of variation">End ▶|</button>
        <button type="button" class="button outline ${state.autoTimer ? 'active-toggle' : ''}" data-rev-act="auto">${state.autoTimer ? 'Pause' : 'Auto'}</button>
        ${isCustom ? `<button type="button" class="button outline" data-rev-act="undo-custom">Undo</button><button type="button" class="button outline" data-rev-act="clear-custom">Clear custom</button>` : ''}
        <button type="button" class="button outline" data-rev-act="pass">Pass</button>
      </div>

      <div class="tsu-controls">
        <button type="button" class="button outline ${state.showHeatmap ? 'active-toggle' : ''}" data-rev-act="heatmap">Ownership Heatmap</button>
        <button type="button" class="button outline ${state.fullBoard ? 'active-toggle' : ''}" data-rev-act="full">Full 19×19</button>
        <button type="button" class="button outline ${state.showNextHint ? 'active-toggle' : ''}" data-rev-act="hint">Next Hint</button>
      </div>

      ${isCustom && view.step > 0 ? `
        <div class="card rev-whatif-box">
          <div class="rev-whatif-head">
            <strong>✨ Ask Coach about Your Variation</strong>
            <span>${escape(view.moves.slice(0, view.step).join(' → '))}</span>
          </div>
          <form class="rev-whatif-form" id="rev-whatif-form">
            <input type="text" id="rev-whatif-q" maxlength="200" value="${escape(state.whatIfQuestion)}" placeholder="Optional question, e.g. Why doesn’t this cut work?" autocomplete="off">
            <button type="submit" class="button primary" ${state.whatIfLoading ? 'disabled' : ''}>${state.whatIfLoading ? 'Evaluating…' : 'Ask Coach'}</button>
          </form>
          ${state.whatIfError ? `<p class="rev-whatif-err">${escape(state.whatIfError)}</p>` : ''}
          ${state.whatIfResult ? `
            <div class="rev-whatif-result">
              <div class="live-pills">
                <span class="live-pill ${state.whatIfResult.scoreDiffFromBest >= -1.2 ? 'joseki' : state.whatIfResult.scoreDiffFromBest >= -3.5 ? 'hot' : 'mistake'}">${escape(state.whatIfResult.verdict || 'Evaluated')}</span>
                <span class="live-pill rank">${state.whatIfResult.scoreDiffFromBest >= 0 ? '+' : ''}${state.whatIfResult.scoreDiffFromBest} pts vs best (${escape(state.whatIfResult.bestMove)})</span>
              </div>
              <p class="rev-moment-body" style="margin:4px 0">${escape(state.whatIfResult.explanation)}</p>
              ${state.whatIfResult.continuationPv?.length ? `
                <button type="button" class="rev-var-btn refutation" data-rev-act="apply-coach-reply">
                  ▶ Load Coach’s Reply on Board: ${escape(state.whatIfResult.continuationPv.slice(0, 5).join(' → '))}
                </button>` : ''}
            </div>` : ''}
        </div>` : ''}
    `;

    const canvas = slot.querySelector('#rev-canvas');
    if (canvas) {
      if (state.board) state.board.destroy();
      state.canvasEl = canvas;
      state.board = new TsumegoBoard(canvas, (gx, gy) => handleBoardClick(gx, gy));
      state.board.setState(view.renderState);
    }
    updateActiveCardHighlight();
  }

  function renderShell() {
    if (!state.mounted) return;
    if (state.loading) {
      mountEl.innerHTML = `<div class="card tsu-empty" style="margin-top:20px">Loading conceptual game review…</div>`;
      return;
    }
    if (state.error || !state.report) {
      mountEl.innerHTML = `
        <div class="card tsu-empty" style="margin-top:20px">
          <p style="margin:0 0 10px;color:#9c2f27">${escape(state.error || 'No review loaded.')}</p>
          <button type="button" class="button primary" data-rev-act="reload-sample">Load Sample Review</button>
        </div>`;
      return;
    }

    const r = state.report;
    const g = r.game || {};
    const phases = r.phases || {};
    const moments = r.moments || [];
    const coaching = r.coaching || {};
    const st = state.apiStatus;
    const statusBadge = st?.katagoConfigured
      ? `<span class="tsu-badge tsu-badge-ok">${st.llmConfigured ? `KataGo + ${escape(st.model)} Ready` : 'KataGo Ready'}</span>`
      : `<span class="tsu-badge tsu-badge-rank">Sample Mode · Connect Modal + Gemini for live OGS reviews</span>`;

    mountEl.innerHTML = `
      <div class="tsu-header">
        <div>
          <div class="eyebrow"><span></span> KATAGO CONCEPTUAL COACH · INTERACTIVE VARIATIONS</div>
          <h1 style="font-family:'Space Grotesk Variable',sans-serif;line-height:1;font-size:clamp(34px,4.6vw,54px);letter-spacing:-.07em;margin:10px 0 8px">Game Review<span style="color:#5e8d79">.</span></h1>
          <p style="font-size:14px;color:var(--muted);margin:0">
            <strong>${escape(g.black)} (${escape(g.blackRank)})</strong> vs <strong>${escape(g.white)} (${escape(g.whiteRank)})</strong>
            · ${g.size || 19}×${g.size || 19} · ${g.totalMoves || 0} moves · Result: <strong>${escape(g.result || '?')}</strong>
            ${r.ogsUrl ? ` · <a href="${escape(r.ogsUrl)}" target="_blank" rel="noreferrer" style="color:var(--accent);font-weight:700">OGS #${r.ogsGameId} ↗</a>` : ''}
          </p>
        </div>
        <div class="tsu-header-right">
          ${statusBadge}
          <label class="button outline" style="cursor:pointer">
            Load Review JSON
            <input type="file" id="rev-file-input" accept="application/json,.json" hidden>
          </label>
        </div>
      </div>

      <section class="card rev-gen-bar">
        <form id="rev-ogs-form" class="rev-gen-form">
          <label class="sr-only" for="rev-ogs-input">OGS game link or ID</label>
          <input id="rev-ogs-input" name="game" placeholder="Paste any OGS game URL or ID (e.g. 93834894)" autocomplete="off">
          <button type="submit" class="button primary" ${state.generating ? 'disabled' : ''}>${state.generating ? 'Analyzing…' : 'Generate Review'}</button>
        </form>
        ${state.recentGames.length ? `
          <div class="rev-recent-games">
            <span class="rev-recent-label">Your recent OGS games:</span>
            ${state.recentGames.map(rg => `
              <button type="button" class="rev-recent-pill${Number(r.ogsGameId) === Number(rg.id) ? ' active' : ''}" data-rev-pick-ogs="${rg.id}" ${state.generating ? 'disabled' : ''}>
                ${escape(rg.name || `OGS #${rg.id}`)} <small>${rg.won ? 'W' : 'L'}</small>
              </button>
            `).join('')}
          </div>` : ''}
        ${state.generating ? `<p class="rev-gen-status" role="status">Analyzing ${state.generatingGameId ? `OGS #${state.generatingGameId}` : 'game'} with KataGo GPU &amp; Gemini (~10–25s)…</p>` : ''}
        ${state.generateError ? `<p class="rev-whatif-err" role="status">${escape(state.generateError)}</p>` : ''}
      </section>

      <div class="rev-layout${state.generating ? ' rev-generating' : ''}">
        <section class="rev-stage-col" id="rev-stage-slot" aria-label="Interactive variation board"></section>

        <aside class="rev-narrative-col" id="rev-narrative-slot" aria-label="Conceptual review and teachable moments">
          <section class="card rev-summary-card">
            <div class="rev-summary-eyebrow">BIG-PICTURE COACHING · TARGET: ${escape(r.targetPlayer)} (${escape(r.targetColor)})${r.poweredBy?.llmModel ? ` · ${escape(r.poweredBy.llmModel)}` : ''}</div>
            <h2>${escape(coaching.headline || `Key Conceptual Moments for ${r.targetPlayer}`)}</h2>
            ${coaching.unifyingLesson ? `<p class="rev-lesson">${escape(coaching.unifyingLesson)}</p>` : ''}
            ${r.poweredBy?.llmError ? `<p class="rev-whatif-err" style="font-size:11.5px">Gemini fallback notice: ${escape(r.poweredBy.llmError)} — showing deterministic KataGo Fact Sheet analysis.</p>` : ''}
            <div class="rev-phase-grid">
              ${['Opening', 'Middlegame', 'Endgame'].map(p => {
                const st = phases[p] || { moves: 0, totalLoss: 0, avgLoss: 0, bigMistakes: 0 };
                return `<div class="rev-phase-box">
                  <small>${p}</small>
                  <strong>${st.avgLoss} <span style="font-size:11px;font-weight:600;color:var(--muted)">pts/mv</span></strong>
                  <span>${st.totalLoss} pts · ${st.bigMistakes} big</span>
                </div>`;
              }).join('')}
            </div>
          </section>

          <div class="rev-moments-head">
            <h3>Teachable Moments (${moments.length})</h3>
            <span>Click any variation link to step through or branch live on the board</span>
          </div>

          <div class="rev-moments-list">
            ${moments.map((m, idx) => {
              const copy = synthesizeMomentCopy(m);
              const bestLine = (m.best?.pv || []).slice(0, 5).join(' → ');
              const refLine = [m.played?.gtp, ...(m.played?.refutationPv || []).slice(0, 4)].filter(Boolean).join(' → ');
              return `<article class="card rev-moment-card${idx === state.selectedIdx ? ' active' : ''}" data-rev-card="${idx}">
                <div class="rev-moment-top">
                  <div class="live-pills">
                    <span class="live-pill hot">Moment #${idx + 1} · Move ${m.moveNum}</span>
                    <span class="live-pill mistake">−${m.scoreLoss} pts</span>
                    ${(m.conceptTags || []).slice(0, 2).map(t => `<span class="live-pill rank">${escape(formatTag(t))}</span>`).join('')}
                  </div>
                  <span class="rev-moment-phase">${escape(m.phase)}</span>
                </div>

                <h3 class="rev-moment-title">${escape(copy.title)}</h3>
                <p class="rev-moment-body"><strong>What happened:</strong> ${escape(copy.whatHappened)}</p>
                <p class="rev-moment-body"><strong>Wiser choice (${escape(m.best?.gtp)}):</strong> ${escape(copy.wiserWhy)}</p>
                ${copy.takeaway ? `<div class="rev-takeaway">${escape(copy.takeaway)}</div>` : ''}

                <div class="rev-var-links" aria-label="Interactive variations for Move ${m.moveNum}">
                  <button type="button" class="rev-var-btn best" data-rev-jump="1" data-rev-moment="${idx}" data-rev-branch="best">
                    ▶ Wiser: ${escape(bestLine || m.best?.gtp)}
                  </button>
                  <button type="button" class="rev-var-btn refutation" data-rev-jump="1" data-rev-moment="${idx}" data-rev-branch="refutation">
                    ▶ Played + Refutation: ${escape(refLine)}
                  </button>
                  ${(m.best?.alternatives || []).map((alt, aIdx) => `
                    <button type="button" class="rev-var-btn alt" data-rev-jump="1" data-rev-moment="${idx}" data-rev-branch="alt_${aIdx + 1}">
                      ▶ Alt ${escape(alt.move)} (${alt.scoreDiffFromBest >= 0 ? '+' : ''}${alt.scoreDiffFromBest} pts)
                    </button>
                  `).join('')}
                  <button type="button" class="rev-var-btn game" data-rev-jump="1" data-rev-moment="${idx}" data-rev-branch="game">
                    ▶ Actual Game
                  </button>
                  <button type="button" class="rev-var-btn explore" data-rev-jump="1" data-rev-moment="${idx}" data-rev-branch="explore">
                    ✎ Play Your Own From Move ${m.moveNum}
                  </button>
                </div>
              </article>`;
            }).join('')}
          </div>
        </aside>
      </div>
    `;

    renderStageOnly();
  }

  mountEl.addEventListener('submit', (e) => {
    if (e.target.id === 'rev-ogs-form') {
      e.preventDefault();
      const raw = String(new FormData(e.target).get('game') || '').trim();
      const id = Number(raw.match(/(?:online-go\.com\/game\/|^)([1-9]\d{4,11})(?:[/?#]|$)/i)?.[1]);
      if (!id) {
        state.generateError = 'Paste an OGS game link (e.g. https://online-go.com/game/93834894) or numeric game ID, or click one of your recent games below.';
        renderShell();
        return;
      }
      void runLiveReview({ ogsGameId: id });
      return;
    }
    if (e.target.id === 'rev-whatif-form') {
      e.preventDefault();
      const inp = mountEl.querySelector('#rev-whatif-q');
      state.whatIfQuestion = inp ? inp.value.trim() : '';
      void askCoachAboutVariation();
    }
  });

  mountEl.addEventListener('input', (e) => {
    if (e.target.id === 'rev-whatif-q') state.whatIfQuestion = e.target.value;
  });

  mountEl.addEventListener('change', async (e) => {
    const input = e.target.closest('#rev-file-input');
    if (!input || !input.files?.[0]) return;
    try {
      const text = await input.files[0].text();
      const parsed = JSON.parse(text);
      loadReportData(parsed);
    } catch (err) {
      state.statusNote = err?.message || 'Could not parse review JSON file.';
      renderStageOnly();
    }
    input.value = '';
  });

  mountEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;

    if (btn.dataset.revPickOgs) {
      const id = Number(btn.dataset.revPickOgs);
      if (id > 0) void runLiveReview({ ogsGameId: id });
      return;
    }

    if (btn.dataset.revJump) {
      const idx = Number(btn.dataset.revMoment);
      const branch = btn.dataset.revBranch;
      const isExplore = branch === 'explore';
      const note = isExplore
        ? `Free exploration from right before Move ${state.report.moments[idx]?.moveNum}. Click any intersection to test your idea!`
        : '';
      selectMomentAndBranch(idx, branch, { startAtStep: 0, note });
      // On narrow mobile screens where board is stacked above cards, gently bring board into view without navigating
      if (window.innerWidth <= 960) {
        mountEl.querySelector('#rev-stage-slot')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }

    if (btn.dataset.revSelectBranch) {
      stopAutoPlay();
      const player = getPlayer(currentMoment());
      if (player) {
        player.selectBranch(btn.dataset.revSelectBranch, { startAtStep: btn.dataset.revSelectBranch === 'custom' ? player.getRenderState().totalSteps : 0 });
        state.statusNote = '';
        renderStageOnly();
      }
      return;
    }

    if (btn.dataset.revStep !== undefined) {
      stopAutoPlay();
      const player = getPlayer(currentMoment());
      if (player) {
        player.jumpTo(Number(btn.dataset.revStep));
        state.statusNote = '';
        renderStageOnly();
      }
      return;
    }

    const player = getPlayer(currentMoment());
    switch (btn.dataset.revAct) {
      case 'reload-sample': void loadSampleReview(); break;
      case 'first': stopAutoPlay(); player?.first(); state.statusNote = ''; renderStageOnly(); break;
      case 'prev': stopAutoPlay(); player?.prev(); state.statusNote = ''; renderStageOnly(); break;
      case 'next':
        stopAutoPlay();
        if (player) {
          player.next();
          if (isSoundEnabled()) playStoneSound('move');
          state.statusNote = '';
          renderStageOnly();
        }
        break;
      case 'last': stopAutoPlay(); player?.last(); state.statusNote = ''; renderStageOnly(); break;
      case 'auto': toggleAutoPlay(); break;
      case 'undo-custom': stopAutoPlay(); player?.undoCustom(); state.whatIfResult = null; state.whatIfError = ''; state.statusNote = ''; renderStageOnly(); break;
      case 'clear-custom': stopAutoPlay(); player?.clearCustom(); state.whatIfResult = null; state.whatIfError = ''; state.statusNote = ''; renderStageOnly(); break;
      case 'apply-coach-reply':
        stopAutoPlay();
        if (player && state.whatIfResult?.continuationPv?.length) {
          player.appendCoachReply(state.whatIfResult.continuationPv);
          state.statusNote = 'Loaded Coach’s reply onto the board — press Next (→) to step through it.';
          renderStageOnly();
        }
        break;
      case 'pass':
        stopAutoPlay();
        if (player) {
          player.passMove();
          state.statusNote = 'Played Pass in your variation.';
          renderStageOnly();
        }
        break;
      case 'heatmap': state.showHeatmap = !state.showHeatmap; renderStageOnly(); break;
      case 'full': state.fullBoard = !state.fullBoard; renderStageOnly(); break;
      case 'hint': state.showNextHint = !state.showNextHint; renderStageOnly(); break;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!state.active) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target?.tagName)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const player = getPlayer(currentMoment());
    if (!player) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      stopAutoPlay();
      const before = player.getRenderState().step;
      const after = player.next();
      if (after !== before && isSoundEnabled()) playStoneSound('move');
      state.statusNote = '';
      renderStageOnly();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stopAutoPlay();
      player.prev();
      state.statusNote = '';
      renderStageOnly();
    } else if (e.key === 'Home') {
      e.preventDefault();
      stopAutoPlay();
      player.first();
      state.statusNote = '';
      renderStageOnly();
    } else if (e.key === 'End') {
      e.preventDefault();
      stopAutoPlay();
      player.last();
      state.statusNote = '';
      renderStageOnly();
    }
  });

  return {
    async activate() {
      state.mounted = true;
      state.active = true;
      mountEl.classList.remove('tsu-hidden');
      if (!state.apiStatus) void refreshApiStatus();
      void refreshRecentOgsGames();
      if (!state.report && !state.loading) {
        await loadSampleReview();
      } else {
        renderShell();
        if (state.board) setTimeout(() => state.board.draw(), 20);
      }
    },
    async reviewOgsGame({ ogsGameId = null, sgf = '', playerName = '' } = {}) {
      state.mounted = true;
      state.active = true;
      mountEl.classList.remove('tsu-hidden');
      if (!state.apiStatus) void refreshApiStatus();
      if (!state.report) await loadSampleReview();
      await runLiveReview({ ogsGameId, sgf, playerName });
    },
    loadReport(data) {
      state.mounted = true;
      state.active = true;
      mountEl.classList.remove('tsu-hidden');
      loadReportData(data);
    },
    deactivate() {
      stopAutoPlay();
      state.active = false;
      mountEl.classList.add('tsu-hidden');
    },
  };
}
