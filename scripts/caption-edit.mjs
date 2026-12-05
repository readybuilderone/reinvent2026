// The rule a caption correction must pass, shared by scripts/talks.mjs and tools/talks-check.mjs.
const MAX_HUNK_WORDS = 3;
const MAX_WORD_SHIFT = 2;

// Runs of words that differ between a and b, compared case-insensitively, as [removed, added] pairs.
function hunks(a, b) {
  const eq = (i, j) => a[i].toLowerCase() === b[j].toLowerCase();
  const lcs = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = eq(i, j) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  const out = [];
  let cur = null;
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && eq(i, j)) {
      cur = null;
      i++;
      j++;
      continue;
    }
    if (!cur) out.push((cur = [[], []]));
    if (j >= b.length || (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1])) cur[0].push(a[i++]);
    else cur[1].push(b[j++]);
  }
  return out;
}

// Returns why `after` is more than a name fix of `before`, or null. A name fix recases words, or
// replaces a few words with a few others that look like a name: capitalized or carrying a digit.
export function nameFixProblem(before, after) {
  if (after === before) return 'unchanged';
  if (after.toLowerCase() === before.toLowerCase()) return null;
  const a = before.split(/\s+/).filter(Boolean);
  const b = after.split(/\s+/).filter(Boolean);
  if (Math.abs(a.length - b.length) > MAX_WORD_SHIFT) return `word count ${a.length} -> ${b.length}`;
  for (const [removed, added] of hunks(a, b)) {
    const change = `"${removed.join(' ')}" -> "${added.join(' ')}"`;
    if (!removed.length || !added.length) return `adds or drops words ${change}`;
    if (removed.length > MAX_HUNK_WORDS || added.length > MAX_HUNK_WORDS) return `rewrites ${change}`;
    if (added.some((w) => !/[\p{Lu}\p{N}]/u.test(w))) return `not a name ${change}`;
  }
  return null;
}
