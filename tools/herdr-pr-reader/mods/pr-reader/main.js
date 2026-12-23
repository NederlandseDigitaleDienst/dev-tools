// Read a pull request and ask an agent about the lines you point at.
// Reads only: `git` and the source's program (`gh`) run on the machine of the space this panel is
// in; nothing is written to the repository or to the forge. Where pull requests come from is in
// sources.js; this file only uses the shape `loadPR` returns.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, theme, settings, props, run, nextCommand, checking } from "herdr";
import { detect, parseRemote, parseRequest } from "./sources.js";
import { worktrees, pickWorktree } from "./worktrees.js";
import { createHash } from "crypto";
import { patchRows, splitRows, wrapText, wrapCount, refine, fingerprint } from "./patch.js";

// This mod's folder name: how it finds its own pane.
const MOD = "pr-reader";
const FILE_ROW = 26, FILE_LIST = 300, MAX_EXCERPT = 300, SPLIT_MIN_CHARS = 20, SPLIT_CHARS = 36, SIDE_STEP = 8;

const machineOf = (id) => (id && id.includes("/") ? id.slice(0, id.indexOf("/")) : null);
const short = (address) => (address.includes("/") ? address.slice(address.indexOf("/") + 1) : address);
const rowHeight = (size) => Math.ceil(size * 1.8), charWidth = (size) => size * 0.64;
const firstLine = (text) => (text || "").trim().split("\n")[0] || "failed";

function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* state is a convenience */ }
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// A piece of a line cut where its marks begin and end: [[text, kind | null], …]. `offset` is
// where the piece starts in the line; marks are [start, end, kind], sorted, in line characters.
function segments(text, offset, marks) {
  const out = [];
  let at = 0;
  for (const [start, end, kind] of marks) {
    const from = Math.max(at, start - offset), to = Math.min(text.length, end - offset);
    if (to <= from) continue;
    if (from > at) out.push([text.slice(at, from), null]);
    out.push([text.slice(from, to), kind]);
    at = to;
  }
  if (at < text.length || !out.length) out.push([text.slice(at), null]);
  return out;
}

// Options that keep the key list open when switched from it.
const SWITCHES = new Set(["split", "wrap", "words", "whitespace", "continuous", "unreviewed-only"]);

const range = (numbers) => {
  const low = Math.min(...numbers), high = Math.max(...numbers);
  return low === high ? String(low) : `${low}-${high}`;
};

