import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { buildCatalog, runQuery, countBy, SORTS } from '../docs/js/catalog.js';
import { recommend, buildPath, PRESETS, pathMarkdown } from '../docs/js/learn.js';
import { FACETS } from '../docs/js/domain.js';

const readData = (path) => { try { return JSON.parse(readFileSync(new URL(`../docs/data/${path}`, import.meta.url))); } catch { return null; } };
const raw = readData('sessions.json');
const recordings = readData('recordings.json');
const talks = readData('talks.json');
const c = buildCatalog(raw, { recordings, talks });
console.log('sessions', c.sessions.length, 'from catalog rows', c.rawCount);
assert.equal(c.sessions.reduce((n, s) => n + s.slots.length, 0), c.rawCount, 'every catalog row is a slot of exactly one session');
assert.equal(c.byId.get('KEY003-OF10').id, 'KEY003', 'an overflow code resolves to its source session');

const none = runQuery(c, { q: '', sel: {}, sort: 'relevance' });
assert.equal(none.hits.length, c.sessions.length, 'empty query returns everything');
const kiro = runQuery(c, { q: 'kiro', sel: {}, sort: 'relevance' });
console.log('q=kiro', kiro.hits.length, kiro.hits.slice(0, 3).map((h) => h.s.id));
const ai300 = runQuery(c, { q: '', sel: { topic: new Set(['Artificial Intelligence']), level: new Set(['300']) }, sort: 'level' });
console.log('AI+300', ai300.hits.length, 'level counts ignore own selection', [...ai300.counts.level]);
assert.ok(ai300.counts.level.get('200') > 0, 'sibling level still counted');
const zh = runQuery(c, { q: '智能体', sel: {}, sort: 'relevance' });
console.log('q=智能体', zh.hits.length);
assert.ok(zh.hits.length > 100, 'chinese label search works');

for (const f of FACETS) assert.ok(countBy(c.sessions, f.values).length > 0, `facet ${f.key} has values`);

for (const p of PRESETS) {
  const r = recommend(c, p.profile);
  console.log(p.label, r.length, r.slice(0, 3).map((x) => `${x.s.id}:${x.score} [${x.reasons.map((y) => y.text).join('; ')}]`));
  assert.ok(r.length > 20, `${p.label} yields recommendations`);
}
for (const a of [{ facet: 'service', value: 'Kiro' }, { facet: 'topic', value: 'Artificial Intelligence' }, { facet: 'area', value: 'Kubernetes' }]) {
  const path = buildPath(c, a);
  console.log('path', a.value, path.total, path.stages.map((s) => `${s.label}:${s.items.length}(${s.items.slice(0, 2).map((x) => x.id + '/' + x.rec)})`).join(' '));
}
const md = pathMarkdown(buildPath(c, { facet: 'service', value: 'Kiro' }), () => 'none', '2026-12-04');
console.log(md.split('\n').slice(0, 9).join('\n'));

const bare = buildCatalog(raw);
assert.equal(bare.sessions.filter((s) => s.rec === 'has').length, 0, 'without recordings.json or talks no session claims a recording');
assert.ok(bare.sessions.every((s) => !s.video), 'without recordings.json sessions keep the type-based guess');
if (talks) {
  const talkOnly = buildCatalog(raw, { talks });
  assert.deepEqual(talkOnly.sessions.filter((s) => s.rec === 'has').map((s) => s.id).sort(), [...new Set(talks.talks.map((t) => t.session))].sort(), 'a missing recordings.json still marks the transcribed talks as recorded');
}

