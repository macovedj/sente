// Grounded Gemini LLM coaching helper for GoTogether Conceptual Reviews & What-If variation analysis
// Sends compact, deterministic KataGo Fact Sheets (never raw 361-cell ownership arrays) and parses strict JSON.

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export function compactFactSheetForPrompt(report) {
  return {
    game: report.game,
    targetPlayer: report.targetPlayer,
    targetColor: report.targetColor,
    phases: report.phases,
    josekiAlerts: report.josekiAlerts || [],
    moments: (report.moments || []).map(m => ({
      moveNum: m.moveNum,
      phase: m.phase,
      mover: m.mover,
      prevMove: m.prevMove,
      scoreLoss: m.scoreLoss,
      winrateLossPct: m.winrateLossPct,
      conceptTags: m.conceptTags,
      played: {
        gtp: m.played?.gtp,
        region: m.played?.region,
        distFromPrev: m.played?.distFromPrev,
        scoreAfter: m.played?.scoreAfter,
        refutationPv: m.played?.refutationPv,
        refutationCaptures: m.played?.refutationCaptures,
        opponentTookSente: m.played?.opponentTookSente,
      },
      best: {
        gtp: m.best?.gtp,
        region: m.best?.region,
        distFromPrev: m.best?.distFromPrev,
        distFromPlayed: m.best?.distFromPlayed,
        scoreAfter: m.best?.scoreAfter,
        pv: m.best?.pv,
        captures: m.best?.captures,
        alternatives: m.best?.alternatives,
      },
      ownershipClusters: (m.ownershipClusters || []).map(({ cells, ...rest }) => rest),
      josekiContext: m.josekiContext ? {
        corner: m.josekiContext.corner,
        category: m.josekiContext.played_category,
        wiser: (m.josekiContext.wiser_moves || []).map(w => w.coord),
        summary: m.josekiContext.summary,
      } : null,
      tsumegoContext: m.tsumegoContext || null,
    })),
  };
}

export function buildReviewPrompt(report) {
  const compact = compactFactSheetForPrompt(report);
  const rank = compact.targetColor === 'White' ? compact.game?.whiteRank : compact.game?.blackRank;
  return [
    'You are a warm, sharp Go (Baduk) teacher writing a conceptual game review.',
    `Target student: ${compact.targetPlayer || compact.targetColor} (${rank || 'kyu'} playing ${compact.targetColor}).`,
    '',
    'CRITICAL GROUNDING RULES:',
    '1. ONLY state coordinates, captures, liberty facts, score swings, and group deaths explicitly present in the JSON Fact Sheet below.',
    '2. NEVER invent stones, ladders, cuts, or captures that are not in the Fact Sheet.',
    '3. Speak conceptually for the student\'s rank — explain WHY each mistake happened and identify any unifying habit across the game.',
    '4. Keep each field concise, clear, and practical (2-3 sentences max per field).',
    '',
    'Return ONLY valid JSON matching this exact schema:',
    '{',
    '  "headline": "Short punchy title summarizing the story of the game",',
    '  "unifyingLesson": "2-3 sentence big-picture synthesis connecting the phase stats and recurring habit",',
    '  "moments": [',
    '    {',
    '      "moveNum": 115,',
    '      "title": "Short 4-8 word conceptual lesson title",',
    '      "whatHappened": "2 sentences explaining what the played move did and how the refutation punished it using verified Fact Sheet facts",',
    '      "wiserWhy": "1-2 sentences explaining why the best move works conceptually",',
    '      "takeaway": "1 crisp memorable rule of thumb for next game"',
    '    }',
    '  ]',
    '}',
    '',
    'FACT SHEET JSON:',
    JSON.stringify(compact),
  ].join('\n');
}

