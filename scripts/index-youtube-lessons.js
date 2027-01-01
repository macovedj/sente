#!/usr/bin/env node
// Official YouTube Data API v3 indexer for Go tsumego & tactical chapters.
// Uses only sanctioned YouTube Data API v3 endpoints (channels, playlistItems, videos)
// and indexes only public, creator-embeddable videos with chapter timestamps.
//
// Quota cost: ~15–25 units total across 3 channels (free tier = 10,000 units/day).
//
// Usage:
//   YOUTUBE_API_KEY=... node scripts/index-youtube-lessons.js
//   YOUTUBE_API_KEY=... node scripts/index-youtube-lessons.js --per-channel 25
//   YOUTUBE_API_KEY=... node scripts/index-youtube-lessons.js --urls https://www.youtube.com/watch?v=...

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  YOUTUBE_CHANNELS,
  extractTsumegoSegments,
  classifyVideoSegment,
} from '../src/tsumego-videos.js';

const YT_API = 'https://www.googleapis.com/youtube/v3';

const TSUMEGO_TITLE_RE = /(tsumego|life\s*(?:&|and|or)\s*death|tesuji|captur(?:e|ing)\s*race|semeai|snapback|throw[- ]?in|ko\b|seki|endgame|yose|vital\s*point|squeeze|ladder|net\b|geta|101weiqi|puzzle|problem|dead\s*shape|l[- ]?group|nakade|kill|live|basics|connect|cut|shape)/i;

export function parseIsoDuration(iso = '') {
  const m = String(iso).match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return 0;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

export function parseVideoId(input) {
  const m = String(input || '').match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/)
    || String(input || '').match(/^([A-Za-z0-9_-]{11})$/);
  return m ? m[1] : null;
}

