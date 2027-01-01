// Go YouTube tsumego timestamp parser, tactical classifier, and lesson-to-weakness matcher
import { TSUMEGO_CATEGORY_MAP, MOTIF_LABELS } from './tsumego-categories.js';

export const YOUTUBE_CHANNELS = [
  { id: 'dwyrin', name: 'Dwyrin', handle: '@dwyrin', url: 'https://www.youtube.com/@dwyrin' },
  { id: 'telegraph-go', name: 'Telegraph Go', handle: '@TelegraphGo', url: 'https://www.youtube.com/@TelegraphGo' },
  { id: 'go-magic', name: 'Go Magic', handle: '@GoMagic', url: 'https://www.youtube.com/@GoMagic' },
];

// Tactical keyword lexicons mapped to our 8 categories + Go motifs
const CATEGORY_RULES = [
  {
    id: 'ko-seki',
    patterns: [
      /\bko\s*(fight|threat|for\s+life|to\s+live|to\s+kill|shape|tesuji|step|approach)\b/i,
      /\b(double\s+ko|approach\s+ko|direct\s+ko|ten\s+thousand\s+year\s+ko|mannenko)\b/i,
      /\b(seki|mutual\s+life|snapback|under\s+the\s+stones|ishi\s*no\s*shita)\b/i,
      /\b(ko|seki)\b/i,
    ],
    weights: [5, 5, 5, 2],
  },
  {
    id: 'semeai',
    patterns: [
      /\b(capturing\s+races?|capture\s+races?|semeai|liberty\s+races?)\b/i,
      /\b(eye\s+vs\.?\s+no\s+eye|big\s+eye\s+vs\.?\s+small\s+eye|inside\s+liberties|shared\s+liberties|outside\s+liberties)\b/i,
      /\b(fill\s+(?:the\s+)?liberties|shortage\s+of\s+liberties|damezumari|liberty\s+shortage|squeeze\s+tesuji)\b/i,
    ],
    weights: [6, 5, 4],
  },
  {
    id: 'endgame',
    patterns: [
      /\b(endgame|yose|monkey\s+jump|first[- ]line\s+hane|clamp\s+in\s+the\s+endgame)\b/i,
      /\b(double\s+sente|reverse\s+sente|gote\s+endgame|endgame\s+tesuji)\b/i,
    ],
    weights: [6, 5],
  },
  {
    id: 'ld-kill',
    patterns: [
      /\b(kill(?:ing)?\s+(?:the\s+)?(?:corner|group|shape|white|black)|how\s+to\s+kill|reduce\s+(?:and\s+)?kill)\b/i,
      /\b(dead\s+shapes?|killable|nakade|bulky\s+five|rabbitty\s+six|flower\s+six|bent\s+four|l[- ]?group|tripod|comb\s+formation|carpenter'?s?\s+square|j[- ]?group)\b/i,
      /\b(falsify\s+(?:the\s+)?eye|false\s+eye|destroy\s+(?:the\s+)?eyes?|deny\s+two\s+eyes|eye[- ]stealing)\b/i,
      /\b(placement\s+to\s+kill|vital\s+point\s+to\s+kill|throw[- ]in\s+to\s+kill)\b/i,
    ],
    weights: [5, 5, 4, 5],
  },
  {
    id: 'ld-live',
    patterns: [
      /\b(make\s+(?:two\s+)?eyes?|how\s+to\s+live|living\s+(?:in\s+the\s+corner|shape|group)|keep\s+(?:your\s+)?stones?\s+alive|stay\s+alive)\b/i,
      /\b(eye\s+space|expand\s+(?:the\s+)?eye|maximize\s+eye\s+space|two\s+eyes?|alive\s+in\s+the\s+corner)\b/i,
      /\b(life\s+and\s+death|life\s*&\s*death|tsumego)\b/i,
    ],
    weights: [5, 4, 2.5],
  },
  {
    id: 'capture',
    patterns: [
      /\b(ladder|shicho|net\s+tesuji|geta|loose\s+ladder|crane'?s?\s+nest|tombstone\s+squeeze|rolling\s+pack|wheel\s+capture)\b/i,
      /\b(capture\s+(?:the\s+)?cutting\s+stones?|capturing\s+tesuji|how\s+to\s+capture)\b/i,
    ],
    weights: [5, 4],
  },
  {
    id: 'connect-cut',
    patterns: [
      /\b(connect(?:ing|ion)?\s+(?:underneath|under|your\s+stones|groups?|tesuji)|bridge\s+under|watari|bamboo\s+joint|tiger'?s?\s+mouth)\b/i,
      /\b(cut(?:ting)?\s+(?:tesuji|through|apart|point|the\s+knight'?s?\s+move)|cross[- ]cut|peep|wedge\s+cut|splitting\s+groups?)\b/i,
      /\b(connect\s+and\s+cut|cut\s+or\s+connect)\b/i,
    ],
    weights: [5, 4, 5],
  },
  {
    id: 'shape-tesuji',
    patterns: [
      /\b(tesuji|vital\s+point|wedge|clamp|hane\s+at\s+the\s+head|throw[- ]in|sacrifice\s+tesuji|double\s+hane|nose\s+tesuji|belly\s+attachment|empty\s+triangle)\b/i,
      /\b(good\s+shape|bad\s+shape|shape\s+point|fighting\s+tesuji|brilliant\s+move|tactical\s+move)\b/i,
    ],
    weights: [3.5, 3],
  },
];

const MOTIF_RULES = [
  { id: 'throw-in', pattern: /\b(throw[- ]?in|sacrifice|under\s+the\s+stones|squeeze|tombstone)\b/i },
  { id: 'ko-snapback', pattern: /\b(ko\b|snapback|seki)\b/i },
  { id: 'cut', pattern: /\b(cut|cutting|cross[- ]?cut|wedge|split)\b/i },
  { id: 'connect', pattern: /\b(connect|connection|bridge\s+under|watari|bamboo\s+joint|link\s+up)\b/i },
  { id: 'capture', pattern: /\b(capture|capturing|atari|ladder|net\b|geta|crane'?s?\s+nest|libert(?:y|ies))\b/i },
  { id: 'edge-vital', pattern: /\b(first[- ]line|second[- ]line|1-2\s+point|2-1\s+point|monkey\s+jump|corner|edge|haning\s+on\s+the\s+first)\b/i },
  { id: 'trap-prone', pattern: /\b(trap|mistake|trick|blunder|common\s+error|fails?|refut|doesn'?t\s+work)\b/i },
];

const CONCEPT_PATTERNS = [
  ['L-group', /\bl[- ]?group\b/i],
  ['Bent four', /\bbent\s+four\b/i],
  ['Bulky five', /\bbulky\s+five\b/i],
  ['Rabbitty six', /\b(rabbitty|flower)\s+six\b/i],
  ['Nakade', /\bnakade\b/i],
  ['Throw-in', /\bthrow[- ]?in\b/i],
  ['Snapback', /\bsnapback\b/i],
  ['Squeeze', /\b(squeeze|tombstone)\b/i],
  ['Under the stones', /\bunder\s+the\s+stones\b/i],
  ['Monkey jump', /\bmonkey\s+jump\b/i],
  ['Crane\'s nest', /\bcrane'?s?\s+nest\b/i],
  ['Ladder / Net', /\b(ladder|shicho|geta|\bnet\b)\b/i],
  ['False eye', /\bfalse\s+eye\b/i],
  ['Vital point', /\bvital\s+point|key\s+point\b/i],
  ['Liberty shortage', /\b(damezumari|shortage\s+of\s+liberties|liberty\s+shortage)\b/i],
  ['Ko fight', /\bko\b/i],
  ['Seki', /\bseki\b/i],
  ['Clamp / Wedge', /\b(clamp|wedge)\b/i],
  ['Bridge under', /\b(bridge\s+under|connect\s+under|watari)\b/i],
  ['Semeai', /\b(semeai|capturing\s+race|capture\s+race)\b/i],
  ['101weiqi', /\b101\s*weiqi\b/i],
];

export function formatTimestamp(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function youtubeTimestampUrl(videoId, startSec = 0) {
  const s = Math.max(0, Math.floor(Number(startSec) || 0));
  return s > 0
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${s}s`
    : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

export function youtubeEmbedUrl(videoId, startSec = 0) {
  const s = Math.max(0, Math.floor(Number(startSec) || 0));
  const qs = s > 0 ? `?start=${s}&autoplay=1&rel=0` : '?autoplay=1&rel=0';
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}${qs}`;
}

/**
 * Parse timestamped chapters (e.g. "03:15 Throw-in Tesuji" or "1:02:10 - Ko Fight") from a YouTube description.
 */
export function parseChaptersFromDescription(description = '', durationSec = 0) {
  if (!description || typeof description !== 'string') return [];
  const lines = description.split(/\r?\n/);
  const raw = [];
  const lineRe = /^\s*(?:[-•*]\s*)?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*(?:[-–—:|]\s*)?(.+?)\s*$/;

  for (const line of lines) {
    const m = line.match(lineRe);
    if (!m) continue;
    const h = m[1] ? Number(m[1]) : 0;
    const min = Number(m[2]);
    const sec = Number(m[3]);
    if (min >= 60 || sec >= 60) continue;
    const startSec = h * 3600 + min * 60 + sec;
    const label = m[4].replace(/\s+/g, ' ').trim();
    if (!label || label.length < 2) continue;
    raw.push({ startSec, label: label.slice(0, 140) });
  }

  // Must be monotonically increasing and have at least 2 entries
  if (raw.length < 2) return [];
  const clean = [];
  for (const ch of raw) {
    if (clean.length && ch.startSec <= clean[clean.length - 1].startSec) continue;
    if (durationSec > 0 && ch.startSec >= durationSec) continue;
    clean.push(ch);
  }
  if (clean.length < 2) return [];

  return clean.map((ch, idx) => ({
    startSec: ch.startSec,
    endSec: idx + 1 < clean.length ? clean[idx + 1].startSec : (durationSec || ch.startSec + 180),
    label: ch.label,
  }));
}

/**
 * Classify text (video title + chapter/transcript snippet) into one of our 8 tactical categories,
 * motif tags, named Go concepts, and tactical signal score.
 */
export function classifyVideoSegment({ title = '', chapter = '', text = '' } = {}) {
  const titleText = `${title} ${chapter}`.trim();
  const fullText = `${titleText} ${text}`.trim();
  if (!fullText) return null;

  const scores = {};
  for (const rule of CATEGORY_RULES) {
    let s = 0;
    for (let i = 0; i < rule.patterns.length; i++) {
      const re = rule.patterns[i];
      const w = rule.weights[i];
      if (re.test(chapter)) s += w * 1.9;
      else if (re.test(title)) s += w * 1.2;
      const matches = text.match(new RegExp(re.source, 'gi'));
      if (matches?.length) s += Math.min(w * 2.2, w * (0.8 + 0.45 * matches.length));
    }
    scores[rule.id] = s;
  }

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [topCat, topScore] = ranked[0] || ['shape-tesuji', 0];
  if (topScore < 3.0) return null;

  const motifs = [];
  for (const m of MOTIF_RULES) {
    if (m.pattern.test(fullText)) motifs.push(m.id);
  }

  const concepts = [];
  for (const [name, re] of CONCEPT_PATTERNS) {
    if (re.test(fullText)) concepts.push(name);
  }

  const secondaryCategories = ranked
    .slice(1, 3)
    .filter(([, sc]) => sc >= Math.max(3.5, topScore * 0.55))
    .map(([id]) => id);

  return {
    category: topCat,
    categoryLabel: TSUMEGO_CATEGORY_MAP[topCat]?.label || topCat,
    categoryShort: TSUMEGO_CATEGORY_MAP[topCat]?.shortLabel || topCat,
    secondaryCategories,
    motifs: motifs.slice(0, 5),
    concepts: concepts.slice(0, 4),
    signalScore: Math.round(topScore * 10) / 10,
  };
}

function isIntroOrOutroLabel(label = '') {
  const s = label.trim();
  return /^(intro(duction)?\b|outro\b|sponsor|patrons?|thanks|conclusion\b|wrap[- ]?up|channel\s+(news|update)|merch|subscribe|welcome|announcements?)/i.test(s)
    || /\b(learning\s+resources|channel\s+news|patreon|promo|discount|course\s+announcement|advertisement|go\s+magic\s+platform)\b/i.test(s);
}

/**
 * Extract timestamped tsumego/tactical clips from a video's chapters and/or transcript cues.
 * cues: [{ startSec, durSec, text }]
 */
export function extractTsumegoSegments({
  videoId,
  channelId,
  channelName,
  title,
  description = '',
  durationSec = 0,
  publishedAt = '',
  chapters = null,
  cues = [],
  maxSegments = 6,
} = {}) {
  const parsedChapters = Array.isArray(chapters) && chapters.length
    ? chapters
    : parseChaptersFromDescription(description, durationSec);

  const candidates = [];

  // 1) Prefer YouTube chapters when available (crisp, creator-authored boundaries!)
  if (parsedChapters.length >= 2) {
    for (const ch of parsedChapters) {
      if (isIntroOrOutroLabel(ch.label)) continue;
      // Gather transcript text inside this chapter window
      const sliceText = cues
        .filter((c) => c.startSec >= ch.startSec - 2 && c.startSec < ch.endSec)
        .map((c) => c.text)
        .join(' ')
        .slice(0, 1200);
      const cls = classifyVideoSegment({ title, chapter: ch.label, text: sliceText });
      if (!cls) continue;
      const snippet = buildSnippet(sliceText, ch.label);
      candidates.push({
        id: `${videoId}_${ch.startSec}`,
        videoId,
        channelId,
        channelName,
        videoTitle: title,
        publishedAt: String(publishedAt || '').slice(0, 10),
        startSec: Math.floor(ch.startSec),
        endSec: Math.floor(ch.endSec),
        timestampLabel: formatTimestamp(ch.startSec),
        topic: ch.label,
        summary: snippet,
        source: 'chapter',
        ...cls,
      });
    }
  }

  // 2) If no chapters (or chapters missed tactical moments in transcript), scan rolling 60s transcript windows
  if (!candidates.length && cues.length) {
    const windowSec = 60;
    const stepSec = 45;
    const totalEnd = durationSec || (cues[cues.length - 1].startSec + 30);

    for (let t = 0; t < totalEnd; t += stepSec) {
      const winCues = cues.filter((c) => c.startSec >= t && c.startSec < t + windowSec);
      if (!winCues.length) continue;
      const text = winCues.map((c) => c.text).join(' ');
      if (text.length < 40) continue;
      // Score strictly against window text (don't let title alone create false positives everywhere)
      const cls = classifyVideoSegment({ title: '', chapter: '', text });
      if (!cls || cls.signalScore < 6.0) continue;

      const startSec = Math.max(0, Math.floor(winCues[0].startSec));
      const endSec = Math.min(totalEnd, Math.floor(winCues[winCues.length - 1].startSec + 20));
      const topic = cls.concepts.length
        ? `${cls.categoryShort}: ${cls.concepts.slice(0, 2).join(' & ')}`
        : `${cls.categoryLabel} study`;

      // Merge adjacent windows of same category within 75s
      const prev = candidates[candidates.length - 1];
      if (prev && startSec - prev.startSec < 90 && prev.category === cls.category) {
        if (cls.signalScore > prev.signalScore) {
          prev.signalScore = cls.signalScore;
          prev.concepts = [...new Set([...prev.concepts, ...cls.concepts])].slice(0, 4);
          prev.motifs = [...new Set([...prev.motifs, ...cls.motifs])].slice(0, 5);
          prev.summary = buildSnippet(text, prev.topic);
        }
        prev.endSec = Math.max(prev.endSec, endSec);
      } else {
        candidates.push({
          id: `${videoId}_${startSec}`,
          videoId,
          channelId,
          channelName,
          videoTitle: title,
          publishedAt: String(publishedAt || '').slice(0, 10),
          startSec,
          endSec,
          timestampLabel: formatTimestamp(startSec),
          topic,
          summary: buildSnippet(text, topic),
          source: 'transcript',
          ...cls,
        });
      }
    }
  }

  // 3) Fallback: if the video itself is clearly a dedicated tsumego/tesuji video by title+description
  if (!candidates.length) {
    const cls = classifyVideoSegment({ title, chapter: title, text: description.slice(0, 800) });
    if (cls && cls.signalScore >= 6.0) {
      candidates.push({
        id: `${videoId}_0`,
        videoId,
        channelId,
        channelName,
        videoTitle: title,
        publishedAt: String(publishedAt || '').slice(0, 10),
        startSec: 0,
        endSec: Math.floor(durationSec || 0),
        timestampLabel: '0:00',
        topic: title.slice(0, 110),
        summary: buildSnippet(description, title),
        source: 'video',
        ...cls,
      });
    }
  }

  candidates.sort((a, b) => b.signalScore - a.signalScore || a.startSec - b.startSec);
  return candidates.slice(0, maxSegments).sort((a, b) => a.startSec - b.startSec);
}

function buildSnippet(text = '', fallback = '') {
  const cleaned = String(text || '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\[(?:Music|Applause|Laughter)\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length >= 25) {
    return cleaned.length > 160 ? `${cleaned.slice(0, 157).trim()}…` : cleaned;
  }
  return String(fallback || '').slice(0, 160);
}

/**
 * Rank video lesson clips for a given tsumego problem, category, or player weakness profile.
 */
export function matchVideosForContext(segments = [], {
  category = null,
  motifs = [],
  profile = null,
  channelId = 'all',
  limit = 6,
  maxPerVideo = null,
} = {}) {
  const motifSet = new Set(motifs || []);
  const weakMap = new Map(
    (profile?.topWeakCategories || []).map((c, idx) => [c.id, { rank: idx, score: c.weaknessScore || 0 }]),
  );

  const scored = [];
  for (const seg of segments) {
    if (!seg || !seg.videoId) continue;
    if (channelId && channelId !== 'all' && seg.channelId !== channelId) continue;

    let score = Math.min(20, (Number(seg.signalScore) || 5) * 1.4);
    const reasons = [];

    if (category) {
      if (seg.category === category) {
        score += 45;
        reasons.push(`Covers ${seg.categoryShort || category}`);
      } else if ((seg.secondaryCategories || []).includes(category)) {
        score += 22;
        reasons.push(`Touches ${TSUMEGO_CATEGORY_MAP[category]?.shortLabel || category}`);
      } else {
        continue; // When filtering for a specific problem/category, only show matching lessons
      }
    } else if (profile?.hasGameData) {
      const w = weakMap.get(seg.category);
      if (w) {
        score += 35 - w.rank * 6 + Math.round(w.score * 0.15);
        reasons.push(`Targets your #${w.rank + 1} weakness (${seg.categoryShort})`);
      }
    }

    if (motifSet.size) {
      let motifHits = 0;
      for (const m of seg.motifs || []) {
        if (motifSet.has(m)) {
          motifHits++;
          if (reasons.length < 3) reasons.push(MOTIF_LABELS[m] || m);
        }
      }
      score += motifHits * 14;
    }

    if (seg.source === 'chapter') score += 8;
    else if (seg.source === 'transcript') score += 5;

    scored.push({
      ...seg,
      matchScore: Math.round(score),
      matchReasons: reasons.slice(0, 3),
    });
  }

  scored.sort((a, b) => b.matchScore - a.matchScore || b.signalScore - a.signalScore);

  // Diversify so a single video doesn't hog all slots when recommending a handful
  const out = [];
  const perVideo = new Map();
  const perVideoCap = maxPerVideo ?? (category ? 1 : 2);
  for (const item of scored) {
    const cnt = perVideo.get(item.videoId) || 0;
    if (cnt >= perVideoCap) continue;
    perVideo.set(item.videoId, cnt + 1);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}
