#!/usr/bin/env node
// Pulls the public re:Invent 2026 session catalog and writes docs/data/sessions.json.
// Usage: node scripts/sync.mjs [--offline]   (--offline reuses .cache/raw.json)
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const CATALOG_PAGE = 'https://registration.awsevents.com/flow/loadPage?pageUri=eventcatalog&workflowApiToken=awsevents.reinvent2026.eventcatalog';
const SEARCH_URL = 'https://catalog.awsevents.com/api/search';
const RAW_PATH = '.cache/raw.json';
const OUT_PATH = 'docs/data/sessions.json';
const PAGE_SIZE = 50;

async function widgetHeaders() {
  const { data } = await (await fetch(CATALOG_PAGE)).json();
  const { widgetId, apiProfileToken } = data.widgetConf;
  return {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    rfWidgetId: widgetId,
    rfApiProfileId: apiProfileToken,
  };
}

async function fetchRaw() {
  const headers = await widgetHeaders();
  const items = [];
  for (let from = 0; ; ) {
    const body = new URLSearchParams({ type: 'session', size: String(PAGE_SIZE), from: String(from) });
    const res = await (await fetch(SEARCH_URL, { method: 'POST', headers, body })).json();
    if (res.responseCode !== '0') throw new Error(`search failed at from=${from}: ${res.responseMessage}`);
    // The first page wraps results in sectionList; later pages return them at the top level.
    const page = res.sectionList ? res.sectionList[0] : res;
    items.push(...page.items);
    from += page.numItems;
    process.stderr.write(`\rfetched ${from}/${page.total}`);
    if (page.numItems === 0 || from >= page.total) break;
  }
  process.stderr.write('\n');
  return items;
}

const ATTRIBUTE_FIELDS = {
  Topic: 'topics',
  AreaofInterest: 'areas',
  Role: 'roles',
  Services: 'services',
  Features: 'features',
  Industry: 'industries',
  SessionAppendices: 'tags',
  Newlaunchsessions: 'tags',
  Livestream: 'tags',
  Walkuponlysession: 'tags',
};
const TAG_ALIASES = { 'New launches': 'New launch', Yes: 'Livestream', 'Walk up only': 'Walk-up only' };

const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
// Repeats (-R, -R1), simulcasts (-SC1), overflow rooms (-OF1) and per-day services (-D1) share one session's content.
const baseCode = (code) => code.replace(/(-(R\d*|SC\d+|OF\d+|D\d+))+$/, '');
// Simulcast and overflow rows carry the room but often lack topics, services and level.
const isRoomCopy = (code) => /-(SC|OF)\d+$/.test(code);
const uniq = (xs) => [...new Set(xs)];

function attributes(item) {
  const out = { topics: [], areas: [], roles: [], services: [], features: [], industries: [], tags: [], level: null };
  for (const a of item.attributevalues ?? []) {
    if (a.attribute_id === 'Level') {
      const n = parseInt(a.value, 10);
      out.level = Number.isFinite(n) ? n : null;
      continue;
    }
    const field = ATTRIBUTE_FIELDS[a.attribute_id];
    if (field) out[field].push(field === 'tags' ? TAG_ALIASES[a.value] ?? a.value : clean(a.value));
  }
  for (const k of Object.keys(out)) if (Array.isArray(out[k])) out[k] = uniq(out[k]);
  return out;
}

function slot(item) {
  const t = item.times?.[0];
  if (!t) return { code: item.code };
  const [venue] = (t.room ?? '').split(' | ');
  return {
    code: item.code,
    start: `${t.date}T${t.startTime}`,
    end: `${t.endDate}T${t.endTime}`,
    venue: venue || null,
    room: t.room || null,
  };
}

function speakers(item) {
  return (item.participants ?? [])
    .toSorted((a, b) => (a.displayorder ?? 0) - (b.displayorder ?? 0))
    .map((p) => ({ name: clean(p.globalFullName || p.fullName), title: clean(p.globalJobtitle || p.jobTitle), company: clean(p.globalCompany || p.companyName) }));
}

function normalize(items) {
  const groups = Map.groupBy(items, (it) => baseCode(it.code));
  const sessions = [];
  for (const [id, rows] of groups) {
    const originals = rows.filter((r) => !isRoomCopy(r.code));
    const newest = (originals.length ? originals : rows).toSorted((a, b) => b.modified.localeCompare(a.modified))[0];
    const attrs = attributes(newest);
    const speakerList = uniq(rows.flatMap(speakers).map((s) => JSON.stringify(s))).map((s) => JSON.parse(s));
    sessions.push({
      id,
      title: clean(newest.title),
      abstract: clean(newest.abstract),
      type: newest.type,
      ...attrs,
      tags: attrs.tags.filter((t) => t !== 'Repeat'),
      speakers: speakerList,
      slots: rows.map(slot).toSorted((a, b) => (a.start ?? '').localeCompare(b.start ?? '')),
    });
  }
  return sessions.toSorted((a, b) => a.id.localeCompare(b.id));
}

const offline = process.argv.includes('--offline');
const raw = offline ? JSON.parse(await readFile(RAW_PATH, 'utf8')) : await fetchRaw();
if (!offline) {
  await mkdir('.cache', { recursive: true });
  await writeFile(RAW_PATH, JSON.stringify(raw));
}
const sessions = normalize(raw);
await writeFile(OUT_PATH, JSON.stringify({ event: 're:Invent 2026', generatedAt: new Date().toISOString(), rows: raw.length, sessions }));
console.log(`${raw.length} catalog rows -> ${sessions.length} sessions -> ${OUT_PATH}`);