async function ytApi(endpoint, params, apiKey) {
  const url = new URL(`${YT_API}/${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  url.searchParams.set('key', apiKey);
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(`YouTube Data API (${endpoint}): ${msg}`);
  }
  return data;
}

async function resolveChannelUploads(channel, apiKey) {
  const handle = String(channel.handle || '').replace(/^@/, '');
  const data = await ytApi('channels', {
    part: 'id,snippet,contentDetails',
    forHandle: handle,
  }, apiKey);
  const item = data.items?.[0];
  if (!item) throw new Error(`Could not resolve YouTube handle @${handle}`);
  return {
    ytChannelId: item.id,
    title: item.snippet?.title || channel.name,
    uploadsPlaylistId: item.contentDetails?.relatedPlaylists?.uploads || '',
  };
}

async function listUploadVideoIds(uploadsPlaylistId, maxScan, apiKey) {
  const ids = [];
  let pageToken = '';
  while (ids.length < maxScan) {
    const page = await ytApi('playlistItems', {
      part: 'contentDetails',
      playlistId: uploadsPlaylistId,
      maxResults: Math.min(50, maxScan - ids.length),
      pageToken,
    }, apiKey);
    for (const item of page.items || []) {
      const vid = item.contentDetails?.videoId;
      if (vid) ids.push(vid);
    }
    pageToken = page.nextPageToken || '';
    if (!pageToken) break;
  }
  return ids;
}

async function fetchVideosMetadata(videoIds, apiKey) {
  const out = [];
  for (let i = 0; i < videoIds.length; i += 50) {
    const batch = videoIds.slice(i, i + 50);
    const data = await ytApi('videos', {
      part: 'snippet,contentDetails,status',
      id: batch.join(','),
    }, apiKey);
    for (const item of data.items || []) out.push(item);
  }
  return out;
}

function indexVideoItem(item, channelMeta = null) {
  const status = item.status || {};
  // Strictly respect creator permissions: only public, embeddable videos
  if (status.privacyStatus !== 'public' || status.embeddable !== true) return [];

  const snippet = item.snippet || {};
  const title = snippet.title || '';
  const description = snippet.description || '';
  const durationSec = parseIsoDuration(item.contentDetails?.duration || '');

  // Skip shorts and brief promo clips
  if (durationSec > 0 && durationSec < 120) return [];
  if (/(#shorts|\bis\s+out!|\bannouncement\b)/i.test(title)) return [];

  const channelName = channelMeta?.name || snippet.channelTitle || 'Go YouTube';
  const channelId = channelMeta?.id
    || String(snippet.channelTitle || 'youtube').toLowerCase().replace(/[^a-z0-9]+/g, '-');

  // Index only creator-authored chapter timestamps from the official API description
  // (never stores full descriptions or third-party transcripts)
  const segs = extractTsumegoSegments({
    videoId: item.id,
    channelId,
    channelName,
    title,
    description,
    durationSec,
    publishedAt: snippet.publishedAt || '',
    cues: [],
    maxSegments: 5,
  });

  // Only keep chapter-sourced clips with crisp creator titles
  return segs
    .filter((s) => s.source === 'chapter')
    .map((s) => ({ ...s, summary: s.topic }));
}

async function main() {
  const apiKey = process.env.YOUTUBE_API_KEY || '';
  if (!apiKey) {
    console.error([
      'Missing YOUTUBE_API_KEY environment variable.',
      'To index Go YouTube chapters via the official YouTube Data API v3 (free 10,000 units/day):',
      '  1. Enable "YouTube Data API v3" in Google Cloud Console.',
      '  2. Create an API key.',
      '  3. Run: YOUTUBE_API_KEY=your_key node scripts/index-youtube-lessons.js',
    ].join('\n'));
    process.exit(1);
  }

  const args = process.argv.slice(2);
  let perChannel = 20;
  let scanDepth = 150;
  let outPath = 'data/tsumego/video-lessons.json';
  const explicitUrls = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--per-channel' && args[i + 1]) perChannel = Math.max(1, Number(args[++i]) || 20);
    else if (args[i] === '--scan-depth' && args[i + 1]) scanDepth = Math.max(10, Number(args[++i]) || 150);
    else if (args[i] === '--out' && args[i + 1]) outPath = args[++i];
    else if (args[i] === '--urls') {
      while (args[i + 1] && !args[i + 1].startsWith('--')) explicitUrls.push(args[++i]);
    }
  }

  const allSegments = [];

  if (explicitUrls.length) {
    const ids = [...new Set(explicitUrls.map(parseVideoId).filter(Boolean))];
    console.log(`Fetching ${ids.length} videos via official YouTube Data API v3…`);
    const items = await fetchVideosMetadata(ids, apiKey);
    for (const item of items) {
      const segs = indexVideoItem(item);
      if (segs.length) {
        allSegments.push(...segs);
        console.log(`  ✓ [${segs.length} chapters] ${item.snippet?.title?.slice(0, 72)}`);
      }
    }
  } else {
    for (const ch of YOUTUBE_CHANNELS) {
      console.log(`\nIndexing ${ch.name} (${ch.handle}) via YouTube Data API v3…`);
      const resolved = await resolveChannelUploads(ch, apiKey);
      if (!resolved.uploadsPlaylistId) {
        console.warn(`  [warn] No uploads playlist for ${ch.name}`);
        continue;
      }
      const uploadIds = await listUploadVideoIds(resolved.uploadsPlaylistId, scanDepth, apiKey);
      const items = await fetchVideosMetadata(uploadIds, apiKey);

      const scored = items
        .map((item) => {
          const title = item.snippet?.title || '';
          const cls = classifyVideoSegment({ title, chapter: title, text: '' });
          const score = (cls?.signalScore || 0) + (TSUMEGO_TITLE_RE.test(title) ? 4 : 0);
          return { item, score };
        })
        .sort((a, b) => b.score - a.score);

      let keptVideos = 0;
      for (const { item } of scored) {
        if (keptVideos >= perChannel) break;
        const segs = indexVideoItem(item, ch);
        if (segs.length) {
          keptVideos++;
          allSegments.push(...segs);
          console.log(`  ✓ [${segs.length} chapters] ${item.snippet?.title?.slice(0, 72)}`);
        }
      }
      console.log(`  Kept ${keptVideos} embeddable chaptered videos from ${ch.name}`);
    }
  }

  const byCategory = {};
  for (const s of allSegments) {
    byCategory[s.category] = (byCategory[s.category] || 0) + 1;
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    sourceApi: 'YouTube Data API v3',
    channels: YOUTUBE_CHANNELS,
    totalVideos: new Set(allSegments.map((s) => s.videoId)).size,
    totalSegments: allSegments.length,
    categoryCounts: byCategory,
    segments: allSegments,
  };

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`\nWrote ${payload.totalSegments} chapter clips across ${payload.totalVideos} videos to ${outPath}`);
  console.log('Category breakdown:', byCategory);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
