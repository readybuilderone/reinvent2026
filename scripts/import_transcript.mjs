#!/usr/bin/env node
// Turns a transcript copied from YouTube's "Show transcript" panel ("[m:ss] text" or "[hh:mm:ss] text" lines) into
// transcripts/raw/<video>.json, the same shape scripts/fetch_transcripts.mjs writes, and registers
// the video in transcripts/videos.json. Video id, title and length come from docs/data/recordings.json.
// The panel does not say whether captions are human-made, so the kind defaults to 'pasted' and talks.mjs
// segments it with the model. Pass --kind manual only when the source says the captions are human-made.
// Usage: node scripts/import_transcript.mjs <session> <pasted.txt> [--kind pasted|manual]
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const { values: opts, positionals: [session, file] } = parseArgs({ allowPositionals: true, options: { kind: { type: 'string', default: 'pasted' } } });
if (!session || !file || !['pasted', 'manual'].includes(opts.kind)) {
  console.error('usage: node scripts/import_transcript.mjs <session> <pasted.txt> [--kind pasted|manual]');
  process.exit(2);
}

const recordings = JSON.parse(await readFile('docs/data/recordings.json', 'utf8')).recordings;
const rec = recordings.find((r) => r.session === session);
if (!rec) throw new Error(`${session} has no recording in docs/data/recordings.json`);

const toMs = (stamp) => stamp.split(':').reduce((n, x) => n * 60 + Number(x), 0) * 1000;
const lines = (await readFile(file, 'utf8')).split('\n').flatMap((l) => {
  const m = l.match(/^\[(\d+:\d\d(?::\d\d)?)\]\s*(.*\S)/);
  return m ? [{ ms: toMs(m[1]), text: m[2] }] : [];
});
if (!lines.length) throw new Error(`no "[m:ss] text" lines in ${file}`);
const bad = lines.findIndex((l, i) => i && l.ms < lines[i - 1].ms);
if (bad > 0) throw new Error(`line ${bad + 1} goes back in time`);

// The panel gives one time per line, so words get offsets spread evenly until the next line starts;
// otherwise every sentence that begins mid-line would be stamped at the line's start.
const events = lines.map((l, i) => {
  const end = lines[i + 1]?.ms ?? Math.max(l.ms + 3000, rec.duration * 1000);
  const words = l.text.split(/\s+/);
  const step = (end - l.ms) / words.length;
  return { tStartMs: l.ms, dDurationMs: end - l.ms, segs: words.map((w, k) => ({ utf8: k ? ` ${w}` : w, tOffsetMs: Math.round(k * step) })) };
});

const raw = { video: rec.video, title: rec.title, channel: 'AWS Events', duration: rec.duration, uploadDate: null, captionKind: opts.kind, captionLang: 'en', source: 'pasted', events };
await writeFile(`transcripts/raw/${rec.video}.json`, `${JSON.stringify(raw)}\n`);

const registry = JSON.parse(await readFile('transcripts/videos.json', 'utf8'));
if (!registry.some((v) => v.video === rec.video)) {
  registry.push({ session, video: rec.video });
  await writeFile('transcripts/videos.json', `[\n${registry.map((v) => `  { "session": ${JSON.stringify(v.session)}, "video": ${JSON.stringify(v.video)} }`).join(',\n')}\n]\n`);
}
console.log(`${session} ${rec.video}: ${lines.length} lines, ${events.at(-1).tStartMs / 1000}s of ${rec.duration}s -> transcripts/raw/${rec.video}.json`);
