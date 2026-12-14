#!/usr/bin/env node
// Finds re:Invent 2026 recordings on the AWS Events YouTube channel and writes docs/data/recordings.json.
// Usage: node scripts/find_recordings.mjs [--offline]   (--offline reuses the last crawl in .cache/yt-uploads.json)
// Reruns merge into the existing file: a recording found earlier stays even when a later crawl stops sooner.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';

const CHANNEL = { id: 'UCdoadna9HFHsxXWhafhNvKw', url: 'https://www.youtube.com/@AWSEventsChannel/videos' };
const PAGE_URL = `https://www.youtube.com/channel/${CHANNEL.id}/videos?hl=en`;
const BROWSE_URL = 'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
};
const CRAWL_PATH = '.cache/yt-uploads.json';
const REVIEW_PATH = '.cache/recordings-review.txt';
const SESSIONS_PATH = 'docs/data/sessions.json';
const TALKS_PATH = 'docs/data/talks.json';
const LISTED_PATH = 'transcripts/videos.json';
const OUT_PATH = 'docs/data/recordings.json';
const MAX_PAGES = 300;

// Stop rule: YouTube floors relative ages ("3 weeks ago" means at least 21 days), so stop at the first
// upload whose age proves it was published more than a week before re:Invent opened on Nov 29 2026.
const EVENT_START = Date.UTC(2026, 10, 29);
const MARGIN_DAYS = 7;
const UNIT_DAYS = { second: 1 / 86400, minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7, month: 28, year: 365 };

// Minutes a video may run for each format. Measured on the first 320 matches: breakouts 24 to 62
// (median 47), lightning talks 9 to 24 (median 19). Keynotes and mainstage follow their 60 to 135 min slots.
// A format without a range never takes a fuzzy match or wins a shared title.
const MINUTES = { 'Keynote': [40, 180], 'Mainstage': [15, 75], 'Breakout session': [15, 75], 'Lightning talk': [5, 30] };
const FUZZY_MIN = 0.6;
const FUZZY_LEAD = 0.1;
// listed (transcripts/videos.json, curated by hand) beats a session code in the title, which beats the title.
const PRIORITY = { listed: 0, code: 1, exact: 2, fuzzy: 3 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function minAgeDays(label) {
  const m = /(\d+)\s*(second|minute|hour|day|week|month|year)s?\s+ago/i.exec(label ?? '');
  return m ? Number(m[1]) * UNIT_DAYS[m[2].toLowerCase()] : 0;
}

function seconds(text) {
  if (!/^\d+(:\d\d){1,2}$/.test(text ?? '')) return null;
  return text.split(':').map(Number).reduce((a, b) => a * 60 + b, 0);
}

function findDeep(node, key, out = []) {
  if (Array.isArray(node)) for (const x of node) findDeep(x, key, out);
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === key) out.push(v);
      else findDeep(v, key, out);
    }
  }
  return out;
}

function parseLockup(l) {
  const meta = l.metadata?.lockupMetadataViewModel;
  const parts = (meta?.metadata?.contentMetadataViewModel?.metadataRows ?? []).flatMap((r) => r.metadataParts ?? []);
  const age = parts.map((p) => p.accessibilityLabel ?? p.text?.content).find((t) => /\bago$/.test(t ?? ''));
  const badge = findDeep(l.contentImage, 'thumbnailBadgeViewModel').map((b) => b.text).find((t) => seconds(t) != null);
  return { video: l.contentId, title: meta?.title?.content ?? '', age: age ?? null, duration: seconds(badge) };
}

