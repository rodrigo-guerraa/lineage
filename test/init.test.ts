import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseManifest } from "../src/manifest.ts";
import { run } from "../src/program.ts";
import { fakeGitHub, testEnvironment, type FakeResponse } from "./fake-github.ts";
import { gitFixture } from "./git-fixture.ts";

// A source with a template and a layout, and a place for new projects and fake GitHub remotes.
const source = gitFixture();
source.git("remote", "add", "origin", "https://github.com/octo-dev/toolkit.git");
source.commit({
  VERSION: "0.3.0\n",
  "lineage.config.json": JSON.stringify({
    lineage: 1,
    template: "template",
    units: "systems/*/*",
    map: [{ from: "server/", to: "src/server/" }],
  }),
  "template/README.md": "A new game\n",
  "template/scripts/check.sh": "#!/bin/sh\necho ok\n",
  "template/lineage.config.json": JSON.stringify({ lineage: 1, release: { watch: [] } }),
  "template/assets/icon.bin": "\u0000ÿ\u0001binary",
  "systems/core/data/server/Data.lua": "data\n",
});
source.git("update-index", "--chmod=+x", "template/scripts/check.sh");
source.git("commit", "--quiet", "-m", "Make the check runnable");

const place = mkdtempSync(join(tmpdir(), "lineage-init-"));
afterAll(() => {
  source.remove();
  rmSync(place, { recursive: true, force: true });
});

/** A bare repository standing in for GitHub's side of a push. */
const remoteFor = (name: string) => {
  const bare = join(place, "remotes", `${name}.git`);
  execFileSync("git", ["init", "--quiet", "--bare", bare]);
  return bare;
};

const github = (routes: Record<string, FakeResponse> = {}) =>
  fakeGitHub({
    "GET /user": { body: { login: "octo-dev" } },
    "POST /user/repos": { status: 201, body: {} },
    "PUT /repos/octo-dev/new-game/branches/main/protection": { body: {} },
    ...routes,
  });

