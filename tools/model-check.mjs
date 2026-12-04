import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { buildCatalog, runQuery, countBy } from '../docs/js/catalog.js';
import { recommend, buildPath, PRESETS, pathMarkdown } from '../docs/js/learn.js';
import { FACETS } from '../docs/js/domain.js';

const raw = JSON.parse(readFileSync(new URL('../docs/data/sessions.json', import.meta.url)));
const c = buildCatalog(raw);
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