export default class PrReader extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new(); this.fileScroll = VirtualListScrollHandle.new();
    this.files = []; this.shown = []; this.reviewed = {};
    // What the diff list shows, one entry per list item: the file it belongs to and, in `itemAt`,
    // a row of that file (a patch row in unified view, a pair in split view), -1 for a file's
    // header or -2 for its "no text diff" note. `spans` says where each file's items are.
    this.itemFile = []; this.itemAt = []; this.spans = new Map(); this.drawn = { split: false }; this.version = 0;
    this.continuous = load("continuous", false) === true; this.folds = { files: {}, hunks: {} };
    this.words = load("words", true) !== false; this.blanks = load("whitespace", true) !== false;
    this.longest = 0; this.longestSide = 0; this.digits = 3; this.help = false;
    // `split` is what the person chose; `mode` is what is drawn (unified when too narrow).
    this.split = load("split", false) === true; this.mode = "unified"; this.side = 0;
    this.wrap = load("wrap", false) === true; this.wrapAt = 0; this.sizes = null; this.tops = null;
    this.pr = null; this.open = null; this.anchor = null; this.head = null;
    this.query = ""; this.todoOnly = false; this.loads = 0; this.tab = null;
    this.number = InputState.new({ placeholder: "PR number" });
    this.filter = InputState.new({ placeholder: "Filter files" });
    for (const input of [this.number, this.filter]) {
      input.on("focus", (_e, cx) => { this.typing = input; cx.notify(); });
      input.on("blur", (_e, cx) => { if (this.typing === input) this.typing = null; cx.notify(); });
    }
    this.number.on("submit", (_e, cx) => { this.fetch(this.number.value(), cx); this.leaveInput(); });
    this.filter.on("submit", (_e, cx) => { this.leaveInput(); cx.notify(); });
    this.filter.on("change", (_e, cx) => { this.query = this.filter.value().trim().toLowerCase(); this.refilter(); cx.notify(); });
    if (checking()) return;
    cx.spawn(async (cx) => { for (;;) { const command = await nextCommand(); this.command(command, cx); cx.notify(); } });
  }

  // On first show, not in init: a copy that starts hidden cannot tell which tab it is in.
  // Opened on a pull request (`props: { pr: 123 }`), else back to the one last read in this checkout.
  start(cx) {
    this.started = true;
    if (checking()) return;
    cx.spawn(async (cx) => {
      await cx.sleep(0); // not during the render that called this
      const asked = props()?.pr;
      const root = asked ? null : await this.root().catch(() => null);
      const last = asked ?? (root && load("last", {})[`${root.on ?? ""}|${root.path}`]);
      if (last && !this.pr && !this.loading) { this.number.set_value(String(last)); this.fetch(String(last), cx); }
    });
  }

  // ---- where this panel is: its tab, that tab's machine, the terminals beside it ----

  where() {
    const f = focused();
    this.tab ??= f?.tab ?? null;
    // A pane copy belongs to the tab it was first shown in; a copy in a layout follows the shown tab.
    if (!this.pinned && this.tab && panes().some((p) => p.mod === MOD && p.tab === this.tab)) this.pinned = true;
    const tab = (this.pinned ? this.tab : f?.tab ?? this.tab) ?? null;
    const space = spaces().find((s) => s.tabs.some((t) => t.id === tab)) ?? spaces().find((s) => s.active);
    const on = space?.machine ?? machineOf(tab);
    const beside = panes().filter((p) => p.terminal && p.tab === tab);
    // The terminal the person last used next to this panel is where questions go.
    if (f?.pane && f.terminal && beside.some((p) => p.pane === f.pane)) this.last = f.terminal;
    const others = panes().filter((p) => p.terminal && p.tab !== tab && machineOf(p.terminal) === on);
    return { tab, space, on, beside, candidates: [...beside, ...others] };
  }

  target(w = this.where()) {
    if (this.picked && w.candidates.some((p) => p.terminal === this.picked)) return this.picked;
    if (this.last && w.beside.some((p) => p.terminal === this.last)) return this.last;
    return w.beside[0]?.terminal ?? null;
  }

  label(pane, w) {
    if (!pane) return "no terminal";
    const name = pane.name || pane.program?.name || pane.app || "terminal";
    if (pane.tab === w.tab) return `${name} · ${short(pane.terminal)}`;
    const tab = spaces().flatMap((s) => s.tabs.map((t) => ({ ...t, space: s.name }))).find((t) => t.id === pane.tab);
    return `${tab ? `${tab.space} / ${tab.name}` : "other tab"} · ${name} · ${short(pane.terminal)}`;
  }

  // The checkout the target terminal is in, on its machine.
  async root() {
    const w = this.where(), target = this.target(w);
    const cwd = w.candidates.find((p) => p.terminal === target)?.cwd || w.space?.folder || undefined;
    const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on: w.on });
    return top.code === 0 ? { path: top.stdout.trim(), on: w.on } : { path: null, on: w.on };
  }

  // ---- loading ----

  fetch(text, cx) {
    const request = parseRequest(text);
    if (!request) { this.say("Type a pull request number, like 123, or paste its address", "warning"); cx.notify(); return; }
    const load_id = ++this.loads;
    this.loading = true; this.message = null;
    cx.spawn(async (cx) => {
      try {
        const root = await this.root();
        if (load_id !== this.loads) return;
        const place = root.on ?? "this computer";
        if (!root.path) throw new Error(`No git checkout found on ${place}: open this panel beside a terminal that is inside the repository`);
        const at = { cwd: root.path, on: root.on, timeout: 120000 };
        // What a source runs: a program in the checkout, on its machine.
        const program = async (command, args) => {
          let result;
          try { result = await exec(command, args, at); } catch (e) { throw new Error(`Cannot run ${command} on ${place}: ${firstLine(String(e))}`); }
          if (result.code !== 0) throw new Error(firstLine(result.stderr || result.stdout));
          return result.stdout;
        };
        const origin = await exec("git", ["remote", "get-url", "origin"], at);
        const remote = origin.code === 0 ? origin.stdout.trim() : "";
        const source = detect(remote, program);
        if (!source) throw new Error(`Only GitHub repositories are supported (origin: ${remote ? parseRemote(remote)?.host ?? "not a forge address" : "none"})`);
        if (!source.owns(request)) throw new Error(`That pull request is in ${request.host}/${request.repo}; this checkout's origin is ${source.repo}`);
        const pr = await source.loadPR(request.number);
        const head = await exec("git", ["rev-parse", "HEAD"], at).catch(() => null);
        // An agent's terminal often stays in the main checkout while the agent works in a worktree,
        // so prefer the worktree that has the pull request's branch, or else its head, checked out.
        const listed = await exec("git", ["worktree", "list", "--porcelain"], at).catch(() => null);
        const tree = pickWorktree(listed?.code === 0 ? worktrees(listed.stdout) : [], pr, root.path);
        if (load_id !== this.loads) return;
        const key = `${source.key}#${pr.number}`;
        const kept = this.pr?.key === key ? this.open : null;
        const files = pr.files.map((file) => ({ ...file, version: file.version ?? fingerprint(file.patch) }));
        const folds = load(`folds:${key}`, {});
        this.folds = { files: { ...folds.files }, hunks: { ...folds.hunks } };
        this.pr = { ...pr, files: undefined, key, source: source.name, checkout: tree.head ?? (head?.code === 0 ? head.stdout.trim() : null), worktree: tree.label, found: tree.found, short: (pr.head ?? "").slice(0, 7) };
        this.files = files; this.reviewed = load(`reviewed:${key}`, {}).files ?? {};
        this.incomplete = files.length < (pr.changedFiles ?? 0);
        const last = load("last", {}); last[`${root.on ?? ""}|${root.path}`] = pr.number; save("last", last);
        this.refilter();
        this.show(files.some((f) => f.path === kept) ? kept : (this.shown[0] ?? files[0])?.path ?? null, kept !== null);
      } catch (e) {
        if (load_id === this.loads) this.say(String(e.message ?? e), "error");
      } finally {
        if (load_id === this.loads) this.loading = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  // ---- files ----

  state(file) {
    const seen = this.reviewed[file.path];
    return seen === undefined ? "todo" : seen === file.version ? "done" : "changed";
  }

  refilter() {
    this.shown = this.files.filter((f) => (!this.query || f.path.toLowerCase().includes(this.query)) && (!this.todoOnly || this.state(f) !== "done" || f.path === this.open));
    if (this.continuous) this.build();
  }

  file() { return this.files.find((f) => f.path === this.open) ?? null; }

  // A file's patch as rows, read once: the rows, their side-by-side pairs, which pair each row is
  // in, and the word differences found so far.
  doc(file) {
    if (file.doc) return file.doc;
    const rows = file.patch ? patchRows(file.patch) : [], pairs = splitRows(rows), pairOf = new Array(rows.length);
    pairs.forEach((pair, k) => { for (const i of [pair.full, pair.left, pair.right]) if (i !== undefined && i !== null) pairOf[i] = k; });
    let longest = 0, longestSide = 0, number = 0, hunks = 0;
    for (const row of rows) {
      longest = Math.max(longest, row.text.length); number = Math.max(number, row.old ?? 0, row.new ?? 0);
      if (row.kind === "@") hunks++; else if (row.kind !== "\\") longestSide = Math.max(longestSide, row.text.length);
    }
    return (file.doc = { rows, pairs, pairOf, longest, longestSide, hunks, digits: String(number).length, marks: new Map() });
  }

  // ---- folding ----
  // Kept per pull request: `files[path]` is true (folded) or false (open) once the person chose,
  // and `hunks[path]` is true (all folded) or a list of folded hunk numbers.

  folded(file) { return this.folds.files[file.path] ?? this.state(file) === "done"; }

  hides(file, hunk) {
    const hidden = this.folds.hunks[file.path];
    return hidden === true || (Array.isArray(hidden) && hidden.includes(hunk));
  }

  keepFolds() { if (this.pr) save(`folds:${this.pr.key}`, this.folds); }

  // The fold key: the file or hunk the cursor is on (from a line, the hunk it is in).
  fold() {
    const k = this.head;
    if (k === null || !this.itemFile[k]) return;
    const file = this.itemFile[k], at = this.itemAt[k];
    if (at < 0) this.folds.files[file.path] = !this.folded(file);
    else {
      const doc = this.doc(file), hunk = doc.rows[this.under(k)[0]].hunk, now = this.folds.hunks[file.path];
      let list = now === true ? Array.from({ length: doc.hunks }, (_x, i) => i) : [...(now ?? [])];
      list = list.includes(hunk) ? list.filter((h) => h !== hunk) : [...list, hunk];
      if (!list.length) delete this.folds.hunks[file.path]; else this.folds.hunks[file.path] = list.length >= doc.hunks ? true : list;
    }
    this.keepFolds(); this.build(); this.reveal(this.head);
  }

  // All files at once (in the one-file view: all hunks of this file): fold while any is open.
  foldAll() {
    if (this.continuous) {
      const open = this.shown.some((f) => !this.folded(f));
      for (const f of this.shown) this.folds.files[f.path] = open;
    } else if (this.open) {
      if (this.folds.hunks[this.open] === true) delete this.folds.hunks[this.open]; else this.folds.hunks[this.open] = true;
    }
    this.keepFolds(); this.build(); this.reveal(this.head);
  }

  // Levels: 1 file headers only, 2 file and hunk headers, 3 everything. For every file in the
  // all-files view; in the one-file view, where 1 has no meaning, 1 and 2 fold this file's hunks.
  level(n) {
    for (const f of this.continuous ? this.files : [this.file()].filter(Boolean)) {
      if (this.continuous) this.folds.files[f.path] = n === 1;
      if (n === 3) delete this.folds.hunks[f.path]; else if (n === 2 || !this.continuous) this.folds.hunks[f.path] = true;
    }
    this.keepFolds(); this.build(); this.reveal(this.head);
  }

  // ---- what the diff list shows ----

  // Builds the list anew for the view (`mode`: unified or split; one file or all), keeping the
  // cursor on the same lines, or on the header they went behind.
  build(mode = this.mode) {
    const keep = this.capture(), split = mode === "split", itemFile = [], itemAt = [];
    this.mode = mode; this.spans = new Map();
    let longest = 0, longestSide = 0, digits = 3;
    for (const file of this.continuous ? this.shown : [this.file()].filter(Boolean)) {
      const start = this.continuous ? itemFile.length : -1;
      if (this.continuous) { itemFile.push(file); itemAt.push(-1); }
      if (!this.continuous || !this.folded(file)) {
        const doc = this.doc(file), hidden = this.folds.hunks[file.path];
        const shows = (row) => row.kind === "@" || !hidden || (hidden !== true && !hidden.includes(row.hunk));
        longest = Math.max(longest, doc.longest); longestSide = Math.max(longestSide, doc.longestSide); digits = Math.max(digits, doc.digits);
        if (!doc.rows.length) { if (this.continuous) { itemFile.push(file); itemAt.push(-2); } }
        else if (split) doc.pairs.forEach((pair, k) => { if (shows(doc.rows[pair.full ?? pair.left ?? pair.right])) { itemFile.push(file); itemAt.push(k); } });
        else doc.rows.forEach((row, i) => { if (shows(row)) { itemFile.push(file); itemAt.push(i); } });
      }
      this.spans.set(file.path, { file, start, end: itemFile.length - 1 });
    }
    this.itemFile = itemFile; this.itemAt = itemAt; this.drawn = { split }; this.version++;
    this.longest = longest; this.longestSide = longestSide; this.digits = digits;
    const at = keep ? [this.locate(keep.path, keep.first), this.locate(keep.path, keep.last)] : [-1, -1];
    [this.anchor, this.head] = at[0] < 0 || at[1] < 0 ? [null, null] : keep.backward ? [at[1], at[0]] : at;
  }

  // Where the cursor is, in terms that outlive the list: the file and its patch rows (-1: the header).
  capture() {
    const file = this.head === null ? null : this.itemFile[this.head];
    if (!file) return null;
    const rows = this.selected();
    return { path: file.path, first: rows[0] ?? -1, last: rows[rows.length - 1] ?? -1, backward: this.anchor !== null && this.anchor > this.head };
  }

  // The list item showing a file's patch row, or the nearest one above it when it is folded away.
  locate(path, row) {
    const span = this.spans.get(path);
    if (!span) return -1;
    if (row < 0) return span.start;
    const want = this.drawn.split ? this.doc(span.file).pairOf[row] : row;
    let low = span.start, high = span.end;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.itemAt[mid] >= 0 && this.itemAt[mid] <= want) low = mid; else high = mid - 1;
    }
    return low < 0 ? (span.end >= 0 ? 0 : -1) : low;
  }

  // The cursor decides which file is "open" in the all-files view.
  follow() {
    const file = this.continuous && this.head !== null ? this.itemFile[this.head] : null;
    if (!file || file.path === this.open) return;
    this.open = file.path;
    this.reveal(this.shown.indexOf(file), this.fileScroll);
  }

  // Opens a file: on its own, or in the all-files view by going to its header.
  show(path, keep = false) {
    this.open = path;
    if (this.todoOnly) this.refilter();
    if (!keep) { this.anchor = this.head = null; this.side = 0; }
    this.build();
    if (!keep && this.continuous) {
      const span = this.spans.get(path);
      if (span) { this.anchor = this.head = span.start; this.scroll.scroll_to_item(span.start, "top"); }
    } else if (!keep && this.itemAt.length) this.scroll.scroll_to_item(0);
    this.reveal(this.shown.findIndex((f) => f.path === path), this.fileScroll);
  }

  // The next or previous file; in the all-files view, going back first reaches this file's header.
  step(by) {
    if (!this.shown.length) return;
    const i = this.shown.findIndex((f) => f.path === this.open);
    const inside = this.continuous && by < 0 && this.head !== null && this.itemAt[this.head] !== -1;
    this.show(this.shown[clamp(i < 0 ? 0 : inside ? i : i + by, 0, this.shown.length - 1)].path);
  }

  toggleReviewed() {
    const file = this.file();
    if (!file || !this.pr) return;
    const done = this.state(file) === "done";
    if (done) delete this.reviewed[file.path]; else this.reviewed[file.path] = file.version;
    save(`reviewed:${this.pr.key}`, { head: this.pr.head, files: this.reviewed });
    // A reviewed file folds, one taken back opens: the person's earlier choice for it is dropped.
    delete this.folds.files[file.path]; this.keepFolds();
    if (done) { this.refilter(); this.build(); return; }
    // On to the next file still to read, below this one first.
    const i = this.shown.findIndex((f) => f.path === file.path);
    const next = [...this.shown.slice(i + 1), ...this.shown.slice(0, Math.max(0, i))].find((f) => this.state(f) !== "done");
    this.refilter();
    if (next) this.show(next.path); else this.build();
  }

  // ---- selection ----
  // `anchor` and `head` index list items. What is asked about is always the patch rows under the
  // selection, and a selection stays within one file.

  count() { return this.itemAt.length; }

  // The patch row indexes (in its file) a list item stands for.
  under(k) {
    const at = this.itemAt[k];
    if (at === undefined || at < 0) return [];
    if (!this.drawn.split) return [at];
    const pair = this.doc(this.itemFile[k]).pairs[at];
    if (pair.full !== undefined) return [pair.full];
    return pair.left === pair.right ? [pair.left] : [pair.left, pair.right].filter((i) => i !== null);
  }

  isHeader(k) { return this.itemAt[k] >= 0 && this.doc(this.itemFile[k]).rows[this.under(k)[0]]?.kind === "@"; }

  selection() {
    if (this.head === null) return null;
    const anchor = this.anchor ?? this.head;
    return [Math.min(anchor, this.head), Math.max(anchor, this.head)];
  }

  // The selected patch row indexes, in patch order.
  selected() {
    const sel = this.selection(), found = new Set();
    if (sel) for (let k = sel[0]; k <= sel[1]; k++) for (const i of this.under(k)) found.add(i);
    return [...found].sort((x, y) => x - y);
  }

  // The item nearest to `k` in the file the selection started in.
  within(k) {
    const span = this.spans.get(this.itemFile[this.anchor ?? k]?.path);
    return span ? clamp(k, Math.max(0, span.start), span.end) : k;
  }

  hunkEnd(k) {
    let end = k;
    while (end + 1 < this.count() && this.itemAt[end + 1] >= 0 && this.itemFile[end + 1] === this.itemFile[k] && !this.isHeader(end + 1)) end++;
    return end;
  }

  // A press on a row: a hunk header takes its whole hunk; shift extends from the anchor.
  press(k, extend) {
    if (k < 0 || k >= this.count()) return;
    if (extend && this.anchor !== null) { this.head = this.within(k); return; }
    if (this.isHeader(k)) { this.anchor = k; this.head = this.hunkEnd(k); return; }
    this.anchor = this.head = k;
  }

  // A press with the mouse: on a file's header it also folds or opens the file.
  point(k, extend) {
    this.press(k, extend);
    if (!extend && this.itemAt[k] === -1) { this.dragging = false; this.fold(); }
    this.follow();
  }

  move(by, extend) {
    if (!this.count()) return;
    // From a whole hunk or a range, a plain step starts again at its first row.
    const from = extend ? this.head : this.selection()?.[0] ?? null;
    let k = clamp((from ?? (by > 0 ? -1 : this.count())) + by, 0, this.count() - 1);
    if (extend && this.anchor !== null) k = this.within(k);
    this.head = k;
    if (!extend || this.anchor === null) this.anchor = k;
    this.reveal(k);
  }

  // A screenful of lines: the cursor moves that far and the view follows it.
  page(by) {
    const lines = Math.floor((this.scroll.viewport_size()?.height ?? 0) / rowHeight(settings().font_size)) - 1;
    this.move(by * (lines >= 2 ? lines : 20), false);
  }

  // The next or previous section: a hunk, or a file's header in the all-files view. In the
  // one-file view it goes on into the next file.
  hunk(by) {
    const section = (k) => this.itemAt[k] === -1 || this.isHeader(k);
    const from = this.selection()?.[0] ?? (by > 0 ? -1 : this.count());
    let next = -1;
    for (let k = from + by; k >= 0 && k < this.count() && next < 0; k += by) if (section(k)) next = k;
    if (next < 0 && !this.continuous) {
      const file = this.shown[this.shown.findIndex((f) => f.path === this.open) + by];
      if (!file || this.shown[0]?.path === this.open && by < 0) return;
      this.show(file.path);
      for (let k = by > 0 ? 0 : this.count() - 1; k >= 0 && k < this.count() && next < 0; k += by) if (section(k)) next = k;
    }
    if (next < 0) return;
    this.press(next, false);
    this.reveal(next);
  }

  // ---- split view ----

  // The fixed part of one split column: number, sign and their gaps.
  cell(size) { return Math.ceil(this.digits * charWidth(size)) + 4 + 6 + 8 + charWidth(size) * 2 + 8; }

  // Split needs room for two columns of at least SPLIT_CHARS characters (fewer when the file's
  // lines are shorter, never under SPLIT_MIN_CHARS) plus the scrollbar.
  splitFits(width, size) {
    const chars = Math.max(SPLIT_MIN_CHARS, Math.min(SPLIT_CHARS, this.longestSide ?? 0));
    return width >= 2 * (this.cell(size) + chars * charWidth(size)) + 3 + 14;
  }

  // How many characters of a line one split column shows.
  splitChars(width, size) { return Math.max(1, Math.floor(((width - 3 - 14) / 2 - this.cell(size)) / charWidth(size))); }

  // Both columns move sideways together, by characters.
  slide(by) {
    const most = Math.max(0, (this.longestSide ?? 0) - (this.columns ?? SPLIT_CHARS) + 4);
    this.side = Math.max(0, Math.min(most, this.side + by));
  }

  // scroll_to_item moves only as far as needed to show the row.
  reveal(i, scroll = this.scroll) {
    if (Number.isInteger(i) && i >= 0) scroll.scroll_to_item(i);
  }

  // ---- asking ----

  // The selected rows and their line numbers: on the new side when any is there, else the old.
  lines() {
    const file = this.file(), all = file ? this.doc(file).rows : [];
    const rows = this.selected().map((i) => all[i]);
    const fresh = rows.filter((row) => row.kind === "+" || row.kind === " ").map((row) => row.new);
    const gone = rows.filter((row) => row.kind === "-").map((row) => row.old);
    return { file, all, rows, fresh, gone };
  }

  // What the agent gets: the pull request, its head commit, the file and the lines.
  reference(withExcerpt) {
    const { file, all, rows, fresh, gone } = this.lines();
    const lines = fresh.length ? `:${range(fresh)} (new side)` : gone.length ? `:${range(gone)} (old side)` : "";
    const where = `PR #${this.pr.number} (head ${this.pr.short}${this.pr.worktree ? `, worktree ${this.pr.worktree}` : ""}) ${file.path}${lines}`;
    if (!withExcerpt) return `${where}: `;
    const source = rows.length ? rows : all;
    const excerpt = source.slice(0, MAX_EXCERPT).map((row) => row.raw);
    if (source.length > MAX_EXCERPT) excerpt.push(`… (${source.length - MAX_EXCERPT} more lines)`);
    return excerpt.length ? `${where}\n\`\`\`diff\n${excerpt.join("\n")}\n\`\`\`\n` : `${where}: `;
  }

  // The same lines on the forge's page for the pull request: `#diff-<sha256 of the path>` and
  // R<line> on the new side or L<line> on the old.
  link() {
    const { file, fresh, gone } = this.lines();
    if (!this.pr?.url || !/^https?:\/\//.test(this.pr.url)) return null;
    if (!file) return `${this.pr.url}/files`;
    const [side, numbers] = fresh.length ? ["R", fresh] : gone.length ? ["L", gone] : ["", []];
    const low = Math.min(...numbers), high = Math.max(...numbers);
    const lines = !numbers.length ? "" : low === high ? `${side}${low}` : `${side}${low}-${side}${high}`;
    return `${this.pr.url}/files#diff-${createHash("sha256").update(file.path).digest("hex")}${lines}`;
  }

  browse(cx) {
    const url = this.link();
    if (!url) { this.say("Load a pull request first", "warning"); return; }
    cx.open_url(url);
    this.say(`Opened in the browser: ${url}`);
  }

  copy(cx, withExcerpt) {
    if (!this.pr || !this.file()) { this.say("Load a pull request and pick a file first", "warning"); return; }
    const text = this.reference(withExcerpt);
    cx.write_to_clipboard(text);
    this.say(`Copied: ${firstLine(text).replace(/: $/, "")}${withExcerpt ? " (with the diff)" : ""}`);
  }

  ask(cx, withExcerpt) {
    if (!this.pr || !this.file()) { this.say("Load a pull request and pick a file first", "warning"); return; }
    if (this.asking) return;
    const w = this.where(), target = this.target(w);
    if (!target) { this.say("No terminal to ask: split one beside this panel, or pick a target", "warning"); return; }
    const text = this.reference(withExcerpt), before = cx.read_from_clipboard();
    this.asking = true; this.message = null;
    cx.write_to_clipboard(text);
    run("pane.focus", { terminal: target });
    cx.spawn(async (cx) => {
      try {
        // Paste only once the target really has the keyboard: a paste goes to whatever is focused.
        let there = false;
        for (let tries = 0; tries < 12 && !there; tries++) { await cx.sleep(50); there = focused()?.terminal === target; }
        if (there) { run("terminal.paste"); await cx.sleep(400); }
        else this.say(`Could not focus ${short(target)}, so nothing was pasted. Show that terminal in a pane and try again.`, "error");
      } finally {
        if (before !== undefined) cx.write_to_clipboard(before);
        this.asking = false;
        cx.notify();
      }
    });
  }

  // ---- commands: keys, clicks and `<mod>.<command>` bindings all come through here ----

  command(name, cx) {
    switch (name) {
      case "focus": this.handle.focus(); break;
      case "down": this.move(1, false); break;
      case "up": this.move(-1, false); break;
      case "extend-down": this.move(1, true); break;
      case "extend-up": this.move(-1, true); break;
      case "page-down": this.page(1); break;
      case "page-up": this.page(-1); break;
      case "top": this.move(-this.count(), false); break;
      case "bottom": this.move(this.count(), false); break;
      case "next-hunk": this.hunk(1); break;
      case "prev-hunk": this.hunk(-1); break;
      case "next-file": this.step(1); break;
      case "prev-file": this.step(-1); break;
      case "ask": this.ask(cx, false); break;
      case "ask-with-diff": this.ask(cx, true); break;
      case "reviewed": this.toggleReviewed(); break;
      case "unreviewed-only": this.todoOnly = !this.todoOnly; this.refilter(); break;
      case "filter": this.filter.focus(); break;
      case "number": this.number.focus(); break;
      case "split": this.split = !this.split; save("split", this.split); break;
      case "wrap": this.wrap = !this.wrap; save("wrap", this.wrap); break;
      case "scroll-right": if (this.mode === "split" && !this.wrap) this.slide(SIDE_STEP); break;
      case "scroll-left": if (this.mode === "split" && !this.wrap) this.slide(-SIDE_STEP); break;
      case "reload": if (this.pr) this.fetch(String(this.pr.number), cx); break;
      case "browse": this.browse(cx); break;
      case "copy": this.copy(cx, false); break;
      case "copy-with-diff": this.copy(cx, true); break;
      case "words": this.words = !this.words; save("words", this.words); break;
      case "whitespace": this.blanks = !this.blanks; save("whitespace", this.blanks); break;
      case "continuous": {
        this.continuous = !this.continuous; save("continuous", this.continuous);
        const fresh = this.head === null;
        this.build();
        if (fresh && this.open) this.show(this.open); else if (this.head !== null) this.scroll.scroll_to_item(this.head, "center");
        break;
      }
      case "fold": this.fold(); break;
      case "fold-all": this.foldAll(); break;
      case "level-1": this.level(1); break;
      case "level-2": this.level(2); break;
      case "level-3": this.level(3); break;
      case "help": this.help = !this.help; break;
      case "clear":
        if (this.help) this.help = false;
        else { this.anchor = this.head = null; this.message = null; this.picking = false; }
        break;
    }
    if (this.help && name !== "help" && !SWITCHES.has(name)) this.help = false;
    this.follow();
  }

  key(e, cx) {
    if (this.typing) {
      if (e.key === "escape") { this.leaveInput(); cx.stop_propagation(); cx.notify(); }
      return;
    }
    const m = e.modifiers;
    if (m.control || m.alt || m.platform) return;
    // Letters by the key, whatever shift makes of it; punctuation by the character typed.
    const char = e.key_char ?? e.key, key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const shift = m.shift || (char.length === 1 && char !== char.toLowerCase());
    const name =
      key === "down" || key === "j" ? (shift ? "extend-down" : "down") : key === "up" || key === "k" ? (shift ? "extend-up" : "up")
      : key === "pagedown" ? "page-down" : key === "pageup" ? "page-up" : key === "space" ? (shift ? "page-up" : "page-down")
      : char === "?" || (char === "/" && m.shift) ? "help"
      : key === "g" ? (shift ? "bottom" : "top") : key === "home" ? "top" : key === "end" ? "bottom"
      : key === "n" ? "next-hunk" : key === "p" ? "prev-hunk"
      : char === "]" || key === "right" ? "next-file" : char === "[" || key === "left" ? "prev-file"
      : key === "a" ? (shift ? "ask-with-diff" : "ask") : key === "y" ? (shift ? "copy-with-diff" : "copy") : key === "enter" ? "browse"
      : key === "c" ? "continuous" : key === "d" ? "words" : key === "e" ? "whitespace"
      : key === "z" || key === "tab" ? (shift ? "fold-all" : "fold") : char === "1" || char === "2" || char === "3" ? `level-${char}`
      : key === "v" ? "reviewed" : key === "u" ? "unreviewed-only" : key === "r" ? "reload"
      : key === "w" ? "wrap" : key === "s" ? "split" : key === "l" ? "scroll-right" : key === "h" ? "scroll-left"
      : char === "/" ? "filter" : char === "#" ? "number" : key === "escape" ? "clear" : null;
    if (!name) return;
    const field = name === "filter" ? this.filter : name === "number" ? this.number : null, before = field?.value();
    this.command(name, cx);
    // The key that opened a field must not end up typed in it.
    if (field) cx.spawn(async (cx) => { await cx.sleep(40); if (field.value() === before + char) field.set_value(before); });
    cx.stop_propagation(); cx.notify();
  }

  leaveInput() { this.typing?.blur(); this.typing = null; this.handle.focus(); }
  say(text, level = "info") { this.message = { text, level }; }

  // Wrapping: a long line becomes a taller list item, one row height per piece, so a display
  // row is still one diff line for keys, clicks and Ask. Heights are kept until the file, the
  // view, the width in characters or the font size changes.
  measure(cols, size) {
    const key = `${this.version}|${cols}|${size}`;
    if (key === this.measured) return;
    this.measured = key; this.wrapAt = cols;
    if (!cols) { this.sizes = this.tops = null; return; }
    const height = rowHeight(size), count = this.count(), sizes = new Array(count), tops = new Array(count + 1);
    const pieces = (rows, i) => {
      const row = i === null || i === undefined ? null : rows[i];
      return !row || row.kind === "@" || row.kind === "\\" ? 1 : wrapCount(row.text, cols);
    };
    let top = 0;
    for (let k = 0; k < count; k++) {
      const at = this.itemAt[k], doc = at < 0 ? null : this.doc(this.itemFile[k]), pair = doc && this.drawn.split ? doc.pairs[at] : null;
      const lines = !doc ? 1 : !pair ? pieces(doc.rows, at) : pair.full !== undefined ? 1 : Math.max(pieces(doc.rows, pair.left), pieces(doc.rows, pair.right));
      tops[k] = top; sizes[k] = lines * height; top += sizes[k];
    }
    tops[count] = top;
    this.sizes = sizes; this.tops = tops;
  }

  // Which diff row a pointer event is over. Event positions are window px; the list scrolls in the px we write.
  rowAt(e, size) {
    if (!e.local_position) return -1;
    const zoom = settings().zoom || 1;
    if (e.bounds && e.local_position.x > e.bounds.width - 14 * zoom) return -1; // the scrollbar
    const y = e.local_position.y / zoom + this.scroll.offset().y;
    if (!this.tops) return Math.floor(y / rowHeight(size));
    // Rows of different heights: the last one starting at or above y.
    let low = 0, high = this.tops.length - 1;
    if (y < 0 || y >= this.tops[high]) return -1;
    while (high - low > 1) { const mid = (low + high) >> 1; if (this.tops[mid] <= y) low = mid; else high = mid; }
    return low;
  }

  // ---- drawing ----

  button(id, text, t, { on, primary, active, title, shrink } = {}) {
    return div().id(id).h(26).px(10).flex().items_center().when(!shrink, (e) => e.flex_none()).when(Boolean(shrink), (e) => e.flex_shrink(1).min_w(60).max_w(260)).rounded(6).text_size(12).cursor_pointer()
      .when(Boolean(primary), (e) => e.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary, (e) => e.border_1().border_color(active ? t.accent : t.border).text_color(active ? t.foreground : t.muted).hover((s) => s.bg(t.hover)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { on(cx, e); cx.notify(); })
      .child(div().min_w(0).truncate().child(title ?? text));
  }

  field(id, state, t, width) {
    const box = div().id(id).h(26).px(8).flex().items_center().rounded(6).border_1().border_color(this.typing === state ? t.accent : t.border).cursor_text()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(Input.new(state).h_full().text_size(12).text_color(t.foreground));
    return width ? box.w(width).flex_none() : box.flex_1().min_w(90);
  }

  fileRow(file, t) {
    const parts = file.path.split("/"), name = parts.pop(), state = this.state(file);
    const letter = { added: "A", removed: "D", renamed: "R", copied: "C" }[file.status] ?? "M";
    return h_flex().w_full().h(FILE_ROW).flex_none().pl(8).pr(14).gap(6).items_center().rounded(6).cursor_pointer()
      .when(this.open === file.path, (e) => e.bg(t.selected))
      .child(div().w(12).flex_none().text_size(11).text_color(state === "done" ? t.ansi2 : state === "changed" ? t.blocked : t.dim).child(state === "done" ? "✓" : state === "changed" ? "↻" : "·"))
      .child(div().w(10).flex_none().text_size(11).text_color(letter === "A" ? t.ansi2 : letter === "D" ? t.ansi1 : t.blocked).child(letter))
      .child(h_flex().flex_1().min_w(0).when(state === "done", (e) => e.opacity(0.55))
        .child(div().flex_shrink(1).min_w(0).truncate().text_color(t.dim).child(parts.length ? parts.join("/") + "/" : ""))
        .child(div().flex_none().max_w(220).truncate().child(name)))
      .when(file.additions > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${file.additions}`)))
      .when(file.deletions > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${file.deletions}`)));
  }

  // What to point out inside a changed line: [[start, end, kind], …] or null. Word differences
  // come from the line it is paired with (as in split view) and are worked out when first drawn.
  marks(doc, i) {
    const row = doc.rows[i];
    if ((!this.words && !this.blanks) || (row.kind !== "+" && row.kind !== "-")) return null;
    if (this.words && !doc.marks.has(i)) {
      const pair = doc.pairs[doc.pairOf[i]];
      const found = pair.left !== null && pair.right !== null && pair.left !== pair.right ? refine(doc.rows[pair.left].text, doc.rows[pair.right].text) : null;
      if (pair.left !== null) doc.marks.set(pair.left, found?.old ?? null);
      if (pair.right !== null) doc.marks.set(pair.right, found?.new ?? null);
    }
    const list = [];
    for (const [start, end] of (this.words && doc.marks.get(i)) || []) list.push([start, end, "word"]);
    for (const [start, end] of (this.blanks && row.ws) || []) list.push([start, end, "ws"]);
    return list.length ? list.sort((x, y) => x[0] - y[0]) : null;
  }

  // The text of one visual row, with its marks tinted. A continuation of a wrapped line starts
  // with the line's indentation and a marker.
  piece(text, indent, first, t, marks, offset, tint) {
    const cut = marks ? segments(text, offset, marks) : null;
    const body = !cut || (cut.length === 1 && !cut[0][1]) ? div().flex_1().min_w(0).truncate().child(text || " ")
      : h_flex().flex_1().min_w(0).overflow_hidden().children(cut.map(([part, kind]) => div().flex_none()
        .when(kind === "word", (e) => e.bg((tint ?? t.accent) + "66")).when(kind === "ws", (e) => e.bg(t.ansi1 + "88")).child(part)));
    if (first) return body;
    return h_flex().flex_1().min_w(0).overflow_hidden()
      .child(div().flex_none().text_color(t.dim).child(" ".repeat(indent) + "↪ "))
      .child(body);
  }

  // A line cut for drawing: its pieces and where each starts in the line.
  cut(row, from) {
    const { indent, parts } = this.wrapAt && row.kind !== "\\" ? wrapText(row.text, this.wrapAt) : { indent: 0, parts: [row.text.slice(from)] };
    let at = this.wrapAt ? 0 : from;
    return { indent, parts: parts.map((text) => { const part = { text, at }; at += text.length; return part; }) };
  }

  // A file's header in the all-files view.
  fileHead(file, selected, t, size) {
    const parts = file.path.split("/"), name = parts.pop(), state = this.state(file);
    const letter = { added: "A", removed: "D", renamed: "R", copied: "C" }[file.status] ?? "M";
    return h_flex().w_full().h(rowHeight(size)).flex_none().gap(8).items_center().bg(selected ? t.selected : t.raised).border_t(1).border_color(t.border)
      .child(div().w(3).h_full().flex_none().when(selected, (e) => e.bg(t.accent)))
      .child(div().flex_none().text_color(t.muted).child(this.folded(file) ? "▸" : "▾"))
      .child(div().flex_none().text_color(letter === "A" ? t.ansi2 : letter === "D" ? t.ansi1 : t.blocked).child(letter))
      .child(h_flex().flex_none().when(state === "done", (e) => e.opacity(0.6))
        .child(div().flex_none().text_color(t.muted).child((file.previousPath ? `${file.previousPath} → ` : "") + (parts.length ? parts.join("/") + "/" : "")))
        .child(div().flex_none().font_medium().child(name)))
      .when(file.additions > 0, (e) => e.child(div().flex_none().text_color(t.ansi2).child(`+${file.additions}`)))
      .when(file.deletions > 0, (e) => e.child(div().flex_none().text_color(t.ansi1).child(`−${file.deletions}`)))
      .child(div().flex_none().text_color(state === "done" ? t.ansi2 : state === "changed" ? t.blocked : t.dim).child(state === "done" ? "✓ reviewed" : state === "changed" ? "↻ changed since review" : ""));
  }

  note(file, selected, t, size) {
    return h_flex().w_full().h(rowHeight(size)).flex_none().when(selected, (e) => e.bg(t.selected))
      .child(div().w(3).h_full().flex_none().when(selected, (e) => e.bg(t.accent)))
      .child(div().px(9).text_color(t.dim).child(file.status === "renamed" && !file.additions && !file.deletions ? "Renamed without changes" : "No text diff: a binary file, or too large to show here"));
  }

  diffRow(file, doc, i, selected, t, size) {
    const row = doc.rows[i], height = rowHeight(size), gutter = Math.ceil(this.digits * charWidth(size)) + 4;
    const bar = () => div().w(3).h_full().flex_none().when(selected, (e) => e.bg(t.accent));
    if (row.kind === "@") return h_flex().w_full().h(height).flex_none().bg(selected ? t.selected : t.raised).text_color(t.muted).child(bar()).child(div().px(9).truncate().child(`${this.hides(file, row.hunk) ? "▸" : "▾"} ${row.text}`));
    const tint = row.kind === "+" ? t.ansi2 : row.kind === "-" ? t.ansi1 : null;
    const { indent, parts } = this.cut(row, 0), marks = this.marks(doc, i);
    // Numbers and sign on a line's first visual row only.
    const line = (part, k) => h_flex().w_full().h(height).flex_none()
      .child(bar())
      .child(div().w(gutter).ml(6).flex_none().text_right().text_color(t.dim).child(k || row.old === undefined ? "" : String(row.old)))
      .child(div().w(gutter).ml(8).flex_none().text_right().text_color(t.dim).child(k || row.new === undefined ? "" : String(row.new)))
      .child(div().w(charWidth(size) * 2).ml(8).flex_none().text_color(tint ?? t.dim).child(k || row.kind === "\\" ? "" : row.kind))
      .child(this.piece(part.text, indent, k === 0, t, marks, part.at, tint).when(row.kind === "\\", (e) => e.text_color(t.dim)));
    return (parts.length === 1 ? line(parts[0], 0) : v_flex().w_full().h(height * parts.length).flex_none().children(parts.map(line)))
      .when(Boolean(tint), (e) => e.bg(tint + (selected ? "38" : "18"))).when(!tint && selected, (e) => e.bg(t.selected));
  }

  // One split row: old on the left, new on the right; a column without a partner line stays empty.
  splitRow(file, doc, pair, selected, t, size, tall) {
    if (pair.full !== undefined) return this.diffRow(file, doc, pair.full, selected, t, size);
    const height = rowHeight(size), gutter = Math.ceil(this.digits * charWidth(size)) + 4;
    const half = (i, right) => {
      const row = i === null ? null : doc.rows[i];
      const tint = !row ? null : row.kind === "+" ? t.ansi2 : row.kind === "-" ? t.ansi1 : null;
      const number = !row ? undefined : right ? row.new : row.old;
      const { indent, parts } = row ? this.cut(row, this.side) : { indent: 0, parts: [{ text: "", at: 0 }] }, marks = row ? this.marks(doc, i) : null;
      return v_flex().flex_1().min_w(0).h_full().overflow_hidden()
        .when(right, (e) => e.border_l(1).border_color(t.border))
        .when(Boolean(tint), (e) => e.bg(tint + (selected ? "38" : "18"))).when(Boolean(row) && !tint && selected, (e) => e.bg(t.selected)).when(!row, (e) => e.bg(t.raised + "80"))
        .children(parts.map((part, k) => h_flex().w_full().h(height).flex_none()
          .child(div().w(gutter).ml(6).flex_none().text_right().text_color(t.dim).child(k || number === undefined ? "" : String(number)))
          .child(div().w(charWidth(size) * 2).ml(8).flex_none().text_color(tint ?? t.dim).child(!k && tint ? row.kind : ""))
          .child(this.piece(part.text, indent, k === 0, t, marks, part.at, tint).ml(8))));
    };
    return h_flex().w_full().h(tall ?? height).flex_none()
      .child(div().w(3).h_full().flex_none().when(selected, (e) => e.bg(t.accent)))
      .child(half(pair.left, false)).child(half(pair.right, true));
  }

  item(k, selected, t, size) {
    const file = this.itemFile[k], at = this.itemAt[k];
    if (at === -1) return this.fileHead(file, selected, t, size);
    if (at === -2) return this.note(file, selected, t, size);
    const doc = this.doc(file);
    return this.drawn.split ? this.splitRow(file, doc, doc.pairs[at], selected, t, size, this.sizes?.[k]) : this.diffRow(file, doc, at, selected, t, size);
  }

  // The `?` list: every key, by what it is for, with the options' current values.
  keys(t, width) {
    const on = (value) => (value ? "on" : "off");
    const groups = [
      ["Move", [
        ["j k  ↓ ↑", "Line down, up"], ["n  p", "Next, previous hunk (and file header in the all-files view); goes on into the next file"],
        ["]  [  → ←", "Next, previous file"], ["Space", "Page down", "page-down"], ["Shift+Space", "Page up", "page-up"],
        ["g  G", "Top, bottom"], ["h  l", "Split view: scroll sideways"], ["/", "Filter the file list", "filter"], ["#", "Pull request number", "number"]]],
      ["Select and ask", [
        ["Shift+move", "Extend the selection (also shift-click, drag)"], ["Click @@", "Select the whole hunk"],
        ["a", "Ask: put a reference in the agent's prompt", "ask"], ["A", "Ask, with the diff lines", "ask-with-diff"],
        ["y", "Copy the reference", "copy"], ["Y", "Copy the reference with the diff lines", "copy-with-diff"],
        ["Enter", `Open these lines on ${this.pr?.source ?? "the forge"} in the browser`, "browse"], ["Esc", "Clear the selection", "clear"]]],
      ["Review", [
        ["v", "Mark the file reviewed (or not) and go to the next unread", "reviewed"],
        ["u", "Only files still to do", "unreviewed-only", on(this.todoOnly)], ["r", "Reload the pull request", "reload"]]],
      ["View", [
        ["c", "All files in one list", "continuous", on(this.continuous)], ["s", "Split view", "split", this.split && this.mode !== "split" ? "on (too narrow)" : on(this.split)],
        ["w", "Wrap long lines", "wrap", on(this.wrap)], ["d", "Word differences", "words", on(this.words)], ["e", "Whitespace errors in added lines", "whitespace", on(this.blanks)],
        ["z  Tab", "Fold the file or hunk under the cursor", "fold"], ["Z  Shift+Tab", this.continuous ? "Fold or open all files" : "Fold or open all hunks", "fold-all"],
        ["1", this.continuous ? "Show file headers only" : "Fold all hunks", "level-1"], ["2", this.continuous ? "Show file and hunk headers" : "Fold all hunks", "level-2"], ["3", "Show everything", "level-3"],
        ["?", "This list", "help"]]],
    ];
    const entry = ([key, text, command, value], id) => h_flex().id(id).min_h(22).flex_none().px(6).py(2).gap(8).items_start().rounded(6)
      .when(Boolean(command), (e) => e.cursor_pointer().hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { this.command(command, cx); this.handle.focus(); cx.notify(); }))
      .child(div().w(92).flex_none().font_family(settings().font_family ?? "monospace").text_color(t.accent).child(key))
      .child(div().flex_1().min_w(0).child(text))
      .when(value !== undefined, (e) => e.child(div().flex_none().text_color(value.startsWith("on") ? t.ansi2 : t.dim).child(value)));
    const group = ([title, entries], g) => v_flex().flex_none().child(div().px(6).pb(2).text_size(11).text_color(t.muted).child(title.toUpperCase()))
      .children(entries.map((e, i) => entry(e, `pr-key-${g}-${i}`)));
    const columns = width >= 760 ? [[0, 1], [2, 3]] : [[0, 1, 2, 3]];
    return div().id("pr-keys").flex_1().min_h(0).w_full().overflow_y_scrollbar().child(
      h_flex().w_full().p(12).gap(24).items_start().text_size(12)
        .children(columns.map((list) => v_flex().flex_1().min_w(0).gap(14).children(list.map((g) => group(groups[g], g))))));
  }

  render(cx) {
    if (!this.started) this.start(cx);
    const t = theme(), size = settings().font_size, w = this.where(), pr = this.pr, file = this.file();
    const target = this.target(w), targetPane = w.candidates.find((p) => p.terminal === target);
    const done = this.files.filter((f) => this.state(f) === "done").length;
    // on_size_change reports window px; widths here are the px we write.
    const width = (this.size?.width ?? 900) / (settings().zoom || 1), bare = props()?.bare === true;
    // Split view wants the room: when it only fits with the file list on top, the list goes there.
    const beside = this.split && this.splitFits(width - FILE_LIST, size), stacked = this.split && this.splitFits(width, size);
    const wide = width >= 700 && (!this.split || beside || !stacked);
    const mode = (wide ? beside : stacked) ? "split" : "unified";
    if (mode !== this.mode) { this.build(mode); this.reveal(this.head); }
    const splitting = this.mode === "split";
    this.columns = this.splitChars(wide ? width - FILE_LIST : width, size);
    if (splitting) this.slide(0);
    // Wrapping: how many characters fit in a text column (one short, to be sure).
    const area = wide ? width - FILE_LIST : width, cw = charWidth(size), numbers = Math.ceil(this.digits * cw) + 4;
    const cols = !this.wrap ? 0 : Math.max(8, (splitting ? this.columns : Math.floor((area - 14 - (3 + 6 + numbers + 8 + numbers + 8 + 2 * cw)) / cw)) - 1);
    this.measure(cols, size);
    if (cols) this.side = 0;
    const clipped = splitting && !cols && (this.longestSide ?? 0) > this.columns;
    const sel = this.selection(), height = rowHeight(size), lines = this.selected().length;
    const stale = pr?.checkout && pr.head && pr.checkout !== pr.head;
    const notice = this.message ?? (stale ? { level: "warning", text: pr.worktree ? `The worktree ${pr.worktree} is at ${pr.checkout.slice(0, 7)}, not the pull request's head ${pr.short}: the agent may read other code than you see here.` : pr.found ? `This checkout is at ${pr.checkout.slice(0, 7)}, not the pull request's head ${pr.short}: the agent may read other code than you see here.` : `No worktree has this pull request's branch, and this checkout is at ${pr.checkout.slice(0, 7)}, not its head ${pr.short}: the agent may read other code than you see here.` } : null)
      ?? (this.incomplete ? { level: "warning", text: `Showing ${this.files.length} of ${pr?.changedFiles ?? "?"} changed files.` } : null);
    const diffWidth = Math.max(300, this.longest * charWidth(size) + 2 * (this.digits * charWidth(size) + 12) + 60);

    const fileList = div().relative().border_color(t.border)
      .when(wide, (e) => e.w(FILE_LIST).flex_none().h_full().border_r(1))
      .when(!wide, (e) => e.w_full().flex_none().h(Math.max(FILE_ROW + 8, Math.min(this.shown.length * FILE_ROW + 8, 164))).border_b(1))
      .child(div().absolute().inset_0().p(4).child(
        v_virtual_list("pr-files", this.shown.length, FILE_ROW, (i) => this.shown[i]?.path ?? String(i),
          (range) => this.shown.slice(range.start, range.end).map((f) => this.fileRow(f, t)))
          .track_scroll(this.fileScroll).on_item_click((path, cx) => { this.show(path); this.help = false; this.handle.focus(); cx.notify(); }).size_full()))
      .child(Scrollbar.vertical("pr-files").absolute().inset_0())
      .when(!this.shown.length, (e) => e.child(div().absolute().top(10).left(12).text_size(12).text_color(t.dim)
        .child(this.loading ? "Loading…" : !pr ? "No pull request loaded" : this.files.length ? "No files match" : "No changed files")));

    const picked = (k) => Boolean(sel) && k >= sel[0] && k <= sel[1];
    const list = v_virtual_list("pr-diff", this.count(), this.sizes ?? height, (i) => String(i),
      (range) => Array.from({ length: Math.min(range.end, this.count()) - range.start }, (_x, k) => this.item(range.start + k, picked(range.start + k), t, size)))
      .track_scroll(this.scroll)
      // Where a press on the area did not arrive, a plain click still selects.
      .on_item_click((key, cx) => { if (Date.now() - (this.pressedAt ?? 0) > 600) { this.point(Number(key), false); this.handle.focus(); cx.notify(); } })
      .size_full();

    const diff = v_flex().flex_1().min_w(0).min_h(0).when(wide, (e) => e.h_full())
      .child(h_flex().h(30).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(div().flex_1().min_w(0).truncate().child(file ? (file.previousPath ? `${file.previousPath} → ${file.path}` : file.path) : ""))
        .when(Boolean(file), (e) => e
          .child(div().flex_none().text_color(t.dim).child(lines ? `${lines} selected` : ""))
          .when(clipped, (e) => e
            .child(this.button("pr-left", "‹", t, { on: () => this.slide(-SIDE_STEP) }))
            .child(this.button("pr-right", "›", t, { on: () => this.slide(SIDE_STEP) })))
          .child(this.button("pr-all", "All files", t, { active: this.continuous, on: (cx) => this.command("continuous", cx) }))
          .child(this.button("pr-wrap", "Wrap", t, { active: this.wrap, on: () => { this.wrap = !this.wrap; save("wrap", this.wrap); } }))
          .child(h_flex().flex_none()
            .child(this.button("pr-unified", "Unified", t, { active: !this.split, on: () => { this.split = false; save("split", false); } }))
            .child(this.button("pr-split", "", t, { title: this.split && !splitting ? "Split (too narrow)" : "Split", active: this.split, on: () => { this.split = true; save("split", true); } })))
          .child(this.button("pr-reviewed", "", t, { title: this.state(file) === "done" ? "✓ Reviewed" : "Mark reviewed", active: this.state(file) === "done", on: () => this.toggleReviewed() }))))
      .child(div().id("pr-diff-area").flex_1().min_h(0).relative().font_family(settings().font_family ?? "monospace").text_size(size)
        .on_mouse_down("left", (e, cx) => {
          const i = this.rowAt(e, size);
          this.handle.focus();
          if (i < 0 || i >= this.count()) return;
          this.pressedAt = Date.now(); this.dragging = true;
          this.point(i, e.modifiers.shift);
          cx.notify();
        })
        .on_mouse_move((e, cx) => {
          if (!this.dragging) return;
          if (e.pressed_button !== "left") { this.dragging = false; return; }
          const i = Math.max(0, Math.min(this.count() - 1, this.rowAt(e, size)));
          if (this.rowAt(e, size) >= 0 && this.within(i) !== this.head) { this.head = this.within(i); cx.notify(); }
        })
        .on_mouse_up("left", () => { this.dragging = false; })
        .on_scroll_wheel((e, cx) => {
          // Sideways scrolling in split view: the columns have no scroll area of their own.
          if (!splitting || cols || Math.abs(e.delta.x) <= Math.abs(e.delta.y)) return;
          this.sideways = (this.sideways ?? 0) - e.delta.x / (settings().zoom || 1);
          const chars = Math.trunc(this.sideways / charWidth(size));
          if (chars) { this.sideways -= chars * charWidth(size); this.slide(chars); cx.notify(); }
        })
        .child(splitting || cols ? div().size_full().child(list) : div().id("pr-diff-x").size_full().overflow_x_scrollbar().child(div().w_full().min_w(diffWidth).h_full().child(list)))
        .child(Scrollbar.vertical("pr-diff").viewport_from_layout().absolute().inset_0())
        .when(Boolean(file) && !this.count() && !this.continuous, (e) => e.child(div().absolute().top(10).left(12).text_size(12).text_color(t.dim)
          .child(file.status === "renamed" && !file.additions && !file.deletions ? "Renamed without changes" : "No text diff: a binary file, or too large to show here"))));

    return v_flex().id("pr-root").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, (e) => e.bg(t.background))
      .on_size_change((next, cx) => { this.size = next; cx.notify(); })
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", () => { if (!this.typing) this.handle.focus(); })
      .child(h_flex().h(38).flex_none().px(10).gap(8).items_center()
        .child(this.field("pr-number", this.number, t, 104))
        .child(this.button("pr-load", this.loading ? "Loading…" : pr ? "Reload" : "Load", t, { on: (cx) => this.fetch(this.number.value() || String(pr?.number ?? ""), cx) }))
        .child(div().flex_1().min_w(0).truncate().font_medium().child(pr ? `#${pr.number} ${pr.title}` : "Pull request"))
        .when(Boolean(pr), (e) => e
          .when(pr.state !== "open" || pr.draft, (e) => e.child(div().flex_none().px(5).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(pr.state !== "open" ? pr.state : "draft")))
          .child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${pr.additions}`))
          .child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${pr.deletions}`))))
      .child(h_flex().h(34).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().text_size(12).text_color(done && done === this.files.length ? t.ansi2 : t.muted).child(`${done}/${this.files.length} reviewed`))
        .child(this.field("pr-filter", this.filter, t))
        .child(this.button("pr-todo", "To do", t, { active: this.todoOnly, on: () => { this.todoOnly = !this.todoOnly; this.refilter(); } }))
        .child(this.button("pr-target", "", t, { title: `→ ${this.label(targetPane, w)}${this.picked ? "" : " (last used)"} ▾`, active: this.picking, shrink: true, on: () => { this.picking = !this.picking; } }))
        .child(this.button("pr-ask", "Ask", t, { primary: true, title: this.asking ? "Asking…" : "Ask", on: (cx, e) => this.ask(cx, Boolean(e.modifiers?.shift)) })))
      .when(Boolean(this.picking), (e) => e.child(v_flex().flex_none().max_h(200).p(4).border_b(1).border_color(t.border).bg(t.raised).text_size(12)
        .children([null, ...w.candidates].map((pane, i) => h_flex().id(`pr-pick-${i}`).h(24).flex_none().px(8).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { this.picked = pane?.terminal ?? null; this.picking = false; this.handle.focus(); cx.notify(); })
          .child(div().w(12).flex_none().text_color(t.accent).child((pane?.terminal ?? null) === (this.picked ?? null) ? "•" : ""))
          .child(div().flex_1().min_w(0).truncate().child(pane ? this.label(pane, w) : "Last used terminal in this tab"))))))
      .when(Boolean(notice), (e) => e.child(h_flex().flex_none().px(10).py(5).gap(8).border_b(1).border_color(t.border).text_size(12)
        .text_color(notice.level === "error" ? t.ansi1 : notice.level === "warning" ? t.blocked : t.muted)
        .child(div().flex_1().min_w(0).child(notice.text))))
      .child(this.help ? this.keys(t, width) : (wide ? h_flex() : v_flex()).flex_1().min_h(0).w_full().child(fileList).child(diff))
      .child(h_flex().h(22).flex_none().px(10).gap(12).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child(div().truncate().child(this.help ? "? or Esc closes this list · a key or a click runs it" : "j/k line · shift extends · n/p hunk · [ ] file · a ask · v reviewed · c all files · z fold · ? all keys")));
  }
}
