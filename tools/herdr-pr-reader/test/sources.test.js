import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRemote, detect, parseRequest } from "../mods/pr-reader/sources.js";

test("parseRemote reads scp-style, ssh and https remotes", () => {
  const want = { host: "github.com", path: "example-org/example-repo" };
  assert.deepEqual(parseRemote("git@github.com:example-org/example-repo.git"), want);
  assert.deepEqual(parseRemote("ssh://git@github.com:22/example-org/example-repo"), want);
  assert.deepEqual(parseRemote("https://GitHub.com/example-org/example-repo.git\n"), want);
  assert.deepEqual(parseRemote("https://token@github.com/example-org/example-repo/"), want);
  assert.equal(parseRemote(""), null);
  assert.equal(parseRemote("/some/local/path"), null);
});

test("parseRequest reads numbers and pull request addresses", () => {
  assert.deepEqual(parseRequest(" 123 "), { number: 123 });
  assert.deepEqual(parseRequest("#45"), { number: 45 });
  const repo = { host: "github.com", repo: "example-org/example-repo" };
  assert.deepEqual(parseRequest("https://github.com/example-org/example-repo/pull/123"), { number: 123, ...repo });
  assert.deepEqual(parseRequest("https://github.com/example-org/example-repo/pull/123/files"), { number: 123, ...repo });
  assert.deepEqual(parseRequest("https://github.com/example-org/example-repo/pull/123#issuecomment-987654"), { number: 123, ...repo });
  assert.deepEqual(parseRequest("https://github.com/example-org/example-repo/pull/123/files?w=1#diff-abc"), { number: 123, ...repo });
  for (const junk of ["", "abc", "12a", "pull 12", "https://github.com/example-org/example-repo/issues/12", "see 12"]) assert.equal(parseRequest(junk), null, junk);
});

test("a source owns only addresses into its own repository", () => {
  const source = detect("git@github.com:example-org/example-repo.git", () => {});
  assert.ok(source.owns(parseRequest("7")));
  assert.ok(source.owns(parseRequest("https://github.com/Example-Org/Example-Repo/pull/7")));
  assert.ok(!source.owns(parseRequest("https://github.com/other-org/example-repo/pull/7")));
  assert.ok(!source.owns(parseRequest("https://codeberg.org/example-org/example-repo/pulls/7")));
});

test("detect accepts only github.com owner/repo remotes and runs nothing", () => {
  const run = () => assert.fail("detect must not run programs");
  assert.equal(detect("git@github.com:example-org/example-repo.git", run).repo, "example-org/example-repo");
  assert.equal(detect("ssh://git@ssh.github.com:443/example-org/example-repo.git", run).name, "GitHub");
  assert.equal(detect("https://codeberg.org/example-org/example-repo", run), null);
  assert.equal(detect("https://github.example.com/example-org/example-repo", run), null);
  assert.equal(detect("https://github.com/example-org", run), null);
  assert.equal(detect("https://github.com/a/b/c", run), null);
});

test("loadPR shapes what gh returns", async () => {
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args].join(" "));
    if (args[0] === "pr") {
      return JSON.stringify({ number: 7, title: "Example", url: "https://github.com/example-org/example-repo/pull/7", state: "OPEN", isDraft: true,
        headRefOid: "abc1234def", headRefName: "feature", baseRefName: "main", additions: 3, deletions: 1, changedFiles: 3 });
    }
    return [
      JSON.stringify({ path: "a.txt", previousPath: "old/a.txt", status: "renamed", additions: 1, deletions: 1, version: "s1", patch: "@@ -1 +1 @@\n-a\n+b" }),
      JSON.stringify({ path: "b.txt", status: "changed", additions: 1, deletions: 0, version: "s3", patch: "@@ -0,0 +1 @@\n+b" }),
      JSON.stringify({ path: "img.png", status: "added", additions: 0, deletions: 0, version: "s2", patch: null }),
      '{"path": "cut-off',
      "",
    ].join("\n");
  };
  const pr = await detect("git@github.com:example-org/example-repo.git", run).loadPR(7);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].startsWith("gh pr view 7 --repo example-org/example-repo --json "));
  assert.ok(calls[1].startsWith("gh api repos/example-org/example-repo/pulls/7/files?per_page=100 --paginate"));
  assert.deepEqual({ ...pr, files: undefined }, { number: 7, title: "Example", url: "https://github.com/example-org/example-repo/pull/7", state: "open", draft: true,
    head: "abc1234def", branch: "feature", base: "main", additions: 3, deletions: 1, changedFiles: 3, files: undefined });
  assert.deepEqual(pr.files.map((f) => [f.path, f.previousPath ?? null, f.status, f.version, f.patch === null]), [
    ["a.txt", "old/a.txt", "renamed", "s1", false], ["b.txt", null, "modified", "s3", false], ["img.png", null, "added", "s2", true]]);
});
