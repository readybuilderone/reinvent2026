#!/usr/bin/env node
// Turns transcripts/raw/<video>.json (YouTube json3 captions) into docs/data/talks/<video>.json and docs/data/talks.json.
// Usage: node scripts/talks.mjs [videoId...] [--in transcripts] [--out docs/data]
// Needs AWS credentials with Bedrock access and AWS_REGION. Every LLM result is cached under .cache/talks/<video>/.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import { REC, TYPES } from '../docs/js/domain.js';
import { nameFixProblem } from './caption-edit.mjs';

const MODEL = 'anthropic.claude-opus-5-5';
const CATALOG_PATH = 'docs/data/sessions.json';
const CACHE_ROOT = '.cache/talks';
const SEGMENT_CHUNK = 600;
const MAX_CUE_WORDS = 40;
const TRANSLATE_BATCH = 80;
const TRANSLATE_CONTEXT = 4;
const OVERVIEW_ITEMS = [5, 8];
const MAX_OVERVIEW_HAN = 70;
const CONCURRENCY = 4;
const MAX_LAUNCH_SESSIONS = 6;
const ATTEMPTS = 3;

const client = new AnthropicBedrockMantle({ awsRegion: process.env.AWS_REGION, maxRetries: 4 });

class OutputTooLong extends Error {}

const usage = new Map();
const corrections = [];
function tally(step, u) {
  const s = usage.get(step) ?? { calls: 0, cached: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  if (u) {
    s.calls++;
    s.input += u.input_tokens ?? 0;
    s.output += u.output_tokens ?? 0;
    s.cacheRead += u.cache_read_input_tokens ?? 0;
    s.cacheWrite += u.cache_creation_input_tokens ?? 0;
  } else s.cached++;
  usage.set(step, s);
}

const sha = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);

async function writeAtomic(path, text) {
  await writeFile(`${path}.tmp`, text);
  await rename(`${path}.tmp`, path);
}

// validate returns an error string or null. A cached result is revalidated, so tightening a validator redoes stale units.
async function ask(cacheDir, step, { system, user, schema, effort }, validate) {
  const request = { model: MODEL, effort, system, user, schema };
  const file = `${cacheDir}/${step}-${sha(request)}.json`;
  if (existsSync(file)) {
    const { result } = JSON.parse(await readFile(file, 'utf8'));
    if (!validate(result)) {
      tally(step);
      return result;
    }
  }
  let problem;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    let msg;
    try {
      msg = await client.messages
        .stream({
          model: MODEL,
          max_tokens: 64000,
          system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: user }],
          output_config: { effort, format: { type: 'json_schema', schema } },
        })
        .finalMessage();
    } catch (err) {
      if (err instanceof AnthropicBedrockMantle.APIError && err.status && err.status < 500 && err.status !== 429) throw err;
      problem = `request failed: ${err.message}`;
      console.warn(`  ${step} attempt ${attempt}: ${problem}`);
      continue;
    }
    tally(step, msg.usage);
    if (msg.stop_reason === 'refusal') throw new Error(`${step} refused: ${JSON.stringify(msg.stop_details)}`);
    if (msg.stop_reason === 'max_tokens') throw new OutputTooLong(step);
    const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    let result;
    try {
      result = JSON.parse(text);
    } catch {
      problem = 'unparseable JSON';
      console.warn(`  ${step} attempt ${attempt}: ${problem}`);
      continue;
    }
    problem = validate(result);
    if (!problem) {
      await writeAtomic(file, JSON.stringify({ result, usage: msg.usage }));
      return result;
    }
    console.warn(`  ${step} attempt ${attempt} rejected: ${problem}`);
  }
  throw new Error(`${step} failed after ${ATTEMPTS} attempts: ${problem}`);
}

// Units of one step share their system prompt, so the first runs alone to write the prompt cache the others then read.
async function mapWarm(items, fn) {
  const out = new Array(items.length);
  if (!items.length) return out;
  out[0] = await fn(items[0]);
  let next = 1;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return out;
}

const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const arr = (items) => ({ type: 'array', items });
const str = { type: 'string' };
const int = { type: 'integer' };
const wordCount = (s) => s.split(/\s+/).filter(Boolean).length;