export function buildWhatIfPrompt({
  game,
  moveNum,
  mover,
  hypothesisMoves,
  scoreBefore,
  scoreAfterHypothesis,
  scoreDiffFromBest,
  bestMove,
  bestPv,
  continuationPv,
  captures,
  ownershipImpact,
  userQuestion = '',
}) {
  const payload = {
    game: { black: game?.black, blackRank: game?.blackRank, white: game?.white, whiteRank: game?.whiteRank },
    moveNum,
    mover,
    userQuestion: String(userQuestion || '').slice(0, 240),
    hypothesisMoves,
    scoreBefore,
    scoreAfterHypothesis,
    scoreDiffFromBest,
    bestMove,
    bestPv: (bestPv || []).slice(0, 6),
    katagoReplyPv: (continuationPv || []).slice(0, 6),
    captures,
    ownershipImpact: (ownershipImpact || []).map(({ cells, ...rest }) => rest),
  };

  return [
    'You are a warm, precise Go (Baduk) teacher evaluating a student\'s "what-if" variation on the board.',
    'CRITICAL GROUNDING RULES:',
    '1. ONLY cite coordinates, score differences, captures, and ownership swings present in the JSON below.',
    '2. Directly address the student\'s variation (and their question, if provided) in 2-4 crisp plain-English sentences.',
    '3. scoreDiffFromBest <= -4.0 means the variation loses significantly; between -4.0 and -1.5 is a slight loss; > -1.5 is solid/playable.',
    '',
    'Return ONLY valid JSON matching this exact schema:',
    '{',
    '  "verdict": "Solid alternative" | "Playable" | "Slight loss" | "Refuted",',
    '  "explanation": "2-4 clear sentences explaining whether the variation works, how the opponent replies, and what changes on the board."',
    '}',
    '',
    'VARIATION FACT SHEET JSON:',
    JSON.stringify(payload),
  ].join('\n');
}

function parseLooseJson(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1] : trimmed;
  return JSON.parse(candidate);
}

export async function callGeminiJson({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  prompt,
  thinkingLevel = 'low',
  fetchFn = fetch,
  timeoutMs = 30000,
}) {
  if (!apiKey) return null;
  const safeModel = /^[A-Za-z0-9._-]{3,64}$/.test(String(model || '')) ? String(model) : DEFAULT_GEMINI_MODEL;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(safeModel)}:generateContent`;

  const isGemini4 = /^gemini-4-/i.test(safeModel);
  const generationConfig = isGemini4
    ? {
        responseMimeType: 'application/json',
        thinkingConfig: { thinkingLevel: ['low', 'medium', 'high', 'xhigh'].includes(thinkingLevel) ? thinkingLevel : 'low' },
      }
    : {
        temperature: 0.35,
        responseMimeType: 'application/json',
      };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini API failed (${res.status}): ${errText.slice(0, 180)}`);
    }
    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    if (!rawText) throw new Error('Gemini returned an empty response.');
    return parseLooseJson(rawText);
  } finally {
    clearTimeout(timer);
  }
}

export function deterministicWhatIfFallback({ scoreDiffFromBest, continuationPv, captures, ownershipImpact, bestMove }) {
  const verdict = scoreDiffFromBest >= -1.2
    ? 'Solid alternative'
    : scoreDiffFromBest >= -3.5
      ? 'Slight loss'
      : 'Refuted';
  const parts = [];
  if (scoreDiffFromBest >= -1.2) {
    parts.push(`Your variation holds up well (${scoreDiffFromBest >= 0 ? '+' : ''}${scoreDiffFromBest} pts vs KataGo's top choice ${bestMove || ''}).`);
  } else {
    parts.push(`This variation loses ${Math.abs(scoreDiffFromBest).toFixed(1)} pts compared to ${bestMove || 'the best move'}.`);
  }
  if (continuationPv?.length) {
    parts.push(`KataGo's main reply starts with ${continuationPv.slice(0, 4).join(' → ')}.`);
  }
  const topLoss = (ownershipImpact || []).find(c => c.kind === 'loss');
  if (topLoss) {
    parts.push(`The main swing is ${topLoss.pointSwing} pts in the ${topLoss.region}${topLoss.statusFlip === 'MOVER_GROUP_DIED' ? ' (your group comes under lethal pressure)' : ''}.`);
  }
  const caps = [...(captures?.B || []), ...(captures?.W || [])];
  if (caps.length) parts.push(`Stones captured in the sequence: ${caps.slice(0, 6).join(', ')}.`);
  return { verdict, explanation: parts.join(' ') };
}
