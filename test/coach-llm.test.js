import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compactFactSheetForPrompt,
  buildReviewPrompt,
  buildWhatIfPrompt,
  callGeminiJson,
  deterministicWhatIfFallback,
} from '../src/coach-llm.js';

test('compactFactSheetForPrompt strips verbose ownership cells while keeping verified facts', () => {
  const report = {
    game: { black: 'djmacovei', blackRank: '7k', white: 'opp', whiteRank: '7k' },
    targetPlayer: 'djmacovei',
    targetColor: 'Black',
    phases: { Opening: { moves: 25, totalLoss: 10, avgLoss: 0.4, bigMistakes: 0 } },
    moments: [
      {
        moveNum: 115,
        phase: 'Middlegame',
        mover: 'Black',
        scoreLoss: 18.7,
        conceptTags: ['LIFE_AND_DEATH'],
        played: { gtp: 'L16', region: 'Top side', refutationPv: ['S12', 'D19'], refutationCaptures: { B: ['D18'], W: [] } },
        best: { gtp: 'E19', region: 'Top-Left corner', pv: ['E19', 'S12'], captures: { B: [], W: ['E18'] } },
        ownershipClusters: [
          { region: 'Top-Left corner', kind: 'loss', pointSwing: 17.3, statusFlip: 'MOVER_GROUP_DIED', cells: [[0, 0, 0.7], [1, 0, 0.8]] },
        ],
      },
    ],
  };

  const compact = compactFactSheetForPrompt(report);
  assert.equal(compact.moments[0].ownershipClusters[0].cells, undefined);
  assert.equal(compact.moments[0].ownershipClusters[0].statusFlip, 'MOVER_GROUP_DIED');

  const prompt = buildReviewPrompt(report);
  assert.match(prompt, /CRITICAL GROUNDING RULES/);
  assert.match(prompt, /"E18"/);
  assert.doesNotMatch(prompt, /\[0,0,0\.7\]/);
});

test('callGeminiJson calls Gemini generateContent and parses fenced JSON cleanly', async () => {
  let calledUrl = '';
  let calledKey = '';
  const fakeFetch = async (url, init) => {
    calledUrl = url;
    calledKey = init.headers['x-goog-api-key'];
    return Response.json({
      candidates: [{
        content: {
          parts: [{ text: '```json\n{"verdict":"Refuted","explanation":"White cuts at Q14."}\n```' }],
        },
      }],
    });
  };

  const prompt = buildWhatIfPrompt({
    game: { black: 'djmacovei', white: 'opp' },
    moveNum: 42,
    mover: 'Black',
    hypothesisMoves: ['R15'],
    scoreBefore: 2.0,
    scoreAfterHypothesis: -4.5,
    scoreDiffFromBest: -6.5,
    bestMove: 'Q15',
    bestPv: ['Q15', 'R14'],
    continuationPv: ['Q14', 'P14'],
    captures: { B: [], W: [] },
    ownershipImpact: [],
    userQuestion: 'Does R15 work?',
  });

  const out = await callGeminiJson({ apiKey: 'test-key-123', model: 'gemini-3.5-flash-lite', prompt, fetchFn: fakeFetch });
  assert.match(calledUrl, /models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(calledKey, 'test-key-123');
  assert.equal(out.verdict, 'Refuted');
  assert.match(out.explanation, /Q14/);
});

test('deterministicWhatIfFallback produces crisp grounded verdict without LLM', () => {
  const fb = deterministicWhatIfFallback({
    scoreDiffFromBest: -8.2,
    bestMove: 'E19',
    continuationPv: ['D19', 'E13'],
    captures: { B: ['D18'], W: [] },
    ownershipImpact: [{ region: 'Top-Left corner', kind: 'loss', pointSwing: 12.1, statusFlip: 'MOVER_GROUP_DIED' }],
  });
  assert.equal(fb.verdict, 'Refuted');
  assert.match(fb.explanation, /8\.2 pts/);
  assert.match(fb.explanation, /D19 → E13/);
  assert.match(fb.explanation, /Top-Left corner/);
});
