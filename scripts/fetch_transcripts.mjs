#!/usr/bin/env node
// Fetches English captions through TranscriptAPI (https://transcriptapi.com) for every video in
// transcripts/videos.json that has no raw file yet, and writes them in the same shape as
// scripts/fetch_captions.py so scripts/talks.mjs reads either source.
// Needs TRANSCRIPTAPI_KEY in the environment or in ~/.config/reinvent2026.env. Safe to rerun.
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const API = 'https://transcriptapi.com/api/v2/youtube/transcript';
const RAW = 'transcripts/raw';
const RETRYABLE = new Set([408, 429, 500, 503]);

function apiKey() {
  if (process.env.TRANSCRIPTAPI_KEY) return process.env.TRANSCRIPTAPI_KEY;
  const file = join(homedir(), '.config', 'reinvent2026.env');
  const line = existsSync(file) && readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith('TRANSCRIPTAPI_KEY='));
  if (!line) throw new Error('TRANSCRIPTAPI_KEY is not set');
  return line.slice('TRANSCRIPTAPI_KEY='.length).trim();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(video, params, key) {
  const url = `${API}?${new URLSearchParams({ video_url: video, send_metadata: 'true', ...params })}`;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return body;
    if (RETRYABLE.has(res.status) && attempt < 5) {
      await sleep(Number(res.headers.get('retry-after')) * 1000 || 2000 * attempt);
      continue;
    }
    return { error: res.status, code: body.code, detail: body.detail };
  }
}

// Human-made captions first: they are punctuated and spelled right. Auto captions only as a fallback.
async function fetchVideo(video, key) {
  const manual = await request(video, { language: 'en', language_fallback: 'false' }, key);
  if (!manual.error) return { kind: 'manual', body: manual };
  if (manual.error !== 404) return { failed: manual };
  const auto = await request(video, { language: 'asr-en' }, key);
  return auto.error ? { failed: auto } : { kind: 'auto', body: auto };
}

function toRaw(video, kind, body) {
  return {
    video,
    title: body.metadata?.title ?? null,
    channel: body.metadata?.author_name ?? null,
    duration: body.length_seconds ?? null,
    uploadDate: null,
    captionKind: kind,
    captionLang: body.language,
    source: 'transcriptapi',
    events: body.transcript.map((s) => ({
      tStartMs: Math.round(s.start * 1000),
      dDurationMs: Math.round(s.duration * 1000),
      segs: [{ utf8: s.text }],
    })),
  };
}

const key = apiKey();
await mkdir(RAW, { recursive: true });
let failed = 0;
for (const { session, video } of JSON.parse(await readFile('transcripts/videos.json', 'utf8'))) {
  const out = join(RAW, `${video}.json`);
  if (existsSync(out)) {
    console.log(`skip   ${session} ${video} (already fetched)`);
    continue;
  }
  const r = await fetchVideo(video, key);
  if (r.failed) {
    failed++;
    console.log(`FAILED ${session} ${video}: ${r.failed.error} ${r.failed.code ?? ''} ${r.failed.detail ?? ''}`);
    continue;
  }
  await writeFile(out, JSON.stringify(toRaw(video, r.kind, r.body)));
  console.log(`saved  ${session} ${video} ${r.kind} captions, ${r.body.transcript.length} segments, ${r.body.lengthText}`);
}
process.exit(failed ? 1 : 0);