// Grid items sit in richItemRenderer and the next page's token in continuationItemRenderer, both on
// the channel page and in every browse response; other continuation tokens belong to the sort chips.
function gridPage(data) {
  const videos = findDeep(data, 'richItemRenderer').map((r) => r.content?.lockupViewModel)
    .filter((l) => l?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO').map(parseLockup);
  const token = findDeep(data, 'continuationItemRenderer').map((c) => c.continuationEndpoint?.continuationCommand?.token).find(Boolean);
  return { videos, token };
}

async function crawl() {
  const html = await (await fetch(PAGE_URL, { headers: HEADERS })).text();
  const initial = /var ytInitialData = (\{.*?\});<\/script>/s.exec(html);
  const clientVersion = /"INNERTUBE_CLIENT_VERSION":"([^"]+)"/.exec(html)?.[1];
  if (!initial || !clientVersion) throw new Error('channel page did not include ytInitialData; YouTube may be asking for consent or a bot check');
  const cutoffDays = (Date.now() - EVENT_START) / 86400000 + MARGIN_DAYS;
  const uploads = [];
  const seen = new Set();
  let page = gridPage(JSON.parse(initial[1]));
  for (let n = 1; ; n++) {
    let old = false;
    for (const v of page.videos) {
      if (minAgeDays(v.age) > cutoffDays) { old = true; break; }
      if (!seen.has(v.video)) { seen.add(v.video); uploads.push(v); }
    }
    process.stderr.write(`\rpage ${n}: ${uploads.length} uploads, oldest ${uploads.at(-1)?.age ?? '-'}   `);
    if (old || !page.token || n >= MAX_PAGES) break;
    await sleep(300);
    const res = await fetch(BROWSE_URL, {
      method: 'POST',
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion, hl: 'en' } }, continuation: page.token }),
    });
    if (!res.ok) throw new Error(`browse continuation failed: HTTP ${res.status}`);
    page = gridPage(await res.json());
  }
  process.stderr.write('\n');
  return { crawledAt: new Date().toISOString(), uploads };
}

