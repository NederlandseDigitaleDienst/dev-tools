// Which worktree of the repository has a pull request checked out: that is where the agent
// reads the code, so the reference names it.

// `git worktree list --porcelain` → [{ path, head, branch }]; the first one is the main checkout.
export function worktrees(text) {
  const list = [];
  for (const block of (text ?? "").replace(/\r\n/g, "\n").split("\n\n")) {
    const entry = {};
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) entry.path = line.slice(9);
      else if (line.startsWith("HEAD ")) entry.head = line.slice(5);
      else if (line.startsWith("branch ")) entry.branch = line.slice(7).replace(/^refs\/heads\//, "");
    }
    if (entry.path) list.push(entry);
  }
  return list;
}

// The worktree that has the pull request checked out: the one at its head commit, or else the one
// on its branch (which may be behind). Head first: a fork's branch is often called "main" too.
// → { found, head, label }: whether one matches, its HEAD, and how to name it in the reference
// (null when it is `here`, the checkout the terminal is in, or when none matches).
export function pickWorktree(trees, pr, here) {
  const tree = trees.find((t) => pr.head && t.head === pr.head) ?? trees.find((t) => pr.branch && t.branch === pr.branch) ?? null;
  if (!tree) return { found: false, head: null, label: null };
  const top = trees[0].path;
  const label = tree.path === here ? null
    : tree.path === top ? "the main checkout"
    : tree.path.startsWith(`${top}/`) ? tree.path.slice(top.length + 1) : tree.path;
  return { found: true, head: tree.head ?? null, label };
}
