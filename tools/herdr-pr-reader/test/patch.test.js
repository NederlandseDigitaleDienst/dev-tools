import { test } from "node:test";
import assert from "node:assert/strict";
import { patchRows, splitRows, wrapText, wrapCount, refine, fingerprint } from "../mods/pr-reader/patch.js";

const PATCH = [
  "@@ -1,3 +1,4 @@",
  " one",
  "-two",
  "+zwei",
  "+drei",
  " four",
  "@@ -10 +11 @@ fn tail()",
  "-old",
  "\\ No newline at end of file",
  "+new",
  "\\ No newline at end of file",
].join("\n");

test("patchRows numbers both sides per hunk", () => {
  const rows = patchRows(PATCH);
  assert.deepEqual(rows.map((r) => [r.kind, r.old ?? null, r.new ?? null, r.hunk]), [
    ["@", null, null, 0],
    [" ", 1, 1, 0], ["-", 2, null, 0], ["+", null, 2, 0], ["+", null, 3, 0], [" ", 3, 4, 0],
    ["@", null, null, 1],
    ["-", 10, null, 1], ["\\", null, null, 1], ["+", null, 11, 1], ["\\", null, null, 1],
  ]);
});

test("patchRows gives the same rows with a full unified-diff file header", () => {
  const full = ["diff --git a/x b/x", "index 1..2 100644", "--- a/x", "+++ b/x", PATCH].join("\n");
  assert.deepEqual(patchRows(full), patchRows(PATCH));
});

test("patchRows stops at the next file's header after a hunk is complete", () => {
  const two = [PATCH, "diff --git a/y b/y", "--- a/y", "+++ b/y"].join("\n");
  assert.equal(patchRows(two).length, patchRows(PATCH).length);
});

test("patchRows cuts very long lines and keeps whitespace marks inside the cut", () => {
  const [, row] = patchRows(`@@ -0,0 +1 @@\n+${"x".repeat(2100)}   `);
  assert.ok(row.text.startsWith("x".repeat(2000)) && row.text.endsWith("(line truncated)"));
  assert.equal(row.ws, undefined);
  const [, near] = patchRows(`@@ -0,0 +1 @@\n+${"x".repeat(1998)}    `);
  assert.deepEqual(near.ws, [[1998, 2000]]);
});

test("patchRows expands tabs to 4-column stops and handles CRLF and empty input", () => {
  const [, row] = patchRows("@@ -1 +1 @@\r\n \ta\tb\r\n");
  assert.equal(row.text, "    a   b");
  assert.deepEqual(patchRows(null), []);
  assert.deepEqual(patchRows(""), []);
});

test("patchRows marks whitespace errors in added lines only", () => {
  const rows = patchRows("@@ -1,2 +1,3 @@\n-gone  \n+trailing  \n+ \tmixed\n+\t  aligned");
  assert.equal(rows[1].ws, undefined); // removed lines are not checked
  assert.deepEqual(rows[2].ws, [[8, 10]]);
  assert.deepEqual(rows[3].ws, [[0, 4]]);
  assert.equal(rows[4].ws, undefined); // a tab followed by spaces is fine
});

test("splitRows pairs removed and added runs and keeps notes aside", () => {
  const rows = patchRows(PATCH);
  assert.deepEqual(splitRows(rows), [
    { full: 0 },
    { left: 1, right: 1 }, { left: 2, right: 3 }, { left: null, right: 4 }, { left: 5, right: 5 },
    { full: 6 },
    { left: 7, right: 9 }, { full: 8 }, { full: 10 },
  ]);
});

test("wrapText and wrapCount agree and keep every character", () => {
  const line = "    " + "x".repeat(70);
  for (const cols of [8, 13, 20, 40, 80]) {
    const { parts } = wrapText(line, cols);
    assert.equal(parts.length, wrapCount(line, cols), `cols ${cols}`);
    assert.equal(parts.join(""), line);
  }
  assert.deepEqual(wrapText("short", 40), { indent: 0, parts: ["short"] });
  assert.equal(wrapCount("anything", undefined), 1);
});

test("refine points at the changed words", () => {
  assert.deepEqual(refine("let total = a + b;", "let total = a - b;"), { old: [[14, 15]], new: [[14, 15]] });
});

test("refine ignores whitespace-only changes and unrelated lines", () => {
  assert.equal(refine("  call(a, b)", "\tcall(a,  b)"), null);
  assert.equal(refine("alpha beta gamma", "one two three four"), null);
  assert.equal(refine("x".repeat(700), "y".repeat(700)), null);
});

test("fingerprint is stable and differs between patches", () => {
  assert.equal(fingerprint(PATCH), fingerprint(PATCH));
  assert.notEqual(fingerprint(PATCH), fingerprint(PATCH + " "));
  assert.equal(typeof fingerprint(null), "string");
});
