// Turns one file's patch into numbered rows. It only needs the hunks: a patch as the GitHub API
// returns it (no file header) and one cut out of a full unified diff (`diff --git`, `---`, `+++`
// lines first) give the same rows.

const MAX_LINE = 2000;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Whitespace errors in an added line, as git's default `core.whitespace` sees them: trailing
// whitespace, and a space before a tab in the indentation. Looked for in the raw text, answered
// as [start, end] spans in the text as drawn (tabs expanded).
function whitespace(raw) {
  if (!/[ \t]$|^[ \t]* \t/.test(raw)) return undefined;
  const at = (index) => untab(raw.slice(0, index)).length;
  if (!raw.trim()) return [[0, at(raw.length)]];
  const spans = [], lead = /^[ \t]*/.exec(raw)[0], bad = lead.lastIndexOf(" \t");
  if (bad >= 0) spans.push([at(lead.indexOf(" ")), at(bad + 2)]);
  const trail = /[ \t]+$/.exec(raw);
  if (trail) spans.push([at(trail.index), at(raw.length)]);
  return spans;
}

// Rows: { kind: "@" | "+" | "-" | " " | "\\", raw, text, hunk, old?, new?, ws? }.
// `raw` is the patch line untouched; `old` and `new` are 1-based line numbers on each side;
// `ws` (added lines only) holds the whitespace errors.
export function patchRows(patch) {
  const rows = [];
  let old = 0, next = 0, hunk = -1, left = 0, right = 0;
  for (const raw of (patch ?? "").replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (header) {
      old = +header[1]; next = +header[3]; left = +(header[2] ?? 1); right = +(header[4] ?? 1); hunk++;
      rows.push({ kind: "@", raw, text: raw, hunk });
      continue;
    }
    if (hunk < 0) continue; // a file header before the first hunk
    const kind = raw[0] ?? " ";
    if (kind === "\\") { rows.push({ kind, raw, text: raw.slice(2), hunk }); continue; }
    if (left <= 0 && right <= 0) continue; // between hunks: the next file's header, a trailer
    let text = untab(raw.slice(1));
    if (text.length > MAX_LINE) text = text.slice(0, MAX_LINE) + "… (line truncated)";
    if (kind === "+") {
      const ws = whitespace(raw.slice(1))?.filter(([start]) => start < MAX_LINE).map(([start, end]) => [start, Math.min(end, MAX_LINE)]);
      rows.push({ kind, raw, text, hunk, new: next++, ws: ws?.length ? ws : undefined }); right--;
    }
    else if (kind === "-") { rows.push({ kind, raw, text, hunk, old: old++ }); left--; }
    else { rows.push({ kind: " ", raw, text, hunk, old: old++, new: next++ }); left--; right--; }
  }
  return rows;
}

// A short fingerprint of a patch, for sources that give no content id per file.
export function fingerprint(text) {
  let hash = 5381;
  for (let i = 0; i < (text ?? "").length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(36);
}

// Side-by-side rows over the same patch rows: each is { full: i } (a hunk header or a
// "\ No newline" note, across both columns) or { left: i | null, right: j | null }, where i and j
// index `rows`. A context row sits on both sides (left === right). Within a hunk each run of "-"
// rows is paired line by line with the run of "+" rows after it; what has no partner gets null.
export function splitRows(rows) {
  const pairs = [];
  let i = 0;
  while (i < rows.length) {
    const kind = rows[i].kind;
    if (kind === " ") { pairs.push({ left: i, right: i }); i++; continue; }
    if (kind !== "-" && kind !== "+") { pairs.push({ full: i }); i++; continue; }
    const left = [], right = [], notes = [];
    while (i < rows.length && (rows[i].kind === "-" || rows[i].kind === "\\")) { (rows[i].kind === "-" ? left : notes).push(i); i++; }
    while (i < rows.length && (rows[i].kind === "+" || rows[i].kind === "\\")) { (rows[i].kind === "+" ? right : notes).push(i); i++; }
    for (let k = 0; k < Math.max(left.length, right.length); k++) pairs.push({ left: left[k] ?? null, right: right[k] ?? null });
    for (const note of notes) pairs.push({ full: note });
  }
  return pairs;
}

// Cuts a line into pieces of at most `cols` characters, by character (code has few good break
// points). Pieces after the first are shorter: they are drawn after the line's own indentation
// (at most half the width) and a two-character marker. → { indent, parts }
export function wrapText(text, cols) {
  if (!(cols >= 8) || text.length <= cols) return { indent: 0, parts: [text] };
  const indent = Math.min(text.length - text.trimStart().length, Math.floor(cols / 2));
  const room = Math.max(4, cols - indent - 2);
  const parts = [text.slice(0, cols)];
  for (let at = cols; at < text.length; at += room) parts.push(text.slice(at, at + room));
  return { indent, parts };
}

// How many pieces wrapText makes, without making them.
export function wrapCount(text, cols) {
  if (!(cols >= 8) || text.length <= cols) return 1;
  const indent = Math.min(text.length - text.trimStart().length, Math.floor(cols / 2));
  return 1 + Math.ceil((text.length - cols) / Math.max(4, cols - indent - 2));
}

// Word-level differences between a removed line and the added line that replaced it:
// { old: [[start, end], …], new: [[start, end], …] } in characters, or null when there is nothing
// worth pointing at. Words and punctuation marks are compared, whitespace never is, so a line that
// was only re-indented or re-spaced has no differences. Lines with too little in common, or too
// long to compare cheaply, are left alone as well.
const TOKEN = /[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g, MAX_REFINE = 600, MAX_TABLE = 40000;
const tokens = (text) => [...text.matchAll(TOKEN)].map((match) => [match[0], match.index]);

export function refine(before, after) {
  if (before.length > MAX_REFINE || after.length > MAX_REFINE) return null;
  const x = tokens(before), y = tokens(after);
  let head = 0, tail = 0;
  while (head < x.length && head < y.length && x[head][0] === y[head][0]) head++;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail][0] === y[y.length - 1 - tail][0]) tail++;
  const n = x.length - head - tail, m = y.length - head - tail;
  if (!n && !m) return null;
  // The middle: a longest common subsequence of tokens, when the table stays small.
  const keptX = new Array(n).fill(false), keptY = new Array(m).fill(false);
  let common = head + tail;
  if (n && m && n * m <= MAX_TABLE) {
    const wide = m + 1, table = new Uint16Array((n + 1) * wide);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      table[i * wide + j] = x[head + i][0] === y[head + j][0] ? table[(i + 1) * wide + j + 1] + 1 : Math.max(table[(i + 1) * wide + j], table[i * wide + j + 1]);
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (x[head + i][0] === y[head + j][0]) { keptX[i] = keptY[j] = true; common++; i++; j++; }
      else if (table[(i + 1) * wide + j] >= table[i * wide + j + 1]) i++; else j++;
    }
  }
  if (common * 3 < Math.max(x.length, y.length)) return null;
  // Changed tokens next to each other become one span, the whitespace between them included.
  const spans = (list, kept) => {
    const found = [];
    kept.forEach((same, i) => {
      if (same) return;
      const [text, at] = list[head + i];
      if (i > 0 && !kept[i - 1] && found.length) found[found.length - 1][1] = at + text.length;
      else found.push([at, at + text.length]);
    });
    return found;
  };
  return { old: spans(x, keptX), new: spans(y, keptY) };
}
