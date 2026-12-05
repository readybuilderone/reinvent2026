// Recorded talks: the small index loaded at start, lazily fetched talk files, and pure lookups over cues.

export const MODES = { both: '中英对照', zh: '只看中文', en: '只看英文' };
export const KINDS = { service: '服务', launch: '发布', concept: '概念', company: '公司' };

const kwKey = (en) => en.toLowerCase();

// A missing index (404 before the pipeline first runs) is a normal state, not an error.
export async function loadIndex() {
  try {
    const res = await fetch('data/talks.json');
    if (!res.ok) return null;
    const raw = await res.json();
    return Array.isArray(raw?.talks) && raw.talks.length ? buildIndex(raw) : null;
  } catch {
    return null;
  }
}

function buildIndex(raw) {
  const merged = new Map();
  for (const t of raw.talks) {
    for (const k of t.keywords ?? []) {
      const key = kwKey(k.en);
      const m = merged.get(key) ?? { key, en: k.en, zh: k.zh, kind: k.kind, count: 0, videos: [] };
      m.count += k.count;
      m.videos.push(t.video);
      merged.set(key, m);
    }
  }
  return {
    generatedAt: raw.generatedAt,
    talks: raw.talks,
    byVideo: new Map(raw.talks.map((t) => [t.video, t])),
    keywords: [...merged.values()].sort((a, b) => b.count - a.count || a.en.localeCompare(b.en)),
    keyword: (en) => merged.get(kwKey(en ?? '')) ?? null,
  };
}

export function attachTalks(catalog, index) {
  catalog.talks = index;
  for (const t of index?.talks ?? []) {
    const s = catalog.byId.get(t.session);
    if (s && !s.talk) s.talk = t;
  }
}

function prepare(raw) {
  return {
    ...raw,
    ts: Float64Array.from(raw.cues, (c) => c.t),
    enLc: raw.cues.map((c) => c.en.toLowerCase()),
    zhLc: raw.cues.map((c) => c.zh.toLowerCase()),
    chapterCues: raw.chapters.map((c) => c.cue),
    keywordOf: (en) => raw.keywords.find((k) => kwKey(k.en) === kwKey(en)) ?? null,
  };
}

// Failed loads are not cached, so a later visit retries.
const cache = new Map();
export function loadTalk(video) {
  if (!video) return Promise.resolve(null);
  if (!cache.has(video)) {
    cache.set(video, fetch(`data/talks/${encodeURIComponent(video)}.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((raw) => (raw ? prepare(raw) : null))
      .catch(() => null)
      .then((t) => { if (!t) cache.delete(video); return t; }));
  }
  return cache.get(video);
}

export async function loadTalks(videos) {
  const loaded = await Promise.all(videos.map(loadTalk));
  return { talks: loaded.filter(Boolean), failed: loaded.filter((t) => !t).length };
}

// One CJK character is already a meaningful query; one Latin letter matches nearly every line.
export const isQuery = (q) => q.length >= (/[^\x00-\x7f]/.test(q) ? 1 : 2);

export function searchTalk(talk, q) {
  const needle = q.toLowerCase();
  const out = [];
  for (let i = 0; i < talk.cues.length; i++) if (talk.enLc[i].includes(needle) || talk.zhLc[i].includes(needle)) out.push(i);
  return out;
}

// Last index whose value is <= x, or -1.
function floorIndex(arr, x) {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= x) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

// The tolerance absorbs players reporting 754.28 after a seek to 754.3.
export const cueAt = (talk, t) => Math.max(0, floorIndex(talk.ts, t + 0.3));
export const chapterAt = (talk, i) => floorIndex(talk.chapterCues, i);

export function fmtTime(t) {
  const s = Math.floor(t);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export const ytWatch = (video, t) => `https://www.youtube.com/watch?v=${encodeURIComponent(video)}${t ? `&t=${Math.floor(t)}s` : ''}`;
