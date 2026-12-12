# lineage

[![CI](https://github.com/rodrigo-guerraa/lineage/actions/workflows/ci.yml/badge.svg)](https://github.com/rodrigo-guerraa/lineage/actions/workflows/ci.yml)

Track code copied from one repository into others, see how far each copy has drifted, and tag releases with notes that say what a rollback needs to know.

Some toolkits are meant to be copied, not installed: you take a folder's files into your project and own them from then on. That keeps projects independent, but nothing records where a copy came from, so later no one can say which copies still have a bug the toolkit fixed, or which copy improved something worth bringing back. lineage records it in a `lineage.json` beside the copy, then reports file by file whether the source moved on, the copy was edited, or both. It reads repositories through the GitHub API or from local clones.

![lineage status reporting, file by file, how a game's copy has moved from its toolkit](docs/status.svg)

I built it for [roblox-hub](https://github.com/rodrigo-guerraa/roblox-hub), my toolkit for Roblox games, whose systems are copied into each game. Everything specific to a toolkit lives in a small `lineage.config.json` ([examples](examples/)), so lineage itself knows nothing about Roblox. The design and its reasoning are in [`docs/design.md`](docs/design.md).

**Status:** every command in the design works: `init`, `adopt`, `status`, `release` and `whoami`.

## Run it

Needs Node 24 or later and git. From a clone of this repository:

```sh
npm ci
node src/cli.ts --help
```

Node runs the TypeScript directly, so there is no build step. Wherever a command takes a repository, give either a local clone (a folder) or a GitHub repository as `owner/name`.

### Start a project: `init`

```console
$ node src/cli.ts init ../my-game --source octo-dev/roblox-hub
This will:
  - write 30 files from octo-dev/roblox-hub's template/ at 0.1.0 into /home/octo/my-game, with a lineage.json recording that
  - make the first commit, on main
  - create the private GitHub repository octo-dev/my-game
  - push main and any tags to it
  - protect main there against force-pushes and deletion
Go ahead? [y/N] y
Started /home/octo/my-game from octo-dev/roblox-hub's template/ at 0.1.0.
Pushed to https://github.com/octo-dev/my-game.
```

The source names its template folder in its `lineage.config.json`. Files are copied byte for byte, executable bits included. `--repo` picks another name or an organization, `--public` makes it public, and `--local` skips GitHub. The token reaches git for that one push only; it is never saved in the clone. GitHub protects branches of private repositories only on paid plans; on a free plan `init` says it skipped that step.

### Record what a game took: `adopt`

For a project that copied from a source before it had a record, `adopt` works out the copy point from the source's history, even for files the project has edited since:

```console
$ node src/cli.ts adopt ../my-game --source octo-dev/roblox-hub
../my-game took 3 units from octo-dev/roblox-hub (as of commit a41c0de):
  core/data     copied at 0.1.0 3c1e9a2  8 files, 2 estimated
  core/format   copied at 0.1.0 3c1e9a2  2 files, all exact
  ui/kit        copied at 0.1.0 3c1e9a2  11 files, 8 estimated
```

"Estimated" files match no commit of the source, because the project edited them. Add `--write` to save the record as `lineage.json` in the project (and the source's project settings, if the project has none), then commit it. A clone that has never been on GitHub can get its private repository the way `init` makes one, with `--create`.

### See what moved: `status`

```console
$ node src/cli.ts status ../my-game
ui/kit  (copied at 0.1.0, 3c1e9a2)  diverged
  diverged    src/client/UIStyle.lua  (both changed it: merge by hand)
  behind      src/shared/UIManager.lua  (the source changed it: copy it again)
  added       src/client/Gamepad.lua  (new in the source since the copy)
  edited      src/client/Effects.lua  (changed in the copy: worth porting back?)
...
3 units: 1 diverged, 1 configured, 1 current
```

`--all` lists unchanged files too, `--json` prints everything for scripts, `--source <folder>` reads the source from a local clone, and `--manifest <file>` reads a record that isn't committed yet.

### Record a publish: `release`

After publishing, tag what was published:

```console
$ node src/cli.ts release octo-dev/my-game
octo-dev/my-game: v2.0.0 at 9b2e4f1 (major: Save version changed; 12 commits since v1.4.0)

### Rolling back

Republishing v1.4.0 does **not** undo this release: Save version changed, and older code can't read what this version writes.

- **Save version**: 1 → 2
- **Roblox ids (passes, products, groups)**: added 1832204417
...
This will create the tag v2.0.0 on 9b2e4f1 in octo-dev/my-game and a draft release with these notes. Go ahead? [y/N]
```

The version is major when a watched value marked major changed, minor when new files appeared, and patch otherwise; `--as 1.5.0` picks it yourself. What is watched comes from the project's `lineage.config.json` ([example](examples/game.lineage.config.json)). `--commit` releases an older commit, and `--dry-run` only shows the plan. For a local clone the result is an annotated tag to push.

### Check the sign-in: `whoami`

```console
$ node src/cli.ts whoami
Signed in to GitHub as octo-dev (Octo Dev)
Token:      GitHub CLI login
Scopes:     repo, workflow
Rate limit: 4990 of 5000 requests left, resets 2027-01-15T08:00:00.000Z
```

### Signing in

lineage looks for a token the same way the GitHub CLI does: `GH_TOKEN`, then `GITHUB_TOKEN`, then the account signed in with `gh auth login`. The token is only sent to GitHub; it is never printed or saved. Set `LINEAGE_DEBUG=1` to see each failed request.

## Develop

```sh
npm run check   # type check, lint, format check and tests, as CI runs them
npm test        # tests only
npm run format  # apply Prettier
npm run demo    # regenerate docs/status.svg, the recording above, from a made-up toolkit and game
```

The tests answer GitHub's API with a small fake (`test/fake-github.ts`) that records every request, and build throwaway git repositories for end-to-end runs (`test/git-fixture.ts`), so they run offline and without a token.

| Path                             | What it holds                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| `src/cli.ts`                     | Entry point                                                                                         |
| `src/program.ts`                 | The commands and their wiring; everything outside the process is passed in, so tests can replace it |
| `src/auth.ts`                    | Finding the token                                                                                   |
| `src/github.ts`                  | The GitHub client: Octokit with retries and rate-limit handling                                     |
| `src/commands/`                  | One file per command                                                                                |
| `src/config.ts`                  | `lineage.config.json`: what a unit is and where its files land in a copy                            |
| `src/manifest.ts`                | `lineage.json`: the record of what a copy took, read and written                                    |
| `src/compare.ts`                 | The three-way comparison and the file states                                                        |
| `src/hash.ts`                    | Git's blob hash                                                                                     |
| `src/repository.ts`              | Reading a repository through the GitHub API or from a local clone                                   |
| `src/adopt.ts`                   | Working out a copy point from the source's history                                                  |
| `src/report.ts`                  | The `status` report                                                                                 |
| `src/release.ts`                 | The next version and the release notes                                                              |
| `src/init.ts`                    | Starting a project from a source's template                                                         |
| `src/publish.ts`                 | Creating a GitHub repository, pushing to it and protecting its branch                               |
| `src/glob.ts`, `src/validate.ts` | Small helpers for globs and hand-written JSON                                                       |
| `examples/`                      | A source's layout and a game's release settings, both checked by the tests                          |
| `docs/design.md`                 | What lineage is for, how it decides, and the build order                                            |

## License

MIT, see [LICENSE](LICENSE).
