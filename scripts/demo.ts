/**
 * Renders docs/status.svg, the README's recording: a made-up toolkit and a game copied from it,
 * both moved on since, and `lineage status` run on the game. Run with `npm run demo`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run } from "../src/program.ts";

const place = mkdtempSync(join(tmpdir(), "lineage-demo-"));
let day = 0;

function repository(name: string) {
  const folder = join(place, name);
  mkdirSync(folder);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", folder, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Demo",
        GIT_AUTHOR_EMAIL: "demo@example.com",
        GIT_COMMITTER_NAME: "Demo",
        GIT_COMMITTER_EMAIL: "demo@example.com",
        GIT_AUTHOR_DATE: `2026-01-${String(++day).padStart(2, "0")}T12:00:00Z`,
        GIT_COMMITTER_DATE: `2026-01-${String(day).padStart(2, "0")}T12:00:00Z`,
      },
    }).trim();
  git("init", "--quiet", "--initial-branch=main");
  git("config", "core.autocrlf", "false");
  const commit = (files: Record<string, string>) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), content);
    }
    git("add", "--all");
    git("commit", "--quiet", "-m", "change");
  };
  return { folder, git, commit };
}

const toolkit = repository("toolkit");
toolkit.git("remote", "add", "origin", "https://github.com/octo-dev/toolkit.git");
toolkit.commit({
  VERSION: "0.1.0\n",
  "lineage.config.json": JSON.stringify({
    lineage: 1,
    units: "systems/*/*",
    map: [
      { from: "server/", to: "src/server/" },
      { from: "client/", to: "src/client/" },
      { from: "shared/", to: "src/shared/" },
    ],
    configured: ["shared/*Config.lua"],
  }),
  "systems/core/data/server/DataService.lua": "-- saves v1\n",
  "systems/core/data/shared/DataConfig.lua": "-- settings\n",
  "systems/core/data/shared/DataMigrations.lua": "-- migrations v1\n",
  "systems/ui/kit/client/UIStyle.lua": "-- style v1\n",
  "systems/ui/kit/client/Effects.lua": "-- effects\n",
  "systems/ui/kit/shared/UIManager.lua": "-- manager v1\n",
  "systems/core/format/shared/Format.lua": "-- format\n",
});

const game = repository("my-game");
game.commit({
  "src/server/DataService.lua": "-- saves v1\n",
  "src/shared/DataConfig.lua": "-- settings\n",
  "src/shared/DataMigrations.lua": "-- migrations v1\n",
  "src/client/UIStyle.lua": "-- style v1\n",
  "src/client/Effects.lua": "-- effects\n",
  "src/shared/UIManager.lua": "-- manager v1\n",
  "src/shared/Format.lua": "-- format\n",
});
const record = join(place, "lineage.json");
const quiet = { out: () => undefined, err: () => undefined };
const environment = {
  env: {},
  readGhToken: () => Promise.reject(new Error("not needed")),
  confirm: () => Promise.resolve(null),
  ...quiet,
};
await run(["adopt", game.folder, "--source", toolkit.folder, "--out", record], environment);

// both sides move on
game.commit({
  "src/shared/DataConfig.lua": "-- this game's settings\n",
  "src/client/UIStyle.lua": "-- the game's own colours\n",
  "src/client/Effects.lua": "-- effects, faster\n",
});
toolkit.commit({
  VERSION: "0.3.0\n",
  "systems/core/data/shared/DataMigrations.lua": "-- migrations v2\n",
  "systems/ui/kit/client/UIStyle.lua": "-- style v2\n",
  "systems/ui/kit/shared/UIManager.lua": "-- manager v2\n",
  "systems/ui/kit/client/Gamepad.lua": "-- gamepad\n",
});

const lines: string[] = [];
await run(["status", game.folder, "--source", toolkit.folder, "--manifest", record], {
  ...environment,
  out: (text) => lines.push(...text.split("\n")),
});
rmSync(place, { recursive: true, force: true });

// commits are made fresh each run: show them as the record's versions, with fixed short hashes
const output = lines.map((line) => line.replace(/\b[0-9a-f]{7}\b/g, "3c1e9a2"));
const shown = ["$ lineage status ../my-game", ...output];

const COLOURS: Record<string, string> = {
  diverged: "#ff7b72",
  behind: "#e3b341",
  added: "#79c0ff",
  retired: "#d2a8ff",
  edited: "#d2a8ff",
  removed: "#8b949e",
  configured: "#7ee787",
  current: "#7ee787",
};
const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One line of text, with the state word and the prompt coloured. */
function render(line: string): string {
  if (line.startsWith("$ ")) {
    return `<tspan fill="#7ee787">$</tspan> ${escape(line.slice(2))}`;
  }
  const match =
    /^(\s*)(diverged|behind|added|retired|edited|removed|configured|current)(\s.*)?$/.exec(line);
  if (match) {
    return `${escape(match[1] ?? "")}<tspan fill="${COLOURS[match[2] ?? ""] ?? "#c9d1d9"}">${match[2] ?? ""}</tspan><tspan fill="#8b949e">${escape(match[3] ?? "")}</tspan>`;
  }
  const unit = /^(\S+)(\s+\(.*\)\s+)(\w+)$/.exec(line);
  if (unit) {
    return `<tspan font-weight="bold">${escape(unit[1] ?? "")}</tspan><tspan fill="#8b949e">${escape(unit[2] ?? "")}</tspan><tspan fill="${COLOURS[unit[3] ?? ""] ?? "#c9d1d9"}" font-weight="bold">${unit[3] ?? ""}</tspan>`;
  }
  return escape(line);
}

const LINE = 20;
const CHAR = 8.4;
const width = Math.ceil(Math.max(...shown.map((l) => l.length)) * CHAR) + 48;
const height = shown.length * LINE + 64;
// the command types out, then the report appears a line at a time, holds, and the loop restarts
const typing = 1.2;
const step = 0.12;
const total = typing + 0.5 + output.length * step + 4;
const at = (seconds: number) => ((seconds / total) * 100).toFixed(2);

const text = shown
  .map((line, i) => {
    const appear = i === 0 ? 0.2 : typing + 0.5 + i * step;
    return `<text y="${String(48 + i * LINE)}" class="l" style="animation-name:a${String(i)}">${render(line)}</text>
<style>@keyframes a${String(i)}{0%,${at(appear)}%{opacity:0}${at(appear + 0.01)}%,97%{opacity:1}100%{opacity:0}}</style>`;
  })
  .join("\n");

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}" role="img" aria-label="lineage status reporting, file by file, how a game's copy has moved from its toolkit">
<title>lineage status</title>
<style>
.l{font:14px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;fill:#c9d1d9;white-space:pre;opacity:0;animation-duration:${total.toFixed(2)}s;animation-iteration-count:infinite;animation-timing-function:step-end}
@media (prefers-reduced-motion:reduce){.l{animation:none;opacity:1}}
</style>
<rect width="100%" height="100%" rx="8" fill="#0d1117"/>
<circle cx="18" cy="16" r="5" fill="#ff5f56"/><circle cx="34" cy="16" r="5" fill="#ffbd2e"/><circle cx="50" cy="16" r="5" fill="#27c93f"/>
<g transform="translate(20,0)">
${text}
</g>
</svg>
`;
// the README and the website show the same recording
writeFileSync(new URL("../docs/status.svg", import.meta.url), svg);
writeFileSync(new URL("../site/status.svg", import.meta.url), svg);
process.stdout.write(`${shown.join("\n")}\n\nWrote docs/status.svg and site/status.svg.\n`);
