import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  YOUTUBE_CHANNELS,
  formatTimestamp,
  youtubeTimestampUrl,
  youtubeEmbedUrl,
  parseChaptersFromDescription,
  classifyVideoSegment,
  extractTsumegoSegments,
  matchVideosForContext,
} from '../src/tsumego-videos.js';
import { TSUMEGO_CATEGORIES } from '../src/tsumego-categories.js';
import { parseIsoDuration, parseVideoId } from '../scripts/index-youtube-lessons.js';

const videoCatalog = JSON.parse(
  fs.readFileSync(new URL('../data/tsumego/video-lessons.json', import.meta.url), 'utf8'),
);

test('timestamp formatting and YouTube URL helpers produce valid watch & embed links', () => {
  assert.equal(formatTimestamp(0), '0:00');
  assert.equal(formatTimestamp(258), '4:18');
  assert.equal(formatTimestamp(3665), '1:01:05');
  assert.equal(youtubeTimestampUrl('kUBO9T0CxSM', 171), 'https://www.youtube.com/watch?v=kUBO9T0CxSM&t=171s');
  assert.equal(youtubeEmbedUrl('kUBO9T0CxSM', 171), 'https://www.youtube-nocookie.com/embed/kUBO9T0CxSM?start=171&autoplay=1&rel=0');
});

test('parseChaptersFromDescription parses mm:ss and h:mm:ss timestamps cleanly', () => {
  const desc = `
    0:00 Intro
    1:15 Corner capturing race basics
    05:42 Throw-in to falsify the eye
    1:02:10 Ko fight for life
  `;
  const chapters = parseChaptersFromDescription(desc, 4200);
  assert.equal(chapters.length, 4);
  assert.deepEqual(chapters[1], { startSec: 75, endSec: 342, label: 'Corner capturing race basics' });
  assert.equal(chapters[3].startSec, 3730);
  assert.equal(chapters[3].endSec, 4200);
});

test('extractTsumegoSegments filters out intro/promo chapters and classifies tactical concepts', () => {
  const segs = extractTsumegoSegments({
    videoId: 'abc12345678',
    channelId: 'go-magic',
    channelName: 'Go Magic',
    title: 'Mastering Life & Death in the Corner',
    description: `
      0:00 Introduction and channel news
      0:45 Bent four in the corner - how to kill
      3:20 Go Magic learning resources
      4:00 Snapback and ko fight for life
    `,
    durationSec: 420,
  });
  assert.equal(segs.length, 2);
  assert.equal(segs[0].startSec, 45);
  assert.equal(segs[0].category, 'ld-kill');
  assert.ok(segs[0].concepts.includes('Bent four'));
  assert.equal(segs[1].startSec, 240);
  assert.equal(segs[1].category, 'ko-seki');
  assert.ok(segs[1].concepts.includes('Snapback'));
});

test('extractTsumegoSegments scans transcript cues when no chapters are present', () => {
  const cues = [
    { startSec: 10, durSec: 5, text: 'Welcome everyone to today game review.' },
    { startSec: 120, durSec: 8, text: 'Here we have a classic capturing race semeai with shortage of liberties.' },
    { startSec: 130, durSec: 8, text: 'Notice the squeeze tesuji strips away the outside liberties to win the capturing race.' },
    { startSec: 300, durSec: 5, text: 'Thanks for watching and see you next time.' },
  ];
  const segs = extractTsumegoSegments({
    videoId: 'xyz98765432',
    channelId: 'dwyrin',
    channelName: 'Dwyrin',
    title: 'Ranked Game Review',
    durationSec: 360,
    cues,
  });
  assert.equal(segs.length, 1);
  assert.equal(segs[0].source, 'transcript');
  assert.equal(segs[0].category, 'semeai');
  assert.equal(segs[0].startSec, 120);
});

test('bundled video-lessons.json covers Dwyrin, Telegraph Go, Go Magic and all 8 tactical categories', () => {
  assert.ok(Array.isArray(videoCatalog.segments) && videoCatalog.segments.length >= 40);
  const channelsPresent = new Set(videoCatalog.segments.map((s) => s.channelId));
  for (const ch of YOUTUBE_CHANNELS) {
    assert.ok(channelsPresent.has(ch.id), `Missing channel ${ch.id} in video-lessons.json`);
  }
  const catsPresent = new Set(videoCatalog.segments.map((s) => s.category));
  for (const cat of TSUMEGO_CATEGORIES) {
    assert.ok(catsPresent.has(cat.id), `Missing category ${cat.id} in video-lessons.json`);
  }
  for (const seg of videoCatalog.segments) {
    assert.match(seg.videoId, /^[A-Za-z0-9_-]{11}$/);
    assert.ok(Number.isInteger(seg.startSec) && seg.startSec >= 0);
    assert.ok(typeof seg.topic === 'string' && seg.topic.length > 0);
  }
});

test('matchVideosForContext filters by category, boosts motif matches, and prioritizes player weaknesses', () => {
  const semeaiMatches = matchVideosForContext(videoCatalog.segments, {
    category: 'semeai',
    motifs: ['throw-in', 'capture'],
    limit: 4,
  });
  assert.ok(semeaiMatches.length >= 2);
  assert.ok(semeaiMatches.every((m) => m.category === 'semeai' || (m.secondaryCategories || []).includes('semeai')));

  const weakMatches = matchVideosForContext(videoCatalog.segments, {
    profile: {
      hasGameData: true,
      topWeakCategories: [{ id: 'ko-seki', weaknessScore: 92 }],
    },
    limit: 5,
  });
  assert.ok(weakMatches.length >= 3);
  assert.equal(weakMatches[0].category, 'ko-seki');
  assert.ok(weakMatches[0].matchReasons.some((r) => r.includes('#1 weakness')));
});

test('YouTube Data API v3 helpers parse ISO 8601 durations and video IDs cleanly', () => {
  assert.equal(parseIsoDuration('PT5M51S'), 351);
  assert.equal(parseIsoDuration('PT1H2M3S'), 3723);
  assert.equal(parseIsoDuration('PT45S'), 45);
  assert.equal(parseVideoId('https://www.youtube.com/watch?v=kUBO9T0CxSM&t=44s'), 'kUBO9T0CxSM');
  assert.equal(parseVideoId('https://youtu.be/FPU7jvTWbrw'), 'FPU7jvTWbrw');
  assert.equal(parseVideoId('not-a-valid-id'), null);
});