describe("lineage init", () => {
  it("copies the template exactly, records where it came from, and commits", async () => {
    const folder = join(place, "local-game");
    const { environment, err } = testEnvironment({ fetch: fakeGitHub({}).fetch });

    expect(
      await run(["init", folder, "--source", source.folder, "--local", "--yes"], environment),
    ).toBe(0);

    expect(err).toEqual([`Started ${folder} from octo-dev/toolkit's template/ at 0.3.0.`]);
    expect(readFileSync(join(folder, "assets/icon.bin"))).toEqual(
      Buffer.from("\u0000ÿ\u0001binary"),
    );
    const manifest = parseManifest(readFileSync(join(folder, "lineage.json"), "utf8"));
    expect(manifest).toEqual({
      lineage: 1,
      source: "octo-dev/toolkit",
      template: { from: "template/", version: "0.3.0", commit: source.git("rev-parse", "HEAD") },
      units: {},
    });
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" }).trim();
    expect(git("log", "--format=%s")).toBe("Start from octo-dev/toolkit's template/ at 0.3.0");
    expect(git("branch", "--show-current")).toBe("main");
    expect(git("ls-files", "--stage", "scripts/check.sh")).toMatch(/^100755 /);
    expect(git("status", "--porcelain")).toBe("");
    if (process.platform !== "win32") {
      expect(statSync(join(folder, "scripts/check.sh")).mode & 0o111).not.toBe(0);
    }
  });

  it("creates a private repository, pushes and protects main, after asking", async () => {
    const folder = join(place, "new-game");
    const remote = remoteFor("new-game");
    const fake = github();
    const { environment, err, questions } = testEnvironment({
      fetch: fake.fetch,
      env: { GH_TOKEN: "t0ken" },
      answer: true,
    });
    environment.gitUrl = () => remote;

    expect(await run(["init", folder, "--source", source.folder], environment)).toBe(0);

    expect(questions[0]).toContain("create the private GitHub repository octo-dev/new-game");
    expect(questions[0]).toContain("protect main there against force-pushes and deletion");
    const create = fake.requests.find((r) => r.path === "/user/repos");
    expect(create?.body).toEqual({ name: "new-game", private: true, auto_init: false });
    const protection = fake.requests.find((r) => r.path.endsWith("/protection"));
    expect(protection?.body).toMatchObject({ allow_force_pushes: false, allow_deletions: false });
    expect(
      execFileSync("git", ["-C", remote, "log", "--format=%s", "main"], { encoding: "utf8" }),
    ).toContain("Start from octo-dev/toolkit's template/");
    expect(err.at(-1)).toBe("Pushed to https://github.com/octo-dev/new-game.");
    // the token went to git for the push only
    const config = readFileSync(join(folder, ".git", "config"), "utf8");
    expect(config).not.toContain("extraheader");
    expect(
      execFileSync("git", ["-C", folder, "remote", "get-url", "origin"], {
        encoding: "utf8",
      }).trim(),
    ).toBe(remote);
  });

  it("says so when GitHub won't protect a private repository's branch", async () => {
    const folder = join(place, "free-plan");
    const remote = remoteFor("free-plan");
    const fake = github({
      "PUT /repos/octo-dev/free-plan/branches/main/protection": {
        status: 403,
        body: { message: "Upgrade to GitHub Pro" },
      },
    });
    const { environment, err } = testEnvironment({ fetch: fake.fetch, env: { GH_TOKEN: "t0ken" } });
    environment.gitUrl = () => remote;

    expect(
      await run(
        ["init", folder, "--source", source.folder, "--repo", "octo-dev/free-plan", "--yes"],
        environment,
      ),
    ).toBe(0);
    expect(err.at(-1)).toBe(
      "main is not protected: GitHub only protects branches of private repositories on paid plans.",
    );
  });

  it("does nothing without a yes, and refuses a folder that isn't empty", async () => {
    const folder = join(place, "declined");
    const declined = testEnvironment({
      fetch: github().fetch,
      env: { GH_TOKEN: "t" },
      answer: false,
    });
    expect(await run(["init", folder, "--source", source.folder], declined.environment)).toBe(0);
    expect(existsSync(folder)).toBe(false);
    expect(declined.err).toEqual(["Nothing was done."]);

    const again = testEnvironment({ fetch: fakeGitHub({}).fetch });
    expect(
      await run(
        ["init", join(place, "local-game"), "--source", source.folder, "--local"],
        again.environment,
      ),
    ).toBe(1);
    expect(again.err[0]).toMatch(/already exists and isn't empty/);
  });

  it("explains a source without a template", async () => {
    const plain = gitFixture();
    plain.git("remote", "add", "origin", "https://github.com/octo-dev/plain.git");
    plain.commit({ "README.md": "no template\n" });
    const { environment, err } = testEnvironment({ fetch: fakeGitHub({}).fetch });
    expect(
      await run(["init", join(place, "x"), "--source", plain.folder, "--local"], environment),
    ).toBe(1);
    expect(err[0]).toMatch(/has no lineage\.config\.json, so it has no template to start from/);
    plain.remove();
  });
});

describe("lineage adopt --create and --write", () => {
  it("gives an existing clone a repository and the source's project settings", async () => {
    const game = gitFixture(10);
    game.commit({ "src/server/Data.lua": "data\n" });
    const remote = remoteFor("old-game");
    const fake = github({
      "PUT /repos/octo-dev/old-game/branches/main/protection": { body: {} },
    });
    const { environment, err } = testEnvironment({ fetch: fake.fetch, env: { GH_TOKEN: "t0ken" } });
    environment.gitUrl = () => remote;

    expect(
      await run(
        [
          "adopt",
          game.folder,
          "--source",
          source.folder,
          "--write",
          "--create",
          "--repo",
          "octo-dev/old-game",
          "--yes",
        ],
        environment,
      ),
    ).toBe(0);

    expect(err).toContain(`Wrote ${join(game.folder, "lineage.json")}.`);
    expect(readFileSync(join(game.folder, "lineage.config.json"), "utf8")).toContain('"release"');
    expect(err.at(-1)).toBe("Pushed to https://github.com/octo-dev/old-game.");
    expect(
      execFileSync("git", ["-C", remote, "rev-parse", "main"], { encoding: "utf8" }).trim(),
    ).toBe(game.git("rev-parse", "HEAD"));
    game.remove();
  });

  it("won't create a repository for a clone that already has one", async () => {
    const game = gitFixture();
    game.commit({ "src/server/Data.lua": "data\n" });
    game.git("remote", "add", "origin", "https://github.com/octo-dev/elsewhere.git");
    const { environment, err } = testEnvironment({ fetch: github().fetch, env: { GH_TOKEN: "t" } });
    expect(
      await run(
        ["adopt", game.folder, "--source", source.folder, "--create", "--yes"],
        environment,
      ),
    ).toBe(1);
    expect(err[0]).toMatch(/already has a remote named origin/);
    game.remove();
  });
});
