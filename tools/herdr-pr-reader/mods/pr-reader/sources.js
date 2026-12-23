// Where pull requests come from. The panel only knows the shape `loadPR` returns, so another
// forge is one more function here and one more branch in `detect`.
//
//   parseRequest(text) → { number, host?, repo? } | null   (what the person typed or pasted)
//   detect(remoteUrl, run) → source | null
//   source = { name, repo, key, owns(request), loadPR(number) }
//   loadPR → { number, title, url, state, draft, head, branch?, base, additions, deletions, changedFiles,
//              files: [{ path, previousPath?, status, additions, deletions, patch | null, version? }] }
//
// `run(command, args)` runs a program in the checkout, on the machine the checkout is on, and
// resolves with its stdout or throws an Error with a one-line message.
// `status` is "added" | "removed" | "modified" | "renamed" | "copied".
// `patch` is unified-diff hunks against the merge base, with or without a file header; null when
// there is no text diff to show. `version` changes when the file's change does (optional).

// "git@host:owner/repo.git", "ssh://git@host[:port]/owner/repo", "https://host/owner/repo(.git)".
export function parseRemote(url) {
  const text = (url ?? "").trim();
  let match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^:/]+)(?::\d+)?\/(.+)$/i.exec(text);
  if (!match) match = /^(?:[^@/:]+@)?([^:/]+):(?!\/)(.+)$/.exec(text);
  if (!match) return null;
  return { host: match[1].toLowerCase(), path: match[2].replace(/\/+$/, "").replace(/\.git$/, "") };
}

// A pull request number ("123", "#123") or a pull request's web address
// ("https://host/owner/repo/pull/123", also with "/files", a query or a "#…" after it).
export function parseRequest(text) {
  const value = (text ?? "").trim();
  const bare = /^#?(\d+)$/.exec(value);
  if (bare) return { number: +bare[1] };
  const link = /^https?:\/\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/pulls?\/(\d+)(?:[/?#].*)?$/i.exec(value);
  if (link) return { number: +link[4], host: link[1].toLowerCase(), repo: `${link[2]}/${link[3]}` };
  return null;
}

export function detect(remoteUrl, run) {
  const remote = parseRemote(remoteUrl);
  if (!remote) return null;
  const parts = remote.path.split("/");
  if ((remote.host === "github.com" || remote.host === "ssh.github.com") && parts.length === 2 && parts.every(Boolean)) return github(parts[0], parts[1], run);
  return null;
}

// GitHub, through the `gh` program: its login is the only credential used.
function github(owner, repo, run) {
  const name = `${owner}/${repo}`;
  return {
    name: "GitHub", repo: name, key: name,
    // Whether a pasted address points into this repository (GitHub names are case-insensitive).
    owns(request) {
      return !request.repo || (request.host === "github.com" && request.repo.toLowerCase() === name.toLowerCase());
    },
    async loadPR(number) {
      const pr = JSON.parse(await run("gh", ["pr", "view", String(number), "--repo", name, "--json", "number,title,url,state,isDraft,headRefOid,headRefName,baseRefName,additions,deletions,changedFiles"]));
      // The files API gives the diff against the merge base, a patch per file, for up to 3,000 files;
      // `gh pr diff` stops at 300.
      const listed = await run("gh", ["api", `repos/${name}/pulls/${pr.number}/files?per_page=100`, "--paginate",
        "--jq", ".[] | {path: .filename, previousPath: .previous_filename, status: .status, additions: .additions, deletions: .deletions, version: .sha, patch: .patch}"]);
      const files = [];
      for (const line of listed.split("\n")) {
        if (!line) continue;
        try {
          const file = JSON.parse(line);
          files.push({ ...file, status: file.status === "changed" ? "modified" : file.status, patch: file.patch ?? null });
        } catch { /* a cut-off line: the count below shows it */ }
      }
      return { number: pr.number, title: pr.title, url: pr.url, state: (pr.state ?? "open").toLowerCase(), draft: Boolean(pr.isDraft), head: pr.headRefOid, branch: pr.headRefName, base: pr.baseRefName,
        additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles, files };
    },
  };
}
