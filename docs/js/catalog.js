import { FACETS, FACET, TYPES, TOPICS, AREA_ZH, ROLE_ZH, TAG_ZH, LEVELS } from './domain.js';

function recordingTier(s) {
  if (s.tags.includes('Livestream')) return 'likely';
  return TYPES[s.type]?.rec ?? 'unlikely';
}

function haystack(s) {
  return [
    s.id, s.title, s.abstract, s.type, TYPES[s.type]?.zh,
    ...s.topics, ...s.topics.map((t) => TOPICS[t]?.zh),
    ...s.areas, ...s.areas.map((a) => AREA_ZH[a]),
    ...s.roles.map((r) => ROLE_ZH[r]),
    ...s.services, ...s.tags.map((t) => TAG_ZH[t]),
    s.level ? `${s.level} ${LEVELS[s.level].zh}` : '',
    ...s.speakers.flatMap((p) => [p.name, p.company]),
  ].filter(Boolean).join(' \u0001 ').toLowerCase();
}

export function buildCatalog(raw) {
  const sessions = raw.sessions.map((s) => ({
    ...s,
    rec: recordingTier(s),
    learn: TYPES[s.type]?.learn ?? false,
    isNew: s.tags.includes('New launch'),
    sponsored: s.tags.includes('Sponsored'),
    days: [...new Set(s.slots.map((x) => x.start.slice(0, 10)))].sort(),
    titleLc: s.title.toLowerCase(),
    idLc: s.id.toLowerCase(),
    hay: haystack(s),
  }));
  const byId = new Map(sessions.flatMap((s) => [[s.id, s], ...s.slots.map((x) => [x.code, s])]));
  return { event: raw.event, generatedAt: raw.generatedAt, rawCount: raw.rows, sessions, byId };
}

export function countBy(sessions, values) {
  const m = new Map();
  for (const s of sessions) for (const v of values(s)) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
}

export const matchesAnchor = (s, a) => FACET[a.facet].values(s).includes(a.value);

const tokenize = (q) => q.toLowerCase().split(/\s+/).filter(Boolean);

function textScore(s, tokens) {
  let score = 0;
  for (const t of tokens) {
    if (!s.hay.includes(t)) return 0;
    score += s.idLc.startsWith(t) ? 50 : s.titleLc.includes(t) ? 10 : 1;
  }
  return score;
}

export const SORTS = {
  relevance: { label: '相关度', cmp: (a, b) => b.score - a.score || a.s.id.localeCompare(b.s.id) },
  level: { label: '级别由浅到深', cmp: (a, b) => (a.s.level ?? 999) - (b.s.level ?? 999) || a.s.id.localeCompare(b.s.id) },
  recorded: { label: '可能有录像优先', cmp: (a, b) => recRank(a.s) - recRank(b.s) || b.score - a.score || a.s.id.localeCompare(b.s.id) },
  time: { label: '时间', cmp: (a, b) => (a.s.slots[0]?.start ?? '').localeCompare(b.s.slots[0]?.start ?? '') },
};
const REC_RANK = { likely: 0, unsure: 1, unlikely: 2 };
const recRank = (s) => REC_RANK[s.rec];

// Disjunctive faceting. OR within a facet, AND across facets, and each facet's counts
// ignore its own selection so picking one value never zeroes out its siblings.
export function runQuery(catalog, { q, sel, sort }) {
  const tokens = tokenize(q);
  const active = FACETS.filter((f) => sel[f.key]?.size);
  const counts = Object.fromEntries(FACETS.map((f) => [f.key, new Map()]));
  const hits = [];
  const bump = (f, s) => { const m = counts[f.key]; for (const v of f.values(s)) m.set(v, (m.get(v) ?? 0) + 1); };
  for (const s of catalog.sessions) {
    const score = tokens.length ? textScore(s, tokens) : 1;
    if (!score) continue;
    let failed = null;
    let failures = 0;
    for (const f of active) {
      const set = sel[f.key];
      if (!f.values(s).some((v) => set.has(v))) { failed = f; if (++failures > 1) break; }
    }
    if (failures === 0) {
      hits.push({ s, score });
      for (const f of FACETS) bump(f, s);
    } else if (failures === 1) bump(failed, s);
  }
  hits.sort(SORTS[sort]?.cmp ?? SORTS.relevance.cmp);
  return { hits, counts };
}
