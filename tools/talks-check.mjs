#!/usr/bin/env node
// Asserts the talk data contract over <dataDir>/talks/*.json and <dataDir>/talks.json. Exits 1 on any violation.
// Usage: node tools/talks-check.mjs [dataDir=docs/data]
import { readdirSync, readFileSync } from 'node:fs';
import { nameFixProblem } from '../scripts/caption-edit.mjs';

const dir = process.argv[2] ?? 'docs/data';
const catalog = JSON.parse(readFileSync('docs/data/sessions.json', 'utf8')).sessions;
const sessionIds = new Set(catalog.map((s) => s.id));
const serviceNames = new Set(catalog.flatMap((s) => s.services));

const failures = [];
let checks = 0;
const assert = (ok, msg) => {
  checks++;
  if (!ok) failures.push(msg);
};
const nonEmpty = (s) => typeof s === 'string' && s.trim().length > 0;
const increasing = (xs) => xs.every((x, i) => i === 0 || x > xs[i - 1]);

const files = readdirSync(`${dir}/talks`).filter((f) => f.endsWith('.json')).sort();
const talks = files.map((f) => [f, JSON.parse(readFileSync(`${dir}/talks/${f}`, 'utf8'))]);

for (const [file, t] of talks) {
  const at = (msg) => `${file}: ${msg}`;
  assert(file === `${t.video}.json`, at('file name matches video'));
  assert(sessionIds.has(t.session), at(`session ${t.session} exists in the catalog`));
  for (const k of ['title', 'channel']) assert(nonEmpty(t[k]), at(`${k} is set`));
  assert(t.duration > 0, at('duration is positive'));
  assert(['manual', 'auto', 'pasted'].includes(t.captionKind), at('captionKind is manual, auto or pasted'));

  assert(t.cues.length > 0, at('has cues'));
  t.cues.forEach((c, i) => {
    assert(nonEmpty(c.en) && nonEmpty(c.zh), at(`cue ${i} has en and zh`));
    assert(c.t >= 0 && c.t <= t.duration, at(`cue ${i} t=${c.t} within duration ${t.duration}`));
    assert(Math.round(c.t * 10) / 10 === c.t, at(`cue ${i} t has at most 1 decimal`));
    if (i) assert(c.t >= t.cues[i - 1].t, at(`cue ${i} sorted by t`));
    if ('en0' in c) {
      const problem = nonEmpty(c.en0) ? nameFixProblem(c.en0, c.en) : 'en0 is empty';
      assert(!problem, at(`cue ${i} correction is a name fix of en0 (${problem})`));
    }
  });
  const validCue = (i) => Number.isInteger(i) && i >= 0 && i < t.cues.length;

  assert(t.chapters.length > 0 && t.chapters[0].cue === 0, at('first chapter starts at cue 0'));
  assert(increasing(t.chapters.map((c) => c.cue)), at('chapter cues strictly increase'));
  t.chapters.forEach((c, i) => {
    assert(validCue(c.cue), at(`chapter ${i} cue in range`));
    for (const k of ['title', 'titleEn', 'summary']) assert(nonEmpty(c[k]), at(`chapter ${i} ${k} is set`));
  });

  assert(Array.isArray(t.overview) && t.overview.length >= 5 && t.overview.length <= 8, at('overview has 5 to 8 takeaways'));
  assert(t.overview?.every((o, i) => i === 0 || o.cue >= t.overview[i - 1].cue), at('overview sorted by cue'));
  t.overview?.forEach((o, i) => {
    assert(validCue(o.cue), at(`overview ${i} cue in range`));
    assert(nonEmpty(o.zh), at(`overview ${i} zh is set`));
  });

  t.launches.forEach((l, i) => {
    assert(validCue(l.cue), at(`launch ${i} cue in range`));
    for (const k of ['name', 'zh', 'desc']) assert(nonEmpty(l[k]), at(`launch ${i} ${k} is set`));
    for (const s of l.services) assert(serviceNames.has(s), at(`launch ${i} service "${s}" is a catalog service name`));
    assert(l.sessions.length <= 6, at(`launch ${i} has at most 6 sessions`));
    for (const id of l.sessions) assert(sessionIds.has(id) && id !== t.session, at(`launch ${i} session ${id} exists and is not the talk itself`));
  });

  t.keywords.forEach((k, i) => {
    assert(nonEmpty(k.en) && nonEmpty(k.zh), at(`keyword ${i} has en and zh`));
    assert(['service', 'concept', 'company', 'launch'].includes(k.kind), at(`keyword ${k.en} kind is valid`));
    assert(k.cues.length > 0 && increasing(k.cues) && k.cues.every(validCue), at(`keyword ${k.en} cues non-empty, sorted, in range`));
    const terms = [k.en, ...(k.aliases ?? [])].map((s) => s.toLowerCase());
    for (const ci of k.cues) {
      const c = t.cues[ci];
      const hit = c && (terms.some((term) => [c.en, c.en0 ?? ''].some((text) => text.toLowerCase().includes(term))) || c.zh.includes(k.zh));
      assert(hit, at(`keyword ${k.en} cue ${ci} contains the term or an alias`));
    }
  });
}

const index = JSON.parse(readFileSync(`${dir}/talks.json`, 'utf8'));
assert(!Number.isNaN(Date.parse(index.generatedAt)), 'index generatedAt is a date');
assert(index.talks.length === talks.length, `index lists ${index.talks.length} talks, ${talks.length} talk files exist`);
const byVideo = new Map(talks.map(([, t]) => [t.video, t]));
for (const e of index.talks) {
  const t = byVideo.get(e.video);
  assert(t, `index entry ${e.video} has a talk file`);
  if (!t) continue;
  for (const k of ['session', 'title', 'channel', 'duration']) assert(e[k] === t[k], `index ${e.video} ${k} matches the talk file`);
  assert(e.cues === t.cues.length, `index ${e.video} cue count matches`);
  const expected = new Map(t.keywords.map((k) => [k.en, k]));
  assert(e.keywords.length === t.keywords.length, `index ${e.video} lists every keyword`);
  for (const k of e.keywords) {
    const src = expected.get(k.en);
    assert(src && src.zh === k.zh && src.kind === k.kind && src.cues.length === k.count, `index ${e.video} keyword ${k.en} matches the talk file`);
  }
}

for (const f of failures) console.error(`FAIL ${f}`);
console.log(`${talks.length} talks, ${checks} checks, ${failures.length} failures`);
process.exit(failures.length ? 1 : 0);