function normalize(title, codes) {
  let t = title.normalize('NFKC')
    .replace(/[‘’‛`´]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ').trim()
    .replace(/^title:\s*/i, '')
    .replace(/^aws re:invent(\s+20\d\d)?\s*[-:|]\s*/i, '')
    .replace(/\s*\|\s*aws events$/i, '');
  let code = null;
  const c = /\s*[-|([]?\s*\b([A-Z]{3}\d{3,4}(?:-[A-Z0-9]+)?)\s*[)\]]?$/.exec(t);
  if (c && codes.has(c[1])) { code = c[1]; t = t.slice(0, c.index); }
  t = t.toLowerCase().replace(/\s*&\s*/g, ' and ');
  let sponsor = null;
  const sp = /\s*\(sponsored by\s+([^()]+?)\)?\s*$/.exec(t) ?? /\s*\(([^()]+)\)\s*$/.exec(t);
  if (sp) { sponsor = sp[1].trim(); t = t.slice(0, sp.index); }
  const body = t.replace(/[\s.!:;,-]+$/, '').trim();
  const withSponsor = (x) => (sponsor ? `${x} (${sponsor})` : x);
  const key = withSponsor(body);
  // Some uploads keep only the part of the title before the colon; three words or fewer is too generic to match on.
  const lead = body.split(':')[0].trim();
  const head = body.includes(':') && lead.split(' ').length > 3 ? withSponsor(lead) : null;
  return { key, head, sponsor, code, tokens: new Set(key.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) };
}

const fits = (type, duration) => {
  const r = MINUTES[type];
  return !!r && duration != null && duration >= r[0] * 60 && duration <= r[1] * 60;
};

function jaccard(a, b) {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function matchUploads(uploads, sessions, codeOwner) {
  const codes = new Set(codeOwner.keys());
  const norm = new Map(sessions.map((s) => [s.id, normalize(s.title, codes)]));
  const byKey = Map.groupBy(sessions, (s) => norm.get(s.id).key);
  const sponsored = (s) => s.id.endsWith('-S') || s.tags.includes('Sponsored');
  // The catalog sometimes names the wrong sponsor (AIM460-S says Prod AI, its speaker is from Superblocks).
  const sponsorOk = (s, name) => !sponsored(s) || !name || !norm.get(s.id).sponsor
    || name === norm.get(s.id).sponsor || s.speakers.some((p) => p.company.toLowerCase() === name);
  const found = [];
  const ambiguous = [];
  const unmatched = [];
  for (const u of uploads) {
    const n = normalize(u.title, codes);
    const hit = (s, match, score = 1) => found.push({ ...u, session: s.id, type: s.type, sessionTitle: s.title, match, score });
    if (n.code) { hit(codeOwner.get(n.code), 'code'); continue; }
    const same = byKey.get(n.key) ?? [];
    if (same.length === 1) { hit(same[0], 'exact'); continue; }
    if (same.length > 1) {
      const fit = same.filter((s) => fits(s.type, u.duration));
      if (fit.length === 1) hit(fit[0], 'exact');
      else ambiguous.push({ ...u, why: `title shared by ${same.map((s) => `${s.id} (${s.type})`).join(', ')}; ${fit.length} fit the duration` });
      continue;
    }
    const heads = sessions.filter((s) => norm.get(s.id).head === n.key && fits(s.type, u.duration));
    if (heads.length === 1) { hit(heads[0], 'fuzzy', jaccard(n.tokens, norm.get(heads[0].id).tokens)); continue; }
    const cands = sessions
      .map((s) => ({ s, score: jaccard(n.tokens, norm.get(s.id).tokens) }))
      .filter(({ s, score }) => score >= FUZZY_MIN && fits(s.type, u.duration) && sponsorOk(s, n.sponsor))
      .sort((a, b) => b.score - a.score);
    if (cands.length && (cands.length === 1 || cands[0].score - cands[1].score >= FUZZY_LEAD)) hit(cands[0].s, 'fuzzy', cands[0].score);
    else if (cands.length) ambiguous.push({ ...u, why: `close fuzzy candidates ${cands.slice(0, 3).map((c) => `${c.s.id} ${c.score.toFixed(2)}`).join(', ')}` });
    else {
      const bySponsor = n.sponsor ? sessions.filter((s) => sponsored(s) && fits(s.type, u.duration)
        && (norm.get(s.id).sponsor === n.sponsor || s.speakers.some((p) => p.company.toLowerCase() === n.sponsor))) : [];
      unmatched.push({ ...u, hint: bySponsor.map((s) => `${s.id} "${s.title}"`).join('; ') });
    }
  }
  return { found, ambiguous, unmatched };
}

// One recording per session and per video. Ties keep what the committed file already had, then the newest upload.
function resolve(candidates) {
  const ranked = candidates.map((c, i) => ({ ...c, i }))
    .sort((a, b) => PRIORITY[a.match] - PRIORITY[b.match] || Number(b.previous) - Number(a.previous) || a.i - b.i);
  const bySession = new Map();
  const byVideo = new Map();
  const conflicts = [];
  for (const c of ranked) {
    const other = bySession.get(c.session) ?? byVideo.get(c.video);
    if (other) {
      if (other.video !== c.video || other.session !== c.session) conflicts.push({ kept: other, dropped: c });
      continue;
    }
    bySession.set(c.session, c);
    byVideo.set(c.video, c);
  }
  return { kept: [...bySession.values()], conflicts };
}

const readJson = async (path) => { try { return JSON.parse(await readFile(path, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

const offline = process.argv.includes('--offline');
const cached = offline ? await readJson(CRAWL_PATH) : null;
if (offline && !cached) throw new Error(`--offline needs ${CRAWL_PATH}; run once without --offline first`);
const crawled = cached ?? await crawl();
if (!offline) {
  await mkdir('.cache', { recursive: true });
  await writeFile(CRAWL_PATH, JSON.stringify(crawled));
}

const { sessions } = await readJson(SESSIONS_PATH);
const sessionById = new Map(sessions.map((s) => [s.id, s]));
const codeOwner = new Map(sessions.flatMap((s) => [[s.id, s], ...s.slots.map((x) => [x.code, s])]));
const talks = new Map(((await readJson(TALKS_PATH))?.talks ?? []).map((t) => [t.video, t]));
const uploadById = new Map(crawled.uploads.map((u) => [u.video, u]));
const listed = ((await readJson(LISTED_PATH)) ?? []).filter((l) => sessionById.has(l.session)).map((l) => {
  const known = uploadById.get(l.video) ?? talks.get(l.video);
  return { session: l.session, video: l.video, title: known?.title ?? null, duration: known?.duration ?? null, match: 'listed' };
});
const previousFile = await readJson(OUT_PATH);
const previous = previousFile?.recordings ?? [];
const previousKey = new Set(previous.map((r) => `${r.session} ${r.video}`));

const { found, ambiguous, unmatched } = matchUploads(crawled.uploads, sessions, codeOwner);
const crawledIds = new Set(crawled.uploads.map((u) => u.video));
const missing = previous.filter((r) => r.match !== 'listed' && !crawledIds.has(r.video) && sessionById.has(r.session));
// A recording this crawl did not see is either older than where the crawl stopped or gone from YouTube.
// oEmbed answers 401, 403 or 404 for a deleted, private or unembeddable video; any other answer keeps it.
const gone = async (video) => {
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=${video}`, { headers: HEADERS });
    return [401, 403, 404].includes(res.status);
  } catch { return false; }
};
const goneFlags = offline ? missing.map(() => false) : await Promise.all(missing.map((r) => gone(r.video)));
const removed = missing.filter((_, i) => goneFlags[i]);
const carried = missing.filter((_, i) => !goneFlags[i]);
const candidates = [...listed, ...found, ...carried].map((c) => ({ ...c, previous: previousKey.has(`${c.session} ${c.video}`) }));
const { kept, conflicts } = resolve(candidates);

