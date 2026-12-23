import { test } from "node:test";
import assert from "node:assert/strict";
import { worktrees, pickWorktree } from "../mods/pr-reader/worktrees.js";

const LISTED = [
  "worktree /work/repo", "HEAD 1111111111", "branch refs/heads/main", "",
  "worktree /work/repo/.worktrees/feature", "HEAD 2222222222", "branch refs/heads/feature", "",
  "worktree /elsewhere/detached", "HEAD 3333333333", "detached", "",
].join("\n");

test("worktrees reads git's porcelain list", () => {
  assert.deepEqual(worktrees(LISTED), [
    { path: "/work/repo", head: "1111111111", branch: "main" },
    { path: "/work/repo/.worktrees/feature", head: "2222222222", branch: "feature" },
    { path: "/elsewhere/detached", head: "3333333333" },
  ]);
  assert.deepEqual(worktrees(""), []);
});

test("pickWorktree prefers the pull request's head commit, then its branch", () => {
  const trees = worktrees(LISTED);
  // A fork's pull request on a branch called "main", checked out detached elsewhere at its head.
  assert.deepEqual(pickWorktree(trees, { branch: "main", head: "3333333333" }, "/work/repo"),
    { found: true, head: "3333333333", label: "/elsewhere/detached" });
  // No worktree at the head: the one on the branch, behind.
  assert.deepEqual(pickWorktree(trees, { branch: "feature", head: "9999999999" }, "/work/repo"),
    { found: true, head: "2222222222", label: ".worktrees/feature" });
  assert.deepEqual(pickWorktree(trees, { branch: "gone", head: "3333333333" }, "/work/repo"),
    { found: true, head: "3333333333", label: "/elsewhere/detached" });
  assert.deepEqual(pickWorktree(trees, { branch: "main", head: "1111111111" }, "/work/repo/.worktrees/feature"),
    { found: true, head: "1111111111", label: "the main checkout" });
});

test("pickWorktree names no worktree for the checkout the terminal is in, or when none matches", () => {
  const trees = worktrees(LISTED);
  assert.deepEqual(pickWorktree(trees, { branch: "feature" }, "/work/repo/.worktrees/feature"), { found: true, head: "2222222222", label: null });
  assert.deepEqual(pickWorktree(trees, { branch: "other", head: "0" }, "/work/repo"), { found: false, head: null, label: null });
  assert.deepEqual(pickWorktree([], { branch: "feature" }, "/work/repo"), { found: false, head: null, label: null });
});