// Token = { ms, text }. Auto segs carry per-word tOffsetMs; manual segs do not, so their words share the line start.
function parseTokens(events) {
  const tokens = [];
  for (const ev of events) {
    if (ev.aAppend || !ev.segs) continue;
    for (const seg of ev.segs) {
      const text = seg.utf8.replace(/\[[^\]]*\]|[♪♫]/g, ' ').replace(/>>/g, ' ');
      const ms = ev.tStartMs + (seg.tOffsetMs ?? 0);
      for (const w of text.split(/\s+/)) if (w) tokens.push({ ms, text: w });
    }
  }
  return tokens.toSorted((a, b) => a.ms - b.ms);
}

// Cut near every SEGMENT_CHUNK tokens at the longest pause, where a sentence most likely ends.
function chunkBounds(tokens, lo = 0, hi = tokens.length, size = SEGMENT_CHUNK) {
  const bounds = [];
  while (hi - lo > size * 1.25) {
    let cut = lo + size;
    for (let i = lo + Math.floor(size * 0.85); i < lo + Math.ceil(size * 1.15); i++) {
      if (tokens[i].ms - tokens[i - 1].ms > tokens[cut].ms - tokens[cut - 1].ms) cut = i;
    }
    bounds.push([lo, cut]);
    lo = cut;
  }
  bounds.push([lo, hi]);
  return bounds;
}

const SEGMENT_SYSTEM = `You turn a raw speech-recognition word stream from an AWS re:Invent talk into readable English sentences.
Each input word is written as [index]word. Return the sentences in order. For each sentence give "start", the index of its first word, and "en", the sentence text.
Rules:
- The first sentence starts at the first index given. Every word belongs to exactly one sentence, so "start" values strictly increase.
- Add punctuation and capitalization. Remove filler words (um, uh, you know) and stutters. Do not paraphrase, summarize, or drop content.
- Fix obvious speech-recognition errors in AWS product, company, and person names. Use the exact spelling from the product list when the speaker means one of those products.
- Keep each sentence under about 30 words. Split long run-on speech at natural clause boundaries.
- The last words may be cut off mid-sentence. Still return them as a final sentence.`;

function segmentRequest(tokens, lo, hi, serviceList) {
  const words = tokens.slice(lo, hi).map((t, k) => `[${lo + k}]${t.text}`).join(' ');
  return {
    system: `${SEGMENT_SYSTEM}\n\nAWS products:\n${serviceList}`,
    user: words,
    schema: obj({ sentences: arr(obj({ start: int, en: str })) }),
    effort: 'low',
  };
}

function checkSegments(lo, hi) {
  return ({ sentences }) => {
    if (!sentences.length) return 'no sentences';
    if (sentences[0].start !== lo) return `first start ${sentences[0].start}, expected ${lo}`;
    for (let i = 0; i < sentences.length; i++) {
      const { start, en } = sentences[i];
      const end = sentences[i + 1]?.start ?? hi;
      if (!(start < end && end <= hi)) return `start ${start} out of order or outside [${lo}, ${hi})`;
      if (!en.trim()) return `empty sentence at ${start}`;
      const span = end - start;
      if (Math.abs(wordCount(en) - span) > Math.max(5, span * 0.5)) return `sentence at ${start} has ${wordCount(en)} words for ${span} tokens`;
    }
    return null;
  };
}

async function segmentLLM(tokens, cacheDir, serviceList) {
  const segmentChunk = async ([lo, hi]) => {
    try {
      const { sentences } = await ask(cacheDir, 'segment', segmentRequest(tokens, lo, hi, serviceList), checkSegments(lo, hi));
      return sentences.map((s, i) => ({ start: s.start, end: sentences[i + 1]?.start ?? hi, en: s.en.trim() }));
    } catch (err) {
      if (!(err instanceof OutputTooLong) || hi - lo < 50) throw err;
      const halves = chunkBounds(tokens, lo, hi, Math.ceil((hi - lo) / 2));
      return [...(await segmentChunk(halves[0])), ...(await segmentChunk(halves[1]))];
    }
  };
  return (await mapWarm(chunkBounds(tokens), segmentChunk)).flat();
}

