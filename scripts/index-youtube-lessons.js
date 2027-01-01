#!/usr/bin/env node
// Offline CLI indexer: fetches YouTube chapters & timestamped transcripts from Go channels
// (Dwyrin, Telegraph Go, Go Magic, or any explicit URLs) and builds data/tsumego/video-lessons.json.
//
// Usage:
//   node scripts/index-youtube-lessons.js
//   node scripts/index-youtube-lessons.js --urls https://www.youtube.com/watch?v=...
//   node scripts/index-youtube-lessons.js --per-channel 12 --out data/tsumego/video-lessons.json

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  YOUTUBE_CHANNELS,
  extractTsumegoSegments,
  classifyVideoSegment,
} from '../src/tsumego-videos.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const TSUMEGO_TITLE_RE = /(tsumego|life\s*(?:&|and)\s*death|tesuji|captur(?:e|ing)\s*race|semeai|snapback|throw[- ]?in|ko\b|seki|endgame|yose|vital\s*point|squeeze|ladder|net\b|geta|101weiqi|puzzle|problem|dead\s*shape|l[- ]?group|nakade|kill|live|basics|connect|cut|shape)/i;

const SEARCH_QUERIES = [
  'tsumego life and death',
  'tesuji capturing race semeai',
  'ko seki endgame yose',
  'cut connect ladder net shape',
  'life or death problems',
];

function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBalancedJson(html, marker) {
  const idx = html.indexOf(marker);
  if (idx < 0) return null;
  let start = html.indexOf('{', idx + marker.length);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(html.slice(start, i + 1)); }
          catch { return null; }
        }
      }
    }
  }
  return null;
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: {
      'user-agent': UA,
      'accept-language': 'en-US,en;q=0.9',
      cookie: 'CONSENT=YES+cb.20210328-17-p0.en+FX+999',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.text();
}

function collectVideoRenderers(obj, out = []) {
  if (!obj || typeof obj !== 'object') return out;
  if (Array.isArray(obj)) {
    for (const item of obj) collectVideoRenderers(item, out);
    return out;
  }
  if (obj.videoRenderer?.videoId) {
    const vr = obj.videoRenderer;
    const title = vr.title?.runs?.map((r) => r.text).join('') || vr.title?.simpleText || '';
    const lengthText = vr.lengthText?.simpleText || '';
    out.push({ videoId: vr.videoId, title, lengthText });
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') collectVideoRenderers(val, out);
  }
  return out;
}

async function discoverChannelVideos(channel, maxVideos = 10) {
  const found = new Map();

  // 1) Search directly within the channel for tsumego/tesuji/semeai/ko/endgame topics
  for (const q of SEARCH_QUERIES) {
    try {
      const html = await fetchText(`${channel.url}/search?query=${encodeURIComponent(q)}`);
      const init = extractBalancedJson(html, 'var ytInitialData =');
      for (const v of collectVideoRenderers(init)) {
        if (!v.videoId || found.has(v.videoId)) continue;
        // Skip shorts (< 60s) or live streams
        if (v.lengthText && !v.lengthText.includes(':')) continue;
        found.set(v.videoId, v);
      }
    } catch (err) {
      console.warn(`  [warn] channel search failed (${channel.name}, "${q}"): ${err.message}`);
    }
  }

  // 2) Also grab recent uploads from /videos tab
  try {
    const html = await fetchText(`${channel.url}/videos`);
    const init = extractBalancedJson(html, 'var ytInitialData =');
    for (const v of collectVideoRenderers(init)) {
      if (!v.videoId || found.has(v.videoId)) continue;
      if (TSUMEGO_TITLE_RE.test(v.title)) found.set(v.videoId, v);
    }
  } catch (err) {
    console.warn(`  [warn] videos tab failed (${channel.name}): ${err.message}`);
  }

  // Rank candidates by title relevance so we index the strongest tactical teaching videos first
  const list = [...found.values()].map((v) => {
    const cls = classifyVideoSegment({ title: v.title, chapter: v.title, text: '' });
    return { ...v, titleScore: (cls?.signalScore || 0) + (TSUMEGO_TITLE_RE.test(v.title) ? 4 : 0) };
  });
  list.sort((a, b) => b.titleScore - a.titleScore);
  return list.slice(0, maxVideos);
}

function extractChaptersFromInitialData(initData, durationSec) {
  const markers = [];
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.chapterRenderer) {
      const cr = node.chapterRenderer;
      const label = cr.title?.simpleText || cr.title?.runs?.map((r) => r.text).join('') || '';
      const startSec = Math.floor((Number(cr.timeRangeStartMillis) || 0) / 1000);
      if (label) markers.push({ startSec, label: label.trim() });
    }
    for (const v of Object.values(node)) {
      if (v && typeof v === 'object') walk(v);
    }
  }
  walk(initData);
  if (markers.length < 2) return [];
  markers.sort((a, b) => a.startSec - b.startSec);
  const dedup = [];
  for (const m of markers) {
    if (!dedup.length || m.startSec > dedup[dedup.length - 1].startSec) dedup.push(m);
  }
  return dedup.map((ch, idx) => ({
    startSec: ch.startSec,
    endSec: idx + 1 < dedup.length ? dedup[idx + 1].startSec : (durationSec || ch.startSec + 180),
    label: ch.label,
  }));
}

