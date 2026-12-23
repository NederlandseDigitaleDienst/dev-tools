# PR reader

A panel for reading a GitHub pull request yourself, next to an agent terminal. You type a pull
request number, see the changed files and each file's diff with line numbers, select a hunk or
some lines, and press Ask. The panel puts a one-line reference to that place (pull request, head
commit, path, line range) into the prompt of the agent terminal beside it, without submitting it,
so you can type your question after it. You can mark files as reviewed; nothing is posted to GitHub.

## What you see

A pane (or tab) filled with the theme's `background`, 13px text, top to bottom:

1. **Pull request bar**, 38px: a 104px field "PR number", a bordered button (Load, then Reload,
   "Loading…" while fetching), the title as `#123 Title` in medium weight (truncated), a small
   bordered chip when the pull request is a draft or not open, then `+additions` in `ansi2` and
   `−deletions` in `ansi1`, 11px.
2. **Tool bar**, 34px, with a bottom border: `n/m reviewed` in `muted` (`ansi2` when all are
   done), a "Filter files" field that takes the free width, a "To do" toggle (accent border when
   on), the target button `→ zsh · t4 (last used) ▾` (shrinks, at most 260px), and a solid "Ask"
   button (`solid` / `solid_foreground`).
3. **Target list**, only while the target button is open: one 24px row per choice on `raised`,
   first "Last used terminal in this tab", then every terminal pane on the same machine (this
   tab's first; others as `space / tab · program · address`). A dot marks the choice.
4. **Notice row**, only when there is something to say: errors in `ansi1`, warnings in `blocked`.
5. **Files and diff.** At 700px wide or more, side by side: a 300px file list with a right
   border, then the diff. Narrower: the file list on top, at most 164px high, then the diff.
   - File rows are 26px: a mark (`✓` in `ansi2` reviewed, `↻` in `blocked` changed since review,
     `·` otherwise), a status letter (A `ansi2`, D `ansi1`, M/R/C `blocked`), the folder in `dim`
     and the file name; `+n` / `−n` at the right. The open file has `selected` behind it; reviewed
     files are at 55% opacity.
   - The diff has a 30px header (path, or `old → new` for a rename; "n selected"; a
     "Mark reviewed" / "✓ Reviewed" button) and rows in the terminal font at `settings().font_size`,
     each `ceil(size × 1.8)` px high: a 3px bar (accent when selected), the old line number, the
     new line number (both right-aligned, `dim`), the sign, the text. Added rows have `ansi2` at
     alpha `18` behind them, removed rows `ansi1` at `18`; selected rows use alpha `38`, or
     `selected` for context rows. Hunk headers sit on `raised` in `muted`.
   - **Split view** (optional): each row has two equal columns with a 1px border between them,
     old on the left (old number, `-`, text), new on the right (new number, `+`, text). A line
     without a partner leaves the other column empty on `raised` at alpha `80`. Hunk headers and
     "No newline at end of file" notes span both columns. The diff header gains a
     "Unified" / "Split" pair (the chosen one has the accent border; "Split (too narrow)" when
     split is chosen but not shown) and, when lines are cut off, `‹` `›` buttons.
   - **Wrap** (optional, a "Wrap" button in the diff header, accent border when on): a line
     longer than its column continues on further rows of the same height. Numbers and sign show
     on the first row only; each further row starts with the line's own indentation (at most
     half the column) and a `dim` `↪ `. The row's tint and selection bar cover all its rows.
   - **Inside changed lines**: where a removed line is paired with an added one (the split-view
     pairing), the parts that differ sit on the row's own colour at alpha `66`. In added lines,
     whitespace errors sit on `ansi1` at alpha `88`.
   - **All files** (optional, an "All files" button in the diff header): one list with every
     file in the file list's order. Each file starts with a header row of the normal row height
     on `raised` with a top border: `▾` or `▸`, the status letter, the path (folder `muted`, name
     medium), `+n` `−n`, and "✓ reviewed" or "↻ changed since review". A file without a patch has
     one `dim` row "No text diff…". Hunk headers start with `▾` or `▸` in both views.