// Human captions are already punctuated, so sentence ends are where the editor put them.
const SENTENCE_END = /[.?!]["'”’)]*$/;
const ABBREVIATION = /^(Mr|Mrs|Ms|Dr|St|vs|etc|e\.g|i\.e|U\.S)\.$/i;
function segmentPunctuated(tokens) {
  const isEnd = (i) => SENTENCE_END.test(tokens[i].text) && !ABBREVIATION.test(tokens[i].text) && (i + 1 === tokens.length || /^["'“‘(]?[A-Z0-9]/.test(tokens[i + 1].text));
  const ends = tokens.filter((_, i) => isEnd(i)).length;
  if (ends * MAX_CUE_WORDS < tokens.length) return null;
  const out = [];
  for (let start = 0, i = 0; i < tokens.length; i++) {
    if (!isEnd(i) && i + 1 < tokens.length) continue;
    out.push({ start, end: i + 1, en: tokens.slice(start, i + 1).map((t) => t.text).join(' ') });
    start = i + 1;
  }
  return out;
}

// Cuts at the clause break nearest the middle; the cut token is placed by word proportion.
function splitLong(s) {
  const words = s.en.split(/\s+/);
  if (words.length <= MAX_CUE_WORDS || s.end - s.start < 2) return [s];
  const mid = words.length / 2;
  let cut = Math.round(mid);
  let best = Infinity;
  for (let i = 6; i <= words.length - 6; i++) {
    if (/[,;:]$/.test(words[i - 1]) && Math.abs(i - mid) < best) [best, cut] = [Math.abs(i - mid), i];
  }
  const tok = s.start + Math.min(s.end - s.start - 1, Math.max(1, Math.round(((s.end - s.start) * cut) / words.length)));
  return [
    ...splitLong({ start: s.start, end: tok, en: words.slice(0, cut).join(' ') }),
    ...splitLong({ start: tok, end: s.end, en: words.slice(cut).join(' ') }),
  ];
}

function analyzeRequest(raw, cues, serviceNames) {
  const minutes = raw.duration / 60;
  const chapters = Math.min(15, Math.max(3, Math.round(minutes / 9)));
  const keywords = Math.min(40, Math.max(10, Math.round(minutes / 4)));
  return {
    system: `You analyze the transcript of an AWS re:Invent 2026 talk for a Chinese-speaking engineer catching up after the event. Write all Chinese in Simplified Chinese and keep AWS product names in English.
The transcript lines are written as [cue index] sentence. Return:
- chapters: about ${chapters} chapters covering the whole talk in order. "cue" is the index of the chapter's first line; the first chapter starts at cue 0. "title" is a short Chinese title, "titleEn" the English title, "summary" 1 to 3 Chinese sentences on what the chapter says.
- launches: every new product, feature, or general availability announced in this talk, and nothing that was only mentioned. "cue" is the line where it is announced, "name" the English name as announced, "zh" a Chinese rendering (keep product names in English), "desc" one Chinese sentence on what it does, "services" the related AWS services, chosen only from the catalog list, empty if none fits.
- keywords: ${keywords} to ${keywords + 10} terms a reader would want to look up across talks: AWS services, launches, technical concepts, companies. "en" is the canonical English name (for AWS services, the official name as commonly written, such as "Amazon S3"), "zh" the Chinese term (same as en for product and company names), "kind" its category, "aliases" other spellings or short forms that literally appear in the transcript lines (such as "S3" or "AgentCore"). Every keyword must literally appear in the transcript as its en or one of its aliases.`,
    user: cues.map((c, i) => `[${i}] ${c.en}`).join('\n'),
    schema: obj({
      chapters: arr(obj({ cue: int, title: str, titleEn: str, summary: str })),
      launches: arr(obj({ cue: int, name: str, zh: str, desc: str, services: arr({ type: 'string', enum: serviceNames }) })),
      keywords: arr(obj({ en: str, zh: str, kind: { type: 'string', enum: ['service', 'concept', 'company', 'launch'] }, aliases: arr(str) })),
    }),
    effort: 'high',
  };
}

function checkAnalysis(cueCount) {
  const inRange = (i) => Number.isInteger(i) && i >= 0 && i < cueCount;
  return ({ chapters, launches, keywords }) => {
    if (!chapters.length) return 'no chapters';
    const bad = [...chapters, ...launches].find((x) => !inRange(x.cue));
    if (bad) return `cue ${bad.cue} out of range`;
    if (!keywords.length) return 'no keywords';
    return null;
  };
}

// Sorted, one chapter per cue, first chapter pinned to cue 0 so the whole talk is covered.
function normalizeChapters(chapters) {
  const sorted = chapters.toSorted((a, b) => a.cue - b.cue).filter((c, i, xs) => i === 0 || c.cue !== xs[i - 1].cue);
  sorted[0] = { ...sorted[0], cue: 0 };
  return sorted.map(({ cue, title, titleEn, summary }) => ({ cue, title, titleEn, summary }));
}

function translateRequest(cues, lo, hi, glossary) {
  const context = cues.slice(Math.max(0, lo - TRANSLATE_CONTEXT), lo).map((c) => c.en).join('\n');
  const lines = cues.slice(lo, hi).map((c, k) => `${k + 1}. ${c.en}`).join('\n');
  return {
    system: `You translate subtitles of an AWS re:Invent 2026 talk into Simplified Chinese for engineers.
- Translate each numbered line into one natural Chinese subtitle line. Return exactly one entry per numbered line, in order, without the numbers.
- Keep AWS product names, company names, and person names in English. Use the glossary for consistent terms.
- Translate meaning, not word order. Keep the speaker's tone. Do not merge or split lines.

Glossary:
${glossary}`,
    user: `${context ? `Previous lines, for context only:\n${context}\n\n` : ''}Translate these ${hi - lo} lines:\n${lines}`,
    schema: obj({ zh: arr(str) }),
    effort: 'medium',
  };
}

async function translate(cues, glossary, cacheDir) {
  const batch = async ([lo, hi]) => {
    const n = hi - lo;
    const check = ({ zh }) => (zh.length !== n ? `${zh.length} lines for ${n}` : zh.some((z) => !z.trim()) ? 'empty line' : null);
    try {
      return (await ask(cacheDir, 'translate', translateRequest(cues, lo, hi, glossary), check)).zh.map((z) => z.trim());
    } catch (err) {
      if (n < 2) throw err;
      console.warn(`  translate [${lo}, ${hi}) failed (${err.message}), splitting`);
      const mid = lo + Math.floor(n / 2);
      return [...(await batch([lo, mid])), ...(await batch([mid, hi]))];
    }
  };
  return (await mapWarm(batchRanges(cues.length), batch)).flat();
}

function batchRanges(n) {
  const ranges = [];
  for (let lo = 0; lo < n; lo += TRANSLATE_BATCH) ranges.push([lo, Math.min(n, lo + TRANSLATE_BATCH)]);
  return ranges;
}

// The Chinese is shown because the translator already resolved many misheard names from context.
function correctRequest(cues, lo, hi, glossary) {
  const before = cues.slice(Math.max(0, lo - TRANSLATE_CONTEXT), lo).map((c) => c.en).join('\n');
  const after = cues.slice(hi, hi + TRANSLATE_CONTEXT).map((c) => c.en).join('\n');
  const lines = cues.slice(lo, hi).map((c, k) => `[${lo + k}] ${c.en}\n    zh: ${c.zh}`).join('\n');
  return {
    system: `You check the official English captions of an AWS re:Invent 2026 talk and fix how names are written, nothing else.
Each caption is written as [index] caption, followed by its Chinese translation for reference. Return only the captions you change, as "line", the index, and "en", the full corrected caption. Return an empty list when nothing needs fixing, which is the common case.
Fix:
- Spelling and capitalization of AWS products and features, companies, and people. Use the exact form in the glossary when the speaker means one of those names, for example "bedrock" becomes "Bedrock" when it means Amazon Bedrock.
- Clear mishearings of a name: the caption has a different word that sounds like a glossary name, and the context or the Chinese translation shows the speaker means that name.
Never:
- Rephrase, reorder, add, or remove words, or change punctuation.
- Fix grammar, numbers, or ordinary words. A word that is a product name in some uses (quick, nova, bedrock, strands, transform, connect) changes only when this caption uses it as the product name.
- Expand a name the speaker shortened. Keep "S3" and "Bedrock", do not write "Amazon S3" or "Amazon Bedrock".
In a caption you return, change nothing except the names you fix.

Glossary, one name per line, followed by other spellings seen in this transcript:
${glossary}`,
    user: `${before ? `Captions before, for context only:\n${before}\n\n` : ''}Check these ${hi - lo} captions:\n${lines}${after ? `\n\nCaptions after, for context only:\n${after}` : ''}`,
    schema: obj({ fixes: arr(obj({ line: int, en: str })) }),
    effort: 'medium',
  };
}

// Returns the corrected English per cue (undefined where unchanged). A fix that fails the name rule is dropped, not retried.
async function correct(video, cues, glossary, cacheDir) {
  const fixed = new Array(cues.length);
  const batch = async ([lo, hi]) => {
    const { fixes } = await ask(cacheDir, 'correct', correctRequest(cues, lo, hi, glossary), () => null);
    for (const { line, en } of fixes) {
      const original = cues[line]?.en;
      const corrected = en.trim();
      const problem = !(line >= lo && line < hi) ? `line outside [${lo}, ${hi})` : fixed[line] !== undefined ? 'duplicate fix' : nameFixProblem(original, corrected);
      if (problem !== 'unchanged') corrections.push({ video, line, problem, original, corrected });
      if (!problem) fixed[line] = corrected;
    }
  };
  await mapWarm(batchRanges(cues.length), batch);
  return fixed;
}

function overviewRequest(cues, chapters) {
  const [min, max] = OVERVIEW_ITEMS;
  return {
    system: `You write the key takeaways of an AWS re:Invent 2026 talk for a Chinese-speaking engineer catching up after the event.
The input is the chapter list, then the transcript with lines written as [cue index] sentence. Return ${min} to ${max} takeaways covering the whole talk, the points an engineer most needs to know. For each give "cue", the index of the line where the point is made or the launch is announced, and "zh", one Simplified Chinese sentence of at most 60 characters.
- Be concrete: say what was launched, shown, or claimed, with the numbers the speaker gives.
- Keep AWS product, company, and person names in English.
- No praise, slogans, or filler.`,
    user: `Chapters:\n${chapters.map((c) => `[${c.cue}] ${c.titleEn}: ${c.summary}`).join('\n')}\n\nTranscript:\n${cues.map((c, i) => `[${i}] ${c.en}`).join('\n')}`,
    schema: obj({ overview: arr(obj({ cue: int, zh: str })) }),
    effort: 'medium',
  };
}

function checkOverview(cueCount) {
  const [min, max] = OVERVIEW_ITEMS;
  return ({ overview }) => {
    if (overview.length < min || overview.length > max) return `${overview.length} takeaways, expected ${min} to ${max}`;
    const bad = overview.find((o) => !(Number.isInteger(o.cue) && o.cue >= 0 && o.cue < cueCount));
    if (bad) return `cue ${bad.cue} out of range`;
    // English product names make a takeaway long without making it wordy, so only Chinese characters count.
    const han = (t) => t.match(/\p{Script=Han}/gu)?.length ?? 0;
    const long = overview.find((o) => !o.zh.trim() || han(o.zh) > MAX_OVERVIEW_HAN);
    if (long) return `takeaway at cue ${long.cue} is empty or has ${han(long.zh)} Chinese characters`;
    return null;
  };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = (term) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term)}(?![\\p{L}\\p{N}])`, 'iu');

function keywordCues(keyword, cues) {
  const res = [keyword.en, ...keyword.aliases].filter((t) => t.trim()).map(termRe);
  const zh = keyword.zh.trim();
  // Aliases were extracted from the uncorrected captions, so the original text is searched too.
  const texts = (c) => (c.en0 ? [c.en, c.en0] : [c.en]);
  return cues.flatMap((c, i) => (res.some((re) => texts(c).some((t) => re.test(t))) || (zh && c.zh.includes(zh)) ? [i] : []));
}

function linkKeywords(keywords, cues) {
  const seen = new Set();
  return keywords
    .filter((k) => !seen.has(k.en.toLowerCase()) && seen.add(k.en.toLowerCase()))
    .map((k) => {
      const aliases = [...new Set(k.aliases.map((a) => a.trim()).filter((a) => a && a.toLowerCase() !== k.en.toLowerCase()))];
      return { en: k.en, zh: k.zh, kind: k.kind, aliases, cues: keywordCues({ ...k, aliases }, cues) };
    })
    .filter((k) => k.cues.length);
}

const recRank = (s) => REC[TYPES[s.type]?.rec ?? 'unlikely'].rank;

const GENERIC_WORDS = new Set(['amazon', 'aws', 'new', 'the', 'and', 'for', 'with', 'now', 'support', 'native', 'instances', 'instance', 'generation', 'service', 'services', 'powered', 'across', 'your', 'agent', 'agents', 'ai']);
const words = (text) => new Set(text.toLowerCase().match(/[a-z0-9][a-z0-9.+-]*/g)?.filter((w) => w.length > 2 && !GENERIC_WORDS.has(w)) ?? []);
const MIN_RELEVANCE = 3;

// A shared broad service (EC2 appears in hundreds of sessions) says little, so services are
// weighted by rarity and distinctive launch-name words carry most of the score.
function launchSessions(launch, catalog, ownSession) {
  const df = new Map();
  for (const s of catalog) for (const x of s.services) df.set(x, (df.get(x) ?? 0) + 1);
  const name = launch.name.toLowerCase();
  const nameWords = words(launch.name);
  const services = new Set(launch.services);
  const score = (s) => {
    const title = s.title.toLowerCase();
    const titleWords = words(s.title);
    const abstractWords = words(s.abstract);
    let v = title.includes(name) ? 10 : 0;
    for (const w of nameWords) v += titleWords.has(w) ? 3 : abstractWords.has(w) ? 1 : 0;
    for (const x of s.services) if (services.has(x)) v += Math.log(catalog.length / df.get(x));
    return s.tags.includes('Sponsored') ? v - 2 : v;
  };
  return catalog
    .filter((s) => s.id !== ownSession)
    .map((s) => ({ s, v: score(s) }))
    .filter(({ v }) => v >= MIN_RELEVANCE)
    .toSorted((a, b) => b.v - a.v || recRank(a.s) - recRank(b.s) || (a.s.level ?? 999) - (b.s.level ?? 999) || a.s.id.localeCompare(b.s.id))
    .slice(0, MAX_LAUNCH_SESSIONS)
    .map(({ s }) => s.id);
}

async function buildTalk(raw, session, catalog) {
  const cacheDir = `${CACHE_ROOT}/${raw.video}`;
  await mkdir(cacheDir, { recursive: true });
  const serviceNames = [...new Set(catalog.flatMap((s) => s.services))].sort();

  const tokens = parseTokens(raw.events);
  if (!tokens.length) throw new Error('no caption words');
  const punctuated = raw.captionKind === 'manual' ? segmentPunctuated(tokens) : null;
  const sentences = (punctuated ?? (await segmentLLM(tokens, cacheDir, serviceNames.join('\n')))).flatMap(splitLong);
  const english = sentences.map((s) => ({ t: Math.round(tokens[s.start].ms / 100) / 10, en: s.en }));
  console.log(`  ${tokens.length} words -> ${english.length} cues (${punctuated ? 'caption punctuation' : 'LLM segmentation'})`);

  const analysis = await ask(cacheDir, 'analyze', analyzeRequest(raw, english, serviceNames), checkAnalysis(english.length));
  const glossary = [...analysis.keywords, ...analysis.launches.map((l) => ({ en: l.name, zh: l.zh }))].map((k) => `${k.en} => ${k.zh}`).join('\n');
  const zh = await translate(english, glossary, cacheDir);
  const translated = english.map((c, i) => ({ ...c, zh: zh[i] }));

  const names = [
    ...analysis.keywords.filter((k) => k.kind !== 'concept').map((k) => [k.en, ...k.aliases].join('; ')),
    ...analysis.launches.map((l) => l.name),
    ...serviceNames,
  ];
  const fixed = await correct(raw.video, translated, [...new Set(names)].join('\n'), cacheDir);
  const cues = translated.map((c, i) => (fixed[i] === undefined ? c : { ...c, en: fixed[i], en0: c.en }));
  console.log(`  corrected ${fixed.filter((x) => x !== undefined).length} cues, rejected ${corrections.filter((c) => c.video === raw.video && c.problem).length} fixes`);

  const chapters = normalizeChapters(analysis.chapters);
  const { overview } = await ask(cacheDir, 'overview', overviewRequest(cues, chapters), checkOverview(cues.length)).catch((err) => {
    // Retries repeat the same request, so a talk the model keeps over-filling gets one stricter request instead.
    console.warn(`  overview: ${err.message}; retrying with a strict count`);
    const strict = overviewRequest(cues, chapters);
    strict.system += `\nReturn exactly ${OVERVIEW_ITEMS[1]} takeaways. Count Chinese characters carefully and stay under 60.`;
    return ask(cacheDir, 'overview', strict, checkOverview(cues.length));
  });

  return {
    video: raw.video,
    session,
    title: raw.title,
    channel: raw.channel,
    duration: raw.duration,
    captionKind: raw.captionKind,
    cues,
    chapters,
    overview: overview.toSorted((a, b) => a.cue - b.cue).map((o) => ({ cue: o.cue, zh: o.zh.trim() })),
    launches: analysis.launches
      .toSorted((a, b) => a.cue - b.cue)
      .map((l) => ({ cue: l.cue, name: l.name, zh: l.zh, desc: l.desc, services: l.services, sessions: launchSessions(l, catalog, session) })),
    keywords: linkKeywords(analysis.keywords, cues),
  };
}

async function writeIndex(outDir) {
  const files = (await readdir(`${outDir}/talks`)).filter((f) => f.endsWith('.json')).sort();
  const talks = [];
  for (const f of files) {
    const t = JSON.parse(await readFile(`${outDir}/talks/${f}`, 'utf8'));
    talks.push({
      video: t.video,
      session: t.session,
      title: t.title,
      channel: t.channel,
      duration: t.duration,
      cues: t.cues.length,
      keywords: t.keywords.map((k) => ({ en: k.en, zh: k.zh, kind: k.kind, count: k.cues.length })).toSorted((a, b) => b.count - a.count),
    });
  }
  talks.sort((a, b) => a.session.localeCompare(b.session) || a.video.localeCompare(b.video));
  await writeAtomic(`${outDir}/talks.json`, JSON.stringify({ generatedAt: new Date().toISOString(), talks }));
  return talks.length;
}

function printUsage() {
  const total = { calls: 0, cached: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const row = (name, s) => console.log(`${name.padEnd(10)} calls ${String(s.calls).padStart(4)}  cached ${String(s.cached).padStart(4)}  input ${String(s.input).padStart(9)}  output ${String(s.output).padStart(9)}  cache read ${String(s.cacheRead).padStart(8)}  cache write ${String(s.cacheWrite).padStart(8)}`);
  for (const [step, s] of usage) {
    row(step, s);
    for (const k of Object.keys(total)) total[k] += s[k];
  }
  row('total', total);
}

const { values: opts, positionals } = parseArgs({ allowPositionals: true, options: { in: { type: 'string', default: 'transcripts' }, out: { type: 'string', default: 'docs/data' } } });
const registry = new Map(JSON.parse(await readFile(`${opts.in}/videos.json`, 'utf8')).map((v) => [v.video, v.session]));
const rawDir = `${opts.in}/raw`;
const videos = positionals.length ? positionals : (existsSync(rawDir) ? await readdir(rawDir) : []).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
const catalog = JSON.parse(await readFile(CATALOG_PATH, 'utf8')).sessions;
await mkdir(`${opts.out}/talks`, { recursive: true });

let failed = 0;
for (const video of videos) {
  const session = registry.get(video);
  console.log(`${session ?? '?'} ${video}`);
  try {
    if (!session) throw new Error(`not in ${opts.in}/videos.json`);
    const raw = JSON.parse(await readFile(`${rawDir}/${video}.json`, 'utf8'));
    const talk = await buildTalk(raw, session, catalog);
    await writeAtomic(`${opts.out}/talks/${video}.json`, JSON.stringify(talk));
    console.log(`  wrote ${talk.cues.length} cues, ${talk.chapters.length} chapters, ${talk.launches.length} launches, ${talk.keywords.length} keywords`);
  } catch (err) {
    failed++;
    console.error(`  FAILED: ${err.stack ?? err}`);
  }
}
console.log(`${await writeIndex(opts.out)} talks -> ${opts.out}/talks.json`);
const correctionLog = corrections
  .toSorted((a, b) => a.video.localeCompare(b.video) || a.line - b.line)
  .map((c) => `${c.problem ? `REJECTED (${c.problem})` : 'APPLIED'} ${c.video} [${c.line}] ${c.original ?? ''} -> ${c.corrected}\n`);
await writeAtomic(`${CACHE_ROOT}/corrections.txt`, correctionLog.join(''));
const rejected = corrections.filter((c) => c.problem).length;
console.log(`${corrections.length - rejected} corrections applied, ${rejected} rejected -> ${CACHE_ROOT}/corrections.txt`);
printUsage();
process.exit(failed ? 1 : 0);