assert.ok(recordings?.recordings?.length, 'docs/data/recordings.json lists recordings');
const recs = recordings.recordings;
assert.equal(new Set(recs.map((r) => r.session)).size, recs.length, 'no session has two recordings');
assert.equal(new Set(recs.map((r) => r.video)).size, recs.length, 'no video is claimed by two sessions');
assert.ok(recs.every((r) => c.byId.get(r.session)?.id === r.session), 'every recording points at a catalog session id');
assert.ok(recs.every((r) => /^[\w-]{11}$/.test(r.video) && ['exact', 'fuzzy', 'code', 'listed'].includes(r.match)), 'every recording has a YouTube id and a match kind');
assert.deepEqual(recs.map((r) => r.session), recs.map((r) => r.session).toSorted((a, b) => a.localeCompare(b)), 'recordings are sorted by session so reruns diff cleanly');
const recordedIds = new Set([...recs.map((r) => r.session), ...(talks?.talks ?? []).map((t) => t.session)]);
const hasIds = c.sessions.filter((s) => s.rec === 'has').map((s) => s.id);
assert.deepEqual(new Set(hasIds), recordedIds, 'exactly the sessions with a recording are in the 已有录像 tier');
for (const t of talks?.talks ?? []) assert.equal(c.byId.get(t.session).video.id, t.video, `${t.session} plays the transcribed video`);
console.log('recordings', recs.length, 'by match', Object.entries(Object.groupBy(recs, (r) => r.match)).map(([k, v]) => `${k} ${v.length}`).join(', '),
  'by type', Object.entries(Object.groupBy(c.sessions.filter((s) => s.rec === 'has'), (s) => s.type)).map(([k, v]) => `${k} ${v.length}`).join(', '));

const onlyRec = runQuery(c, { q: '', sel: { rec: new Set(['has']) }, sort: 'relevance' });
assert.deepEqual(new Set(onlyRec.hits.map((h) => h.s.id)), recordedIds, 'the 已有录像 facet returns exactly the recorded sessions');
assert.equal(onlyRec.counts.rec.get('likely'), c.sessions.filter((s) => s.rec === 'likely').length, 'the rec facet still counts its sibling tiers');
const byRec = runQuery(c, { q: '', sel: {}, sort: 'recorded' }).hits;
assert.ok(byRec.slice(0, recordedIds.size).every((h) => h.s.rec === 'has'), '有录像优先 puts every recorded session first');

const firstPreset = recommend(c, PRESETS[0].profile);
const recRecs = firstPreset.filter((r) => r.s.rec === 'has');
assert.ok(recRecs.length > 0 && recRecs.every((r) => r.reasons.some((x) => x.text === '已有录像')), 'recorded recommendations exist and say 已有录像');
const probe = recRecs.find((r) => !r.s.talk).s;
const withoutProbe = buildCatalog(raw, { recordings: { ...recordings, recordings: recs.filter((r) => r.session !== probe.id) }, talks });
const unrecordedScore = recommend(withoutProbe, PRESETS[0].profile).find((r) => r.s.id === probe.id).score;
assert.ok(recRecs.find((r) => r.s.id === probe.id).score > unrecordedScore, `${probe.id} ranks higher once its recording is known`);

const ai = { facet: 'topic', value: 'Artificial Intelligence' };
const recPath = buildPath(c, ai, { rec: 'has' });
const recItems = recPath.stages.flatMap((st) => st.items);
assert.ok(recItems.length > 0 && recItems.every((s) => s.rec === 'has'), 'a learning path filtered to 已有录像 holds only recorded sessions');
assert.deepEqual(new Set(recItems.map((s) => s.id)), new Set(buildPath(c, ai).stages.flatMap((st) => st.items).filter((s) => s.rec === 'has').map((s) => s.id)), 'the 已有录像 path keeps every recorded session of the full path');
assert.ok(buildPath(c, ai, { rec: 'unsure' }).stages.flatMap((st) => st.items).filter((s) => s.rec === 'has').length === recItems.length, '只看可能有录像的 still includes the recorded sessions');
for (const st of buildPath(c, ai).stages) {
  const nonKey = st.items.filter((s) => s.type !== 'Keynote');
  const firstOther = nonKey.findIndex((s) => s.rec !== 'has');
  assert.ok(firstOther < 0 || nonKey.slice(firstOther).every((s) => s.rec !== 'has'), `stage ${st.key} lists recorded sessions before guessed ones`);
}
const aiMd = pathMarkdown(buildPath(c, ai), () => 'none', '2026-12-12');
const recS = recItems[0];
const guessS = buildPath(c, ai).stages.flatMap((st) => st.items).find((s) => s.rec !== 'has');
assert.ok(aiMd.split('\n').find((l) => l.includes(`**${recS.id}**`)).includes(`[看录像](https://www.youtube.com/watch?v=${recS.video.id})`), 'Markdown links a recorded session to its video');
assert.ok(aiMd.split('\n').find((l) => l.includes(`**${guessS.id}**`)).includes('youtube.com/results?search_query='), 'Markdown keeps the search link for an unrecorded session');
console.log('model checks passed');