async function fetchTranscriptCues(playerResp) {
  const tracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!Array.isArray(tracks) || !tracks.length) return [];
  const track = tracks.find((t) => t.languageCode === 'en' && t.kind !== 'asr')
    || tracks.find((t) => t.languageCode === 'en')
    || tracks.find((t) => String(t.languageCode || '').startsWith('en'))
    || tracks[0];
  if (!track?.baseUrl) return [];

  // Try json3 first for crisp timestamps
  try {
    const jsonUrl = track.baseUrl.includes('fmt=') ? track.baseUrl : `${track.baseUrl}&fmt=json3`;
    const raw = await fetchText(jsonUrl);
    if (raw.trim().startsWith('{')) {
      const data = JSON.parse(raw);
      const cues = [];
      for (const ev of data.events || []) {
        if (!Array.isArray(ev.segs)) continue;
        const text = decodeHtmlEntities(ev.segs.map((s) => s.utf8 || '').join(''));
        if (!text) continue;
        cues.push({
          startSec: (Number(ev.tStartMs) || 0) / 1000,
          durSec: (Number(ev.dDurationMs) || 3000) / 1000,
          text,
        });
      }
      if (cues.length) return cues;
    }
  } catch { /* fall through to XML */ }

  try {
    const xml = await fetchText(track.baseUrl);
    const cues = [];
    for (const m of xml.matchAll(/<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g)) {
      const text = decodeHtmlEntities(m[3]);
      if (!text) continue;
      cues.push({ startSec: Number(m[1]), durSec: Number(m[2] || 3), text });
    }
    return cues;
  } catch {
    return [];
  }
}

async function inspectVideo(videoId, channelMeta = null) {
  const html = await fetchText(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`);
  const player = extractBalancedJson(html, 'var ytInitialPlayerResponse =');
  const initData = extractBalancedJson(html, 'var ytInitialData =');
  const details = player?.videoDetails;
  if (!details?.videoId) return null;

  const durationSec = Number(details.lengthSeconds) || 0;
  // Skip shorts and short channel announcements/promos
  if (durationSec > 0 && durationSec < 120) return [];
  if (/(#shorts|\bis\s+out!|\bannouncement\b)/i.test(details.title || '')) return [];
  const micro = player?.microformat?.playerMicroformatRenderer;
  const publishedAt = micro?.publishDate || micro?.uploadDate || '';
  const channelName = channelMeta?.name || details.author || 'Go YouTube';
  const channelId = channelMeta?.id || String(details.author || 'youtube').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const chapters = extractChaptersFromInitialData(initData, durationSec);
  const cues = await fetchTranscriptCues(player);

  return extractTsumegoSegments({
    videoId: details.videoId,
    channelId,
    channelName,
    title: details.title || '',
    description: details.shortDescription || '',
    durationSec,
    publishedAt,
    chapters,
    cues,
    maxSegments: 5,
  });
}

function parseVideoId(input) {
  const m = String(input || '').match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/)
    || String(input || '').match(/^([A-Za-z0-9_-]{11})$/);
  return m ? m[1] : null;
}

async function main() {
  const args = process.argv.slice(2);
  let perChannel = 8;
  let outPath = 'data/tsumego/video-lessons.json';
  const explicitUrls = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--per-channel' && args[i + 1]) perChannel = Math.max(1, Number(args[++i]) || 8);
    else if (args[i] === '--out' && args[i + 1]) outPath = args[++i];
    else if (args[i] === '--urls') {
      while (args[i + 1] && !args[i + 1].startsWith('--')) explicitUrls.push(args[++i]);
    }
  }

  const allSegments = [];
  const indexedVideos = new Set();

  if (explicitUrls.length) {
    console.log(`Indexing ${explicitUrls.length} explicit YouTube URLs…`);
    for (const url of explicitUrls) {
      const vid = parseVideoId(url);
      if (!vid || indexedVideos.has(vid)) continue;
      indexedVideos.add(vid);
      try {
        const segs = await inspectVideo(vid);
        if (segs?.length) {
          allSegments.push(...segs);
          console.log(`  + ${vid}: ${segs.length} segments`);
        }
      } catch (err) {
        console.warn(`  ! ${vid}: ${err.message}`);
      }
    }
  } else {
    for (const ch of YOUTUBE_CHANNELS) {
      console.log(`\nDiscovering videos on ${ch.name} (${ch.handle})…`);
      const vids = await discoverChannelVideos(ch, perChannel);
      console.log(`  Found ${vids.length} candidate videos`);
      for (const v of vids) {
        if (indexedVideos.has(v.videoId)) continue;
        indexedVideos.add(v.videoId);
        try {
          const segs = await inspectVideo(v.videoId, ch);
          if (segs?.length) {
            allSegments.push(...segs);
            console.log(`  ✓ [${segs.length} clips · ${segs[0].source}] ${v.title.slice(0, 72)}`);
          } else {
            console.log(`  · [0 clips] ${v.title.slice(0, 72)}`);
          }
        } catch (err) {
          console.warn(`  ! ${v.videoId}: ${err.message}`);
        }
      }
    }
  }

  const byCategory = {};
  for (const s of allSegments) {
    byCategory[s.category] = (byCategory[s.category] || 0) + 1;
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    channels: YOUTUBE_CHANNELS,
    totalVideos: new Set(allSegments.map((s) => s.videoId)).size,
    totalSegments: allSegments.length,
    categoryCounts: byCategory,
    segments: allSegments,
  };

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`\nWrote ${payload.totalSegments} timestamped clips across ${payload.totalVideos} videos to ${outPath}`);
  console.log('Category breakdown:', byCategory);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
