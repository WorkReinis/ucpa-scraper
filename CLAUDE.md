# CLAUDE.md

## Working agreement: commit, open PRs and merge without asking

The owner has said (2026-12-09) that for this project, committing, pushing
the working branch, opening a pull request and merging it are routine and
need no sign-off. When a change is done and checked (tests, web lint, and
for data or UI changes `export:static` + `verify:static` and a look at the
page), commit it, open the PR and squash-merge it, then report what
shipped. Still stop and ask before anything that touches the `data`
branch or `ucpa.db` by hand (see below), force-pushes, or deleting
branches, workflows or data.

## Critical: never force-publish `ucpa.db` over the `data` branch

`ucpa.db` is gitignored — it is never committed to `main`. The only copy of
record lives on the `data` branch.

**This already went wrong once** (2026-07-22): a local `ucpa.db` that only
had catalogue runs through `2026-07-21` was manually force-pushed to `data`
to ship a flight-pricing fix. That local file was stale — the automated
pipeline had already produced and published three newer scrapes overnight
(through `2026-07-22T08:52 UTC`, 311 products). The manual push silently
clobbered all of that newer data back down to the July 21 state, and the
hosted site regressed until someone noticed the changelog date didn't match.
Root cause: both publish paths used `git switch --orphan` +
`git push --force origin HEAD:data`, unconditionally, every time — a single
snapshot with no history, so there was nothing to `git revert` to and no
fast-forward check to reject the stale push.

**Fixed as of this note** (second attempt; see below): the "Restore scraper
database" step of `.github/workflows/refresh.yml` records the exact
`origin/data` commit it copied `ucpa.db` from (`DATA_BASE_SHA` in
`$GITHUB_ENV`). "Publish rolling data branch" commits the run's database on
top of *that* commit and pushes normally (**no `--force`**). If anything was
pushed to `data` while the job ran, the remote tip is no longer an ancestor
of the publish commit, so the push is rejected as non-fast-forward and the
step fails with a `Data branch not published` error (the job goes red; the
`ucpa-db-<run id>` artifact backup has already run). Checkpoint, backup
and publish key off the "Mark database ready to publish" step (strict scrape, static export/verify, flight coverage and
tests all passed), **not** off the Pages deploy: a failed site build or a
GitHub-side deploy error still publishes a good database, and the job
summary says to run **Deploy GitHub Pages** afterwards. Both workflows name
the Pages artifact `github-pages-<run attempt>`, so re-running a job whose
deploy failed works too (with the default `github-pages` name, a re-run
found the earlier attempt's artifact as well and failed with "Multiple
artifacts named github-pages"). Both also retry the deploy once after 30
seconds: deploy-pages looks its artifact up by listing the run's artifacts,
and that listing can lag a just-finished upload ("Found 0 artifact(s)" in
refresh run 48379075745). The lookup fails before any deployment is
created, so the retry is safe.
`data` carries real commits `git revert` can undo.
`scripts/init-data-branch.ps1` (the one-time bootstrap, and the tool
actually implicated in the incident) refuses outright if `data` already
exists on origin, and its own push is a plain push too, so it cannot
overwrite a `data` branch that appears after that check.

**The first version of this fix did not work** (2026-12-09): the publish
step fetched `origin/data` again at the *end* of the run and committed on
that fresh tip. Since the commit was always built on the current tip, the
push always fast-forwarded, whatever `ucpa.db` held, and any commit pushed
to `data` mid-run had its content silently replaced by the run's copy
(restored before that commit existed). Refresh run 48334486038 restored
`data` at 15:28:21Z; a hand-made commit `1b97549` ("Merge mis-coded product
'grand' into 47216") was pushed at ~15:29Z. Its publish step would have
overwritten that commit; it survived only because the run failed at its
Deploy step first, so publish never ran. **Never "fix" a rejected publish by rebasing onto a freshly
fetched `origin/data`**: `ucpa.db` is a binary blob, so "on top of the new
tip" just means "overwrite the new tip".

**When a publish is rejected**: the newer `data` commit is intact. Either
rerun the workflow (it restores from the new tip and scrapes again), or, if
this run's scrape must be kept, take its database from the `ucpa-db-<run id>`
artifact and reconcile it by hand with whatever the newer commit changed,
following the checks below.

**If you ever do need to publish by hand anyway** (bypassing both of the
above, e.g. directly via `git push`), check whether the remote is already
ahead of the local file first:

```bash
git fetch origin data
git show origin/data:ucpa.db > /path/to/scratch/remote.db
node -e "
const { DatabaseSync } = require('node:sqlite');
const remote = new DatabaseSync('/path/to/scratch/remote.db', { readOnly: true });
const local  = new DatabaseSync('ucpa.db', { readOnly: true });
console.log('remote latest run:', remote.prepare('SELECT id, started_at FROM run ORDER BY id DESC LIMIT 1').get());
console.log('local  latest run:', local.prepare('SELECT id, started_at FROM run ORDER BY id DESC LIMIT 1').get());
"
```

- If `remote`'s latest run is newer than `local`'s: **do not push.** Pull the
  remote db down as the local working copy first (`git show origin/data:ucpa.db
  > ucpa.db`), reapply whatever local-only change was the actual goal (e.g.
  a flight refresh) on top of *that* file, then publish.
- Only push when the local file's latest `run` is the same as or newer than
  the remote's.
- `DatabaseSync(path, { readOnly: true })` (Node's built-in `node:sqlite`) is
  the safe way to inspect either database — it never triggers `src/db.mjs`'s
  `open()`, which runs schema migrations (writes) as a side effect of
  opening.