6. **Key hints**, 22px, 11px `dim`, top border: the main keys and "? all keys".
7. **Key list**, in place of files and diff while open: four groups (Move, Select and ask,
   Review, View) in two columns from 760px wide, one below that; each entry is the keys in the
   accent colour (terminal font, 92px), what they do, and for options "on" (`ansi2`) or "off".

## How it behaves

- On first show it loads the pull request given as `props.pr`, else the one last read in this
  checkout. Enter in the number field (a number, `#123` or a pull request URL, whose owner/repo must be
  the origin's) loads; `r` reloads.
- The panel works on the tab it is in. Its machine is that tab's space's machine; the checkout
  is the folder of the target terminal (else the space's folder), resolved with `git rev-parse
  --show-toplevel`. Everything runs there, also on remote and sandboxed machines.
- **Origin check.** It reads `git remote get-url origin` and accepts only github.com, as
  `git@github.com:o/r.git`, `ssh://git@github.com/o/r` or `https://github.com/o/r(.git)`. Anything
  else shows "Only GitHub repositories are supported (origin: <host>)" and nothing is fetched.
- **Target.** The terminal last focused in the same tab, until the person picks one from the
  list. Agent status plays no part: the panel never reads it, and a target may be a plain shell.
- **Selecting.** Click a row: that line. Shift-click: extend from the anchor. Drag: a range.
  Click a hunk header: the whole hunk. `j`/`k` or arrows move, shift extends, `n`/`p` select the
  next or previous hunk, `g`/`G` top and bottom. Space and PageDown move the cursor down by the
  rows that fit in the view minus one, shift+space and PageUp up; the view follows the cursor.
- **Sections.** `n`/`p` go to the next or previous hunk header and select the hunk. In the
  one-file view they go on into the next or previous file (its first or last hunk). In the
  all-files view file headers are stops too. `]`/`[` go by file in both views; in the all-files
  view `[` from inside a file goes to that file's header first.
- **Word differences** (`d`, `pr-reader.words`, on by default, stored once). Both lines are cut
  into words (`[A-Za-z0-9_]+`) and single punctuation marks; whitespace is no token, so
  re-indenting or re-spacing a line marks nothing. Equal tokens at the start and end are set
  aside, the middle is compared with a longest common subsequence, and neighbouring changed
  tokens become one span. Nothing is marked when a line is over 600 characters, when the middle
  is over 40,000 token pairs (then the whole middle counts as changed), or when the two lines
  share less than a third of their tokens. Worked out per pair when first drawn, kept per file.
- **Whitespace errors** (`e`, `pr-reader.whitespace`, on by default, stored once): in added
  lines, trailing spaces or tabs, and spaces followed by a tab in the indentation (git's default
  `core.whitespace`). Found in the raw line, drawn at the columns after tabs are expanded.
- **All files** (`c`, the button, `pr-reader.continuous`, off by default, stored once). The
  file list filter and "To do" apply. The file under the cursor is the open file: the list
  highlights it, the header buttons and `v` act on it. Clicking a file in the list goes to its
  header. A selection cannot leave its file: extending stops at the file's first and last row.
  On a file header, Ask gives the path alone.
- **Folding.** `z` or Tab folds or opens what the cursor is on: a file header its file, a hunk
  header or any line its hunk (the cursor then sits on the header). A mouse press on a file
  header folds it as well. `Z` or shift+Tab folds all files while any is open, else opens all
  (one-file view: this file's hunks). `1` folds every file, `2` opens every file and folds every
  hunk, `3` opens everything (one-file view: `1` and `2` fold this file's hunks, `3` opens
  them). A reviewed file is folded unless the person opened it; marking or unmarking a file
  drops that choice. Folds are stored per pull request.
- **Enter** opens `<pull request url>/files#diff-<sha256 of the path, hex>` plus `R<line>` or
  `R<a>-R<b>` for new-side lines, `L…` when only removed lines are selected, nothing for a file
  header, with `cx.open_url` (the person's own computer, whatever machine the space is on).
- **Copy** (`y`, `Y` with the diff) writes what Ask would paste to the clipboard and says so.
- **Key list** (`?`). Any key or a click on an entry runs it and closes the list; switching an
  option keeps it open. `?` or Escape closes it.
- **Split view.** `s`, the buttons or `pr-reader.split` switch between unified (the default) and
  split; the choice is stored once, not per pull request. Within a hunk each run of removed
  lines is paired line by line with the run of added lines after it; context lines sit on both
  sides. Split is drawn only when two columns of 36 characters fit (fewer when the file's
  longest line is shorter, never under 20): `2 × (numbers + sign + chars × charWidth) + 17` px.
  If that fits only with the file list on top, the list goes on top; if it does not fit at all,
  the unified diff shows. Selection moves over split rows the same way (keys, click, shift-click,
  drag, hunk header); a selected split row stands for both of its lines. Ask works from the
  patch lines under the selection, so the reference is the same as in unified view. Switching
  keeps the selection on the same lines. Long lines are clipped per column; `h` / `l`, the
  `‹` `›` buttons and sideways scrolling move both columns together, 8 characters a step.
- **Wrap.** `w`, the button or `pr-reader.wrap`; stored once, off by default, works in unified
  and split view (each column wraps at its own width). While on there is no sideways scrolling.
  A wrapped line stays one row for everything else: `j`/`k` step a whole line, a click on any of
  its visual rows selects it, and Ask gives the same reference as without wrapping.
- **Files.** Click a file or use `]`/`[` (or right/left). `/` focuses the filter (substring of
  the path, case ignored), `u` or "To do" hides reviewed files, `#` focuses the number field,
  Escape leaves a field or clears the selection.
- **Ask** (`a`, the button) builds `PR #123 (head abc1234) path:10-24 (new side): `. The
  range is the new-side line numbers of the selected added and context rows; a selection of
  removed rows only gives `(old side)`; no selection gives the path alone. With shift (`A`,
  shift-click) the text is the reference line plus the selected patch lines in a
  ```` ```diff ```` block (the whole file's when nothing is selected), at most 300 lines.
  It then: reads the clipboard, writes the text to it, runs `pane.focus {terminal}`, waits up to
  600 ms until `focused().terminal` is the target, runs `terminal.paste`, waits 400 ms and writes
  the earlier clipboard text back. If the target never gets the focus it pastes nothing and says so.
- **Reviewed** (`v`, the button) stores the file's version and moves to the next unread file
  below; pressing it on a reviewed file unmarks it. A file whose version differs from the stored
  one shows `↻` and counts as unread.
- **Worktree.** After loading, `git worktree list --porcelain` runs in the checkout. The worktree
  whose `HEAD` is the pull request's head commit, or else whose branch is its `headRefName`
  (head first: a fork's branch is often called `main` too), is
  where the agent reads the code. Unless it is the terminal's own checkout, the reference names
  it: `PR #123 (head abc1234, worktree .worktrees/feature) …`, relative to the main checkout (the
  list's first entry), or "the main checkout" itself.
- A notice warns when that worktree (or, when none matches, the terminal's checkout) is not at
  the pull request's head commit, and when fewer files arrived than the pull request has.
- Every action is a mod command (`pr-reader.ask`, `pr-reader.next-file`, …), so keys can be bound.

## Built from

- One mod, `mods/pr-reader/`, no layout. `mod.json`: `"place": "none"`, `"focusable": true`, and
  two palette entries: `pane.split {direction: "right", mod}` and `tab.new {name: "PR", mod}`.
  Optional prop: `pr` (a number to open on); `bare: true` drops the background.
- `main.js`: the view. `sources.js`: where pull requests come from. `patch.js`: patch text to rows.
  `worktrees.js`: which worktree has the pull request checked out.
- **Source interface** (`sources.js`), the only place that knows GitHub:
  `detect(remoteUrl, run) → source | null`; `source.loadPR(n) → { number, title, url, state,
  draft, head, base, additions, deletions, changedFiles, files: [{ path, previousPath?, status,
  additions, deletions, patch | null, version? }] }`. `run(command, args)` runs a program in the
  checkout on its machine and resolves with stdout. The view uses only this shape; the origin
  check lives in `detect`, so another forge is one more function and one more branch there.
- The GitHub source runs `gh pr view <n> --repo owner/repo --json number,title,url,state,isDraft,
  headRefOid,baseRefName,additions,deletions,changedFiles` and `gh api
  repos/owner/repo/pulls/<n>/files?per_page=100 --paginate --jq '.[] | {…}'` (one JSON object per
  line; `version` is the file's blob `sha`). Owner and repo come from the origin URL, never from
  gh's own detection.
- The diff list is one `v_virtual_list` over a flat list of items built by `build()`: per item
  the file and a number (a patch row, or a pair in split view; -1 a file header, -2 the "no text
  diff" note), plus per file the first and last item. One-file view is the same list with one
  file and no header. `build()` runs when the view, the mode, the folds or the shown files
  change, and puts the cursor back on the same patch rows (or the nearest header above them).
  Each file's patch is parsed once, when first shown (`doc(file)`).
- `patch.js`: `refine(old, new)` gives the word differences as character spans; `patchRows` puts
  whitespace errors on added rows as `ws` spans. A piece of text with spans is drawn as a row of
  text elements, the marked ones with a background.
- `crypto`'s `createHash("sha256")` for the browser address. `localStorage` keys: `continuous`,
  `words`, `whitespace`, and `folds:<owner/repo>#<n>` → `{files: {path: bool}, hunks: {path:
  true | [n, …]}}`.
- `patch.js`: `wrapText(text, cols)` cuts a line into pieces by character count and gives the
  indentation to repeat. Wrapped rows are taller items of the same virtual list
  (`v_virtual_list` takes one height per item): heights and their running tops are computed once
  per file, view, width in characters and font size. `localStorage` key `wrap` holds the choice.
- `patch.js`: `splitRows(rows)` builds the split rows as `{ full: i }` or `{ left: i | null,
  right: j | null }`, indexes into the patch rows, which stay the source of truth.
  `localStorage` key `split` holds the choice.
- `patch.js`: `patchRows(patch)` reads only hunks (`@@ -a,b +c,d @@`), counting each hunk's lines,
  so a header-less patch and one cut from a full unified diff give the same rows;
  `fingerprint(text)` stands in when a source gives no `version`.
- `herdr`: `spaces()`, `panes()`, `focused()`, `exec(cmd, args, {cwd, on, timeout})`, `theme()`,
  `settings()`, `props()`, `run("pane.focus")`, `run("terminal.paste")`, `nextCommand()`,
  `checking()`. `cx.read_from_clipboard()` / `cx.write_to_clipboard()`. `localStorage` keys:
  `reviewed:<owner/repo>#<n>` → `{head, files: {path: version}}`, `last` → `{"<machine>|<root>": n}`.
- gpui: two `v_virtual_list`s (files, diff rows) each with a `VirtualListScrollHandle` and a
  `Scrollbar`; `InputState` + `Input` for the two fields; one `focus_handle` on the root.
- Programs: `git` and `gh` on the space's machine. No network access of its own.

## Watch out

- **Only GitHub.** Other forges need a new source; GitHub Enterprise hosts are refused too.
- `gh pr diff` fails above 300 files (HTTP 406); the files API works up to 3,000 and already
  diffs against the merge base. It leaves `patch` out for binary and very large files: show
  "No text diff", don't treat it as an error.
- `hc send` always presses Enter and `hc keys` takes only named keys, so the clipboard paste is
  the way to fill a prompt without submitting. `terminal.paste` goes to whatever terminal has the
  focus: check `focused().terminal` after `pane.focus`, in a later tick, before pasting.
- `pane.focus {terminal}` needs the terminal in a pane (another tab is fine: Herdr switches to
  it). `agents()` misses agents that report no status, as on some remote machines: list `panes()`.
- A multi-line paste shows as a collapsed chip in some agents; that is why the default is one line.
- Rows of a virtual list cannot have handlers. Files use `on_item_click`; the diff uses
  `on_mouse_down`/`on_mouse_move` on the element around the list and computes the row from
  `local_position.y / settings().zoom + scroll.offset().y`. Ignore the rightmost 14px (the
  scrollbar). `on_item_click` is the fallback for a plain click.
- Split view: `anchor` and `head` index *display* rows (patch rows, or pairs). Remap them when
  the drawn mode changes, also when the panel is resized across the threshold, and build the
  reference from the patch rows under the selection, never from display indexes.
- A virtual-list row spans both split columns, so the columns cannot each have a scroll area:
  clip the text and drop the first n characters of every line to scroll both together.
- `on_size_change` sizes are window px: divide by `settings().zoom` before comparing with the
  px you write (the 700px and split thresholds).
- A "\ No newline" note inside a removed/added run must not break the pairing: keep it aside
  and put it after the pairs.
- Wrapping: don't let the text element wrap on its own (the list needs each height up front).
  Cut the text yourself from the column width in characters, `floor(px / charWidth) − 1`, and
  draw each piece as its own fixed-height row inside the item. `charWidth` (0.64 × font size)
  is a little wide for most fonts, so lines wrap a few characters early rather than clip.
  With unequal heights the row under the pointer comes from a search in the running tops, not
  from a division. Pass the per-item array only while wrapping; one number otherwise.
- Check the cursor is a whole number before `scroll_to_item`: `null >= 0` is true.
- Don't call `cx.notify()` in the render that starts the first load: wait a tick first.
- A fold key on Tab may never arrive (the window uses Tab to move focus): keep a letter too.
- The whitespace check on "mixed" indentation must not flag a tab followed by spaces: that is
  how block comments and aligned arguments look in tab-indented code.
- The key list replaces the content instead of floating over it: nothing in a mod can stop a
  click from reaching what lies beneath.
- All files: keep every row the same height (file headers too) so the list takes one number
  unless wrapping; 300 files with 55,000 rows build in about 15 ms.
- `scroll_to_item(i)` already moves only as far as needed; don't compute offsets yourself.
- `.flex_shrink()` needs a number. In the side-by-side layout the diff column needs `h_full()`.
- A copy cannot ask which pane it is. It takes the tab shown when it first renders, and keeps it
  once a pane with this mod exists in that tab. Start loading on first render, not in `init`.
- `exec` returns at most 8 MiB; a 300-file pull request is about 2 MB. Timeout is set to 120 s.
- The mod's folder name is in `main.js` (`MOD`) and `mod.json`; change both when renaming.
- Restoring the clipboard brings back text only.

## Done when

- `herdr-app check mods/pr-reader` passes.
- In a checkout with a github.com origin, opening the panel beside a shell and loading a pull
  request lists its files with counts and shows the first file's diff with both line numbers.
- With an origin on another host, the panel shows "Only GitHub repositories are supported
  (origin: <host>)" and runs no `gh`.
- On a space on another machine, the same works and `gh` runs on that machine.
- Selecting two added lines and pressing `a` leaves `PR #n (head …) path:a-b (new side): ` in the
  shell's prompt, not run, with the shell focused; the clipboard holds what it held before.
- `s` shows old and new side by side when the panel is wide enough; the same selection gives the
  same Ask reference in both views; narrowing the panel falls back to unified.
- `w` wraps a long line onto `↪` rows with its number shown once; `j` then steps over the whole
  line and Ask gives the same reference as before.
- A removed line replaced by a similar added line shows the differing words tinted in both; a
  line that only changed indentation shows none; an added line ending in spaces shows them red.
- `c` shows all files in one list; `z` on a file header folds it; `1`, `2`, `3` change how much
  shows; after a reload the folds are as they were. Shift+`j` at a file's last row stays there.
- Enter opens the pull request's files page at the selected line; `y` puts the reference on the
  clipboard; `?` lists the keys with the options' values.
- `v` ticks a file, the counter goes up, and after a reload with that file changed it shows `↻`.
- A pull request number that does not exist shows gh's message in the notice row.
