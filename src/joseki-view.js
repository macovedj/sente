// GoTogether Joseki Explorer (Josekipedia-style) backed by OGS Online Joseki Explorer (/api/ogs/joseki)
import { TsumegoBoard } from './tsumego-board.js';
import { playStoneSound, isSoundEnabled } from './sound.js';
import {
  CLASSIC_JOSEKI,
  getCategoryMeta,
  buildJosekiState,
  renderJosekiMarkdown,
  toDisplayCoord,
  formatOjeCoord,
} from './joseki-engine.js';

const escape = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function createJosekiController({ mountEl }) {
  const state = {
    mounted: false,
    active: false,
    mode: 'explore', // 'explore' | 'quiz'
    loading: false,
    error: '',
    nodeId: 'root',
    position: null,
    cache: new Map(), // nodeId -> position JSON
    trail: [], // [{ nodeId, label }]
    sym: 0,
    colorSwapped: false,
    fullBoard: false,
    showNumbers: true,
    quizFeedback: '',
    quizStatus: '', // '' | 'ok' | 'warn' | 'fail'
    quizStreak: 0,
    board: null,
    built: null,
    reqSeq: 0,
    radarContext: null, // { note, returnLabel, onReturn }
  };

  async function fetchPosition(nodeId) {
    const key = String(nodeId || 'root');
    if (state.cache.has(key)) return state.cache.get(key);
    const res = await fetch(`/api/ogs/joseki?id=${encodeURIComponent(key)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Could not load joseki position (${res.status}).`);
    state.cache.set(key, data);
    if (data.node_id) state.cache.set(String(data.node_id), data);
    return data;
  }

  async function loadNode(nodeId, { pushTrail = true, clearQuiz = true } = {}) {
    const seq = ++state.reqSeq;
    state.loading = true;
    state.error = '';
    if (clearQuiz) {
      state.quizFeedback = '';
      state.quizStatus = '';
    }
    renderAll();
    try {
      const pos = await fetchPosition(nodeId);
      if (seq !== state.reqSeq) return;
      state.position = pos;
      state.nodeId = String(pos.node_id || nodeId);
      if (nodeId === 'root' || pos.placement === 'root') {
        state.trail = [{ nodeId: String(pos.node_id || 'root'), label: 'Root' }];
      } else if (pushTrail) {
        const idx = state.trail.findIndex(t => t.nodeId === state.nodeId);
        if (idx >= 0) {
          state.trail = state.trail.slice(0, idx + 1);
        } else {
          // If jumping straight to a bookmark (like 4-4) from elsewhere, reset trail cleanly
          const isDirectChild = state.trail.length && String(pos.parent?.node_id) === state.trail[state.trail.length - 1].nodeId;
          if (!isDirectChild) {
            state.trail = [{ nodeId: 'root', label: 'Root' }, { nodeId: state.nodeId, label: pos.placement }];
          } else {
            state.trail = [...state.trail, { nodeId: state.nodeId, label: pos.placement }];
          }
        }
      }
      state.loading = false;
      renderAll();
    } catch (err) {
      if (seq !== state.reqSeq) return;
      state.loading = false;
      state.error = err?.message || 'Could not load joseki position.';
      renderAll();
    }
  }

  async function stepBack() {
    if (!state.position) return;
    if (state.trail.length > 1) {
      const prev = state.trail[state.trail.length - 2];
      state.trail = state.trail.slice(0, -1);
      await loadNode(prev.nodeId, { pushTrail: false });
      return;
    }
    const parentId = state.position.parent?.node_id;
    if (parentId && String(parentId) !== state.nodeId) {
      await loadNode(String(parentId), { pushTrail: false });
    }
  }

  async function handleBoardClick(gx, gy) {
    if (state.loading || !state.position || !state.built) return;
    const nm = state.built.nextMoveMap.get(`${gx},${gy}`);

    if (state.mode === 'explore') {
      if (!nm) return;
      if (isSoundEnabled()) playStoneSound('move');
      await loadNode(nm.node_id, { pushTrail: true });
      return;
    }

    // Quiz / Play mode
    if (!nm) {
      state.quizStatus = 'warn';
      state.quizFeedback = `${formatOjeCoord(gx, gy)} is not a documented joseki continuation here. Try another intersection or switch to Explore.`;
      renderAll();
      return;
    }

    const cat = String(nm.category || 'GOOD').toUpperCase();
    if (isSoundEnabled()) playStoneSound(cat === 'MISTAKE' ? 'fail' : 'move');

    if (cat === 'IDEAL' || cat === 'GOOD') {
      state.quizStreak++;
      state.quizStatus = 'ok';
      state.quizFeedback = `${cat === 'IDEAL' ? 'Ideal joseki move!' : 'Good continuation!'} (${formatOjeCoord(gx, gy)}) — checking opponent's response…`;
      await loadNode(nm.node_id, { pushTrail: true, clearQuiz: false });

      // Automatically play a documented IDEAL/GOOD opponent reply after a short beat
      const curPos = state.position;
      if (!curPos || state.mode !== 'quiz') return;
      const replies = (curPos.next_moves || []).filter(m =>
        ['IDEAL', 'GOOD'].includes(String(m.category || '').toUpperCase()) &&
        String(m.placement).toLowerCase() !== 'pass'
      );
      const idealReplies = replies.filter(m => String(m.category).toUpperCase() === 'IDEAL');
      const pool = idealReplies.length ? idealReplies : replies;
      if (!pool.length) {
        state.quizStatus = 'ok';
        state.quizFeedback = `Joseki line complete! Streak: ${state.quizStreak}. Read the commentary or pick another corner.`;
        renderAll();
        return;
      }
      const chosen = pool[Math.floor(Math.random() * pool.length)];
      const curSeq = state.reqSeq;
      setTimeout(async () => {
        if (!state.active || state.mode !== 'quiz' || state.reqSeq !== curSeq) return;
        const replyXY = toDisplayCoord(chosen.placement, state.sym, 19);
        const replyCoord = replyXY ? formatOjeCoord(replyXY[0], replyXY[1]) : chosen.placement;
        state.quizStatus = 'ok';
        state.quizFeedback = `Good move! Opponent responded at ${replyCoord}. Your turn.`;
        if (isSoundEnabled()) playStoneSound('move');
        await loadNode(chosen.node_id, { pushTrail: true, clearQuiz: false });
      }, 360);
    } else {
      state.quizStreak = 0;
      state.quizStatus = cat === 'MISTAKE' ? 'fail' : 'warn';
      const meta = getCategoryMeta(cat);
      state.quizFeedback = `${formatOjeCoord(gx, gy)} is marked "${meta.label}" in Joseki Explorer. Read the explanation on the right or step back to retry.`;
      await loadNode(nm.node_id, { pushTrail: true, clearQuiz: false });
    }
  }

  function renderAll() {
    if (!state.mounted) return;
    const pos = state.position;
    const built = pos ? buildJosekiState(pos, {
      sym: state.sym,
      colorSwapped: state.colorSwapped,
      fullBoard: state.fullBoard,
      quizMode: state.mode === 'quiz',
      showNumbers: state.showNumbers,
    }) : null;
    state.built = built;

    const catMeta = pos ? getCategoryMeta(pos.category) : null;
    const sortedNext = [...(pos?.next_moves || [])].sort((a, b) => {
      const ca = getCategoryMeta(a.category).order;
      const cb = getCategoryMeta(b.category).order;
      if (ca !== cb) return ca - cb;
      const la = a.variation_label === '_' ? 'zzz' : a.variation_label;
      const lb = b.variation_label === '_' ? 'zzz' : b.variation_label;
      return la.localeCompare(lb) || String(a.placement).localeCompare(String(b.placement));
    });
    const toPlayLabel = built ? (built.nextColor === 1 ? 'Black' : 'White') : 'Black';

    mountEl.innerHTML = `
      <div class="tsu-header">
        <div>
          <div class="eyebrow"><span></span> JOSEKIPEDIA · OGS JOSEKI EXPLORER</div>
          <h1 style="font-family:'Space Grotesk Variable',sans-serif;line-height:1;font-size:clamp(38px,5vw,60px);letter-spacing:-.075em;margin:10px 0 8px">Explore Joseki<span style="color:#5e8d79">.</span></h1>
          <p style="font-size:14px;color:var(--muted);margin:0">Interactive corner sequences, move evaluations, and commentary across 19,900+ joseki positions.</p>
        </div>
        <div class="tsu-header-right">
          <div class="tsu-subnav" role="tablist">
            <button type="button" class="${state.mode === 'explore' ? 'active' : ''}" data-jos-mode="explore">Explore Tree</button>
            <button type="button" class="${state.mode === 'quiz' ? 'active' : ''}" data-jos-mode="quiz">Quiz / Play Mode${state.quizStreak ? ` <span class="tsu-pill">${state.quizStreak}</span>` : ''}</button>
          </div>
        </div>
      </div>

      <section class="card jos-toolbar">
        <div class="jos-bookmarks">
          <span class="jos-label">Classic Openings</span>
          ${CLASSIC_JOSEKI.map(b => `<button type="button" class="jos-chip${String(state.nodeId) === b.id || (b.id === 'root' && pos?.placement === 'root') ? ' active' : ''}" data-jos-node="${b.id}">${escape(b.label)}</button>`).join('')}
        </div>
        <div class="jos-legend" aria-label="Move evaluation legend">
          <span class="jos-dot jos-cat-ideal">● Ideal</span>
          <span class="jos-dot jos-cat-good">○ Good</span>
          <span class="jos-dot jos-cat-question">? Questionable</span>
          <span class="jos-dot jos-cat-trick">▲ Trick</span>
          <span class="jos-dot jos-cat-mistake">× Mistake</span>
        </div>
      </section>

      ${state.error ? `<div class="card tsu-empty" style="margin-bottom:14px;color:#9c2f27">${escape(state.error)} <button type="button" class="button outline" style="margin-left:10px;min-height:30px" data-jos="retry-load">Retry</button></div>` : ''}

      <div class="jos-grid">
        <section class="tsu-stage">
          ${state.radarContext ? `
            <div class="tsu-live-bar">
              <span>${escape(state.radarContext.note)}</span>
              <button type="button" class="button outline" style="min-height:30px;padding:0 10px;font-size:11.5px" data-jos="return-to-game">${escape(state.radarContext.returnLabel || '← Back to game')}</button>
            </div>` : ''}
          <div class="card tsu-problem-head">
            <div>
              <h2>
                <span class="stone ${built?.nextColor === 2 ? 'white' : 'black'}" style="width:18px;height:18px"></span>
                ${toPlayLabel} to play${pos && pos.placement !== 'root' ? ` · Move ${built?.played.length || 0}` : ' · Empty Board'}
              </h2>
              <div class="tsu-item-meta" style="margin-top:4px">
                ${catMeta && pos?.placement !== 'root' ? `<span class="tsu-badge ${catMeta.badge}">${escape(catMeta.label)}</span>` : ''}
                ${pos ? `<span>${(pos.child_count || 0).toLocaleString()} documented continuations below</span>` : ''}
                ${state.loading ? '<span>· Loading…</span>' : ''}
              </div>
            </div>
            <div class="tsu-problem-links">
              ${pos ? `<a class="tsu-ext-link" href="https://online-go.com/joseki/${encodeURIComponent(pos.node_id)}" target="_blank" rel="noreferrer">Open on OGS Joseki ↗</a>` : ''}
            </div>
          </div>

          ${state.trail.length ? `
            <div class="jos-breadcrumbs" aria-label="Move sequence">
              ${state.trail.map((t, idx) => {
                const displayLbl = t.label === 'Root' ? 'Root' : (t.label.toLowerCase() === 'pass' ? 'Tenuki' : (() => {
                  const xy = toDisplayCoord(t.label, state.sym, 19);
                  return xy ? `${idx}. ${formatOjeCoord(xy[0], xy[1])}` : `${idx}. ${t.label}`;
                })());
                return `${idx > 0 ? '<span class="jos-sep">›</span>' : ''}<button type="button" class="${idx === state.trail.length - 1 ? 'current' : ''}" data-jos-trail="${idx}">${escape(displayLbl)}</button>`;
              }).join('')}
            </div>` : ''}

          <div class="tsu-board-wrap">
            <div class="board-shell">
              <canvas id="jos-canvas" class="tsu-canvas" width="540" height="540"></canvas>
            </div>
          </div>

          ${state.mode === 'quiz' ? `
            <div class="tsu-status ${state.quizStatus === 'ok' ? 'ok' : state.quizStatus === 'fail' ? 'fail' : state.quizStatus === 'warn' ? 'variation' : ''}">
              <span>${escape(state.quizFeedback || 'Quiz mode: play an Ideal or Good joseki move on the board (markers hidden).')}</span>
              <span style="font-size:11px;opacity:.8">Streak: ${state.quizStreak}</span>
            </div>` : ''}

          <div class="tsu-controls">
            <button type="button" class="button outline" data-jos="back" ${state.trail.length <= 1 && (!pos?.parent || String(pos.parent.node_id) === state.nodeId) ? 'disabled' : ''}>← Back</button>
            <button type="button" class="button outline" data-jos="root">Reset</button>
            ${built?.tenukiMove ? `<button type="button" class="button outline" data-jos-node="${escape(built.tenukiMove.node_id)}">Tenuki (Pass)</button>` : ''}
            <button type="button" class="button outline" data-jos="rotate">Rotate Corner</button>
            <button type="button" class="button outline ${state.colorSwapped ? 'active-toggle' : ''}" data-jos="swap">Swap Colors</button>
            <button type="button" class="button outline ${state.fullBoard ? 'active-toggle' : ''}" data-jos="full">Full 19×19</button>
            <button type="button" class="button outline ${state.showNumbers ? 'active-toggle' : ''}" data-jos="numbers">Numbers</button>
          </div>
        </section>

        <aside class="jos-sidebar">
          <section class="card jos-commentary">
            <div class="jos-card-head">
              <h3>Commentary</h3>
              ${pos?.tags?.length ? `<div class="jos-tags">${pos.tags.map(t => `<span class="tsu-badge tsu-badge-rank">${escape(t)}</span>`).join('')}</div>` : ''}
            </div>
            <div class="jos-md">${pos ? renderJosekiMarkdown(pos.description) : '<p class="jos-muted">Loading joseki tree…</p>'}</div>
            ${pos?.joseki_source ? `
              <div class="jos-source">
                Source: ${pos.joseki_source.url
                  ? `<a href="${escape(pos.joseki_source.url)}" target="_blank" rel="noreferrer">${escape(pos.joseki_source.description)} ↗</a>`
                  : escape(pos.joseki_source.description)}
              </div>` : ''}
            ${pos?.see_also?.length ? `
              <div class="jos-see-also">
                <span>See also:</span>
                ${pos.see_also.map(id => `<button type="button" class="jos-inline-ref" data-jos-node="${id}">Position #${id}</button>`).join('')}
              </div>` : ''}
          </section>

          <section class="card jos-moves-card">
            <div class="jos-card-head">
              <h3>Next Moves</h3>
              <span>${state.mode === 'quiz' ? 'Hidden in Quiz mode' : `${sortedNext.length} documented`}</span>
            </div>
            ${state.mode === 'quiz' ? `
              <p class="jos-muted" style="margin:6px 0 0">Play directly on the board, or switch to <strong>Explore Tree</strong> to reveal all continuations.</p>
            ` : sortedNext.length ? `
              <div class="jos-next-list">
                ${sortedNext.map(nm => {
                  const meta = getCategoryMeta(nm.category);
                  const isPass = String(nm.placement).toLowerCase() === 'pass';
                  const xy = isPass ? null : toDisplayCoord(nm.placement, state.sym, 19);
                  const coordLbl = isPass ? 'Tenuki (Pass)' : (xy ? formatOjeCoord(xy[0], xy[1]) : nm.placement);
                  const vLbl = nm.variation_label && nm.variation_label !== '_' ? nm.variation_label : meta.short;
                  return `<button type="button" class="jos-next-btn" data-jos-node="${escape(nm.node_id)}">
                    <span class="jos-next-badge ${meta.badge}">${escape(vLbl)}</span>
                    <strong>${escape(coordLbl)}</strong>
                    <span class="jos-next-cat">${escape(meta.label)}</span>
                  </button>`;
                }).join('')}
              </div>
            ` : '<p class="jos-muted" style="margin:6px 0 0">End of documented sequence. Use Back or pick another opening.</p>'}
          </section>
        </aside>
      </div>
    `;

    const canvas = mountEl.querySelector('#jos-canvas');
    if (canvas && built) {
      if (state.board) state.board.destroy();
      state.board = new TsumegoBoard(canvas, (gx, gy) => { void handleBoardClick(gx, gy); });
      state.board.setState(built.renderState);
    }
  }

  mountEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.josMode) {
      state.mode = btn.dataset.josMode;
      state.quizFeedback = '';
      state.quizStatus = '';
      renderAll();
      return;
    }
    if (btn.dataset.josNode) {
      if (isSoundEnabled()) playStoneSound('move');
      await loadNode(btn.dataset.josNode, { pushTrail: true });
      return;
    }
    if (btn.dataset.josTrail !== undefined) {
      const idx = Number(btn.dataset.josTrail);
      if (idx >= 0 && idx < state.trail.length) {
        const target = state.trail[idx];
        state.trail = state.trail.slice(0, idx + 1);
        await loadNode(target.nodeId, { pushTrail: false });
      }
      return;
    }
    switch (btn.dataset.jos) {
      case 'back': await stepBack(); break;
      case 'root': await loadNode('root', { pushTrail: true }); break;
      case 'retry-load': await loadNode(state.nodeId, { pushTrail: false }); break;
      case 'rotate':
        state.sym = (state.sym + 1) % 8;
        renderAll();
        break;
      case 'swap':
        state.colorSwapped = !state.colorSwapped;
        renderAll();
        break;
      case 'full':
        state.fullBoard = !state.fullBoard;
        renderAll();
        break;
      case 'numbers':
        state.showNumbers = !state.showNumbers;
        renderAll();
        break;
      case 'return-to-game': {
        const cb = state.radarContext?.onReturn;
        state.radarContext = null;
        if (typeof cb === 'function') cb();
        break;
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!state.active) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target?.tagName)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); void stepBack(); }
    else if (e.key.toLowerCase() === 'r') { void loadNode('root', { pushTrail: true }); }
    else if (e.key.toLowerCase() === 'f') { state.sym = (state.sym + 1) % 8; renderAll(); }
  });

  return {
    async activate() {
      state.mounted = true;
      state.active = true;
      mountEl.classList.remove('tsu-hidden');
      if (!state.position && !state.loading) {
        await loadNode('15422', { pushTrail: true }); // Start on classic 4-4 Star Point so board is immediately engaging
      } else {
        renderAll();
        if (state.board) setTimeout(() => state.board.draw(), 20);
      }
    },
    async openPosition(nodeId, { sym = 0, colorSwapped = false, contextNote = '', returnLabel = '← Back to game', onReturnToGame = null } = {}) {
      state.mounted = true;
      state.active = true;
      state.mode = 'explore';
      state.sym = Number(sym) || 0;
      state.colorSwapped = Boolean(colorSwapped);
      state.fullBoard = false;
      state.radarContext = onReturnToGame ? { note: contextNote, returnLabel, onReturn: onReturnToGame } : null;
      mountEl.classList.remove('tsu-hidden');
      await loadNode(String(nodeId || 'root'), { pushTrail: false });
      if (state.board) setTimeout(() => state.board.draw(), 20);
    },
    deactivate() {
      state.active = false;
      mountEl.classList.add('tsu-hidden');
    },
  };
}