const recordings = kept
  .map(({ session, video, title, duration, match }) => ({ session, video, title, duration, match }))
  .sort((a, b) => a.session.localeCompare(b.session) || a.video.localeCompare(b.video));
const body = recordings.map((r) => `    ${JSON.stringify(r)}`).join(',\n');
const out = `{\n  "generatedAt": ${JSON.stringify(new Date().toISOString())},\n  "channel": ${JSON.stringify(CHANNEL)},\n  "recordings": [\n${body}\n  ]\n}\n`;
await writeFile(`${OUT_PATH}.tmp`, out);
await rename(`${OUT_PATH}.tmp`, OUT_PATH);

const mins = (sec) => (sec == null ? '?' : `${Math.round(sec / 60)} min`);
const byMatch = Object.groupBy(recordings, (r) => r.match);
const byType = Object.entries(Object.groupBy(recordings, (r) => sessionById.get(r.session).type)).map(([t, rs]) => `${t} ${rs.length}`).join(', ');
const before = new Set(previous.map((r) => `${r.session} ${r.video}`));
const added = recordings.filter((r) => !before.has(`${r.session} ${r.video}`));
const outOfRange = found.filter((f) => f.match !== 'fuzzy' && !fits(f.type, f.duration));
const fuzzy = found.filter((f) => f.match === 'fuzzy').sort((a, b) => a.score - b.score);
const lines = [
  `Recordings review, ${new Date().toISOString()}`,
  `Crawl ${crawled.crawledAt}${offline ? ' (cached)' : ''}: ${crawled.uploads.length} uploads, oldest "${crawled.uploads.at(-1)?.age ?? '-'}"`,
  `Matches this crawl: ${found.length} (${Object.entries(Object.groupBy(found, (f) => f.match)).map(([k, v]) => `${k} ${v.length}`).join(', ')}), ambiguous ${ambiguous.length}, unmatched ${unmatched.length}, conflicts ${conflicts.length}`,
  `Written: ${recordings.length} recordings (${Object.entries(byMatch).map(([k, v]) => `${k} ${v.length}`).join(', ')}); ${carried.length} carried over from earlier crawls; ${removed.length} removed from YouTube; ${added.length} new since the last run`,
  `By type: ${byType}`,
  '',
  `== Fuzzy matches (${fuzzy.length}), weakest first`,
  ...fuzzy.flatMap((f) => [`${f.score.toFixed(2)} ${f.session} ${f.type} ${mins(f.duration)} https://www.youtube.com/watch?v=${f.video}`, `     video:   ${f.title}`, `     catalog: ${f.sessionTitle}`]),
  '',
  `== Conflicts (${conflicts.length})`,
  ...conflicts.map(({ kept: k, dropped: d }) => `kept ${k.session} ${k.video} (${k.match}); dropped ${d.session} ${d.video} (${d.match}) "${d.title}"`),
  '',
  `== Ambiguous, left unmatched (${ambiguous.length})`,
  ...ambiguous.map((a) => `${a.video} ${mins(a.duration)} "${a.title}": ${a.why}`),
  '',
  `== Gone from YouTube, dropped (${removed.length})`,
  ...removed.map((r) => `${r.session} ${r.video} "${r.title}"`),
  '',
  `== Exact or code matches outside the duration range for their format (${outOfRange.length})`,
  ...outOfRange.map((f) => `${f.session} ${f.type} ${mins(f.duration)} ${f.video} "${f.title}"`),
  '',
  `== Unmatched uploads (${unmatched.length})`,
  ...unmatched.flatMap((u) => [`${u.age ?? '?'} | ${mins(u.duration)} | ${u.video} | ${u.title}`, ...(u.hint ? [`     same sponsor, maybe renamed: ${u.hint}`] : [])]),
  '',
];
await mkdir('.cache', { recursive: true });
await writeFile(REVIEW_PATH, lines.join('\n'));
console.log(lines.slice(1, 5).join('\n'));
console.log(`-> ${OUT_PATH}, review in ${REVIEW_PATH}`);
