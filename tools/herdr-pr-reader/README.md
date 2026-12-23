# herdr-pr-reader

PR reader: a [Herdr](https://herdr.dev) mod for reading a GitHub pull request yourself, with an agent beside
you to ask. Type a pull request number, walk through the changed files and their diffs, point at a
hunk or a few lines, and press Ask: the panel puts a reference such as

```
PR #123 (head abc1234) src/api/handlers.rs:43-44 (new side): 
```

into the prompt of the agent terminal next to it, without sending it. You type your question after
it and the agent answers in its own terminal, where it can read the surrounding code.

It does not review anything for you and posts nothing to GitHub.

## What it needs

- Herdr, with a space whose folder is a checkout of the repository.
- `git` and [`gh`](https://cli.github.com) on the machine that space runs on, with `gh` logged in
  (`gh auth status`). On a remote or sandboxed space both run there, not on your computer.
- A repository whose `origin` remote is on **github.com**. Only GitHub is supported; for any other
  origin the panel says so and fetches nothing.

## Install

Copy `mods/pr-reader/` from this folder into `~/.config/herdr-app/mods/` (or run `just install`,
which refuses to overwrite a `pr-reader` mod that is there). Herdr loads it at once.

## Use

1. Focus a terminal in the repository (your agent's pane) and open the command palette. Choose
   **PR reader: open beside this pane** (or **open in a new tab**).
2. Type the pull request number or `#123`, or paste the pull request's address (also its
   "Files changed" address), and press Enter. An address of another repository is refused.
3. Read. Click a file, or move with the keys below. Click a line, shift-click or drag for a range,
   or click a hunk header for the whole hunk.
4. Press **Ask** (or `a`). The reference lands in the target terminal's prompt and that terminal
   gets the keyboard. Shift+Ask (or `A`) adds the selected diff lines as a fenced block.
5. Prefer old and new next to each other? Press `s` or click **Split** in the diff header. The
   choice is remembered. When the panel is too narrow for two columns it shows the unified diff
   and the button reads "Split (too narrow)"; when split only fits with the file list on top,
   the list moves there.
6. Long lines? Press `w` or click **Wrap**: lines wrap inside the diff (in split view inside
   each column) and there is no sideways scrolling. A wrapped line still counts as one line:
   its number shows once, continuation rows start with `↪`, and a click on any of its rows
   selects the line. The choice is remembered.
7. Changed lines show what changed inside them: when a removed line was replaced by an added
   one, the words that differ get a stronger tint (`d` switches this off). A line that was only
   re-indented shows no word differences. In added lines, trailing whitespace and a space before
   a tab in the indentation are marked in red (`e` switches this off).
8. Want the whole pull request in one scrolling list? Press `c` or click **All files**. Each file
   gets a header row; `z` (or Tab) folds the file or hunk under the cursor, `Z` (or Shift+Tab)
   folds or opens all files, and `1` / `2` / `3` show file headers only, file and hunk headers, or
   everything. Clicking a file's header folds it too. Reviewed files start folded. What you
   folded is remembered per pull request. Hunks fold in the one-file view as well.
9. `Enter` opens the selected lines on GitHub in your browser; `y` copies the reference without
   pasting it. `?` lists every key, with the current options.
10. Press `v` when you have read a file. Marks are kept on your computer per pull request. A file
   that changed after you marked it shows `↻` and counts as unread again.

The target is the terminal you last used in the same tab; the `→` button lists the other terminals
on that machine. A terminal in another tab works too: Herdr switches to that tab.

| Key | Does |
|---|---|
| `j` / `k`, arrows | next / previous line |
| shift + those | extend the selection |
| `n` / `p` | next / previous hunk (selects it), going on into the next file; in the all-files view also stops at file headers |
| `]` / `[`, right / left | next / previous file |
| `a` | ask about the selection |
| `A` | ask, with the diff excerpt |
| `y` / `Y` | copy the reference (with the diff excerpt) instead of pasting it |
| Enter | open the selected lines on GitHub in the browser (removed lines: the old side) |
| `v` | mark the file reviewed and go to the next unread one |
| `u` | show only files still to read |
| `s` | switch between unified and split diff |
| `w` | wrap long lines, or not |
| `c` | all files in one list, or one file at a time |
| `z`, Tab | fold or open the file or hunk under the cursor |
| `Z`, shift+Tab | fold or open all files (one-file view: all hunks of the file) |
| `1` / `2` / `3` | show file headers only / file and hunk headers / everything |
| `d` | word differences inside changed lines, or not |
| `e` | whitespace errors in added lines, or not |
| `?` | list all keys and options; `?` or Escape closes it |
| `h` / `l` | split view, not wrapping: move both columns left / right when lines are cut off |
| `/` | filter files by path |
| `#` | type another pull request number |
| `g` / `G`, Home / End | top / bottom of the diff |
| space / shift+space, PageDown / PageUp | a screenful down / up: the cursor moves that far and the view follows |
| `r` | reload the pull request |
| Escape | close the key list, clear the selection, leave a field |

Every action is also a command, so you can bind keys in your own `keys.json`, for example
`"alt-a": "pr-reader.ask"`. The commands are `down`, `up`, `extend-down`, `extend-up`, `page-down`,
`page-up`, `top`, `bottom`, `next-hunk`, `prev-hunk`, `next-file`, `prev-file`, `ask`,
`ask-with-diff`, `copy`, `copy-with-diff`, `browse`, `reviewed`, `unreviewed-only`, `split`, `wrap`,
`continuous`, `fold`, `fold-all`, `level-1`, `level-2`, `level-3`, `words`, `whitespace`, `help`,
`scroll-left`, `scroll-right`, `filter`, `number`, `reload` and `clear`.

An agent can open the panel on a pull request for you:

```sh
herdr-app do pane.split --direction right --mod pr-reader --props '{"pr": 123}'
```

## What it does on your machine

- Runs `git rev-parse`, `git remote get-url origin`, `gh pr view` and `gh api` (read-only) in the
  checkout, on the space's machine. It never writes to the repository and never checks anything out.
- Ask uses the clipboard: it copies the reference, focuses the target terminal, pastes, and puts
  your earlier clipboard text back. It pastes only after checking that the target has the keyboard.
  A copied image is not put back.
- Enter hands a `https://github.com/…/pull/N/files#diff-…` address to your computer's browser.
- Reviewed marks, folds, options and the last pull request per checkout are stored by Herdr on
  your computer.

## Limits

- GitHub only. The fetching sits behind a small interface in `mods/pr-reader/sources.js`, so
  another forge can be added there.
- The diff comes from GitHub's files API: at most 3,000 files, and no patch for binary or very
  large files ("No text diff").
- A selection stays within one file, also in the all-files view.
- GitHub does not draw very large diffs until you ask it to, so Enter may land on the file
  rather than on the line there.
- Opening a file in Herdr's Files panel from here is not possible yet: that panel cannot be told
  which file to show.
- The agent reads the code in its checkout. An agent's terminal often stays in the main checkout
  while the agent works in a worktree, so the panel looks for the worktree that has the pull
  request's head commit (or else its branch) checked out and names it in the reference:
  `PR #123 (head abc1234, worktree .worktrees/feature) …`. When that checkout is not at the head
  commit, or no worktree has the branch and the terminal's checkout is elsewhere, the panel warns
  you; the reference always carries the head commit.

## Development

The mod runs inside Herdr; there is nothing to build. `just test` runs the tests of the plain
modules (`patch.js`, `sources.js`, `worktrees.js`) with Node.js 22 and no dependencies, `just build`
checks that every file parses, and `just check` runs Herdr's own check where Herdr is installed.
`main.js` (the view) needs Herdr to run, so changes there are tried in Herdr itself.

[RECIPE.md](RECIPE.md) is the brief another agent can rebuild the mod from, in the form Herdr uses
for shared mods. When you change how the mod looks or behaves, update it with this README.

The panel is drawn with Herdr's own UI kit and theme colours, not in a browser, so the NLDD
design system does not apply to it.

## Licence

EUPL-1.2, like the rest of this repository; see the [root README](../../README.md#licence).
