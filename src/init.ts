import { existsSync, readdirSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { versionAt } from "./adopt.ts";
import { CONFIG_FILE, parseConfig } from "./config.ts";
import { LineageError } from "./errors.ts";
import { formatManifest, MANIFEST_FILE, type Manifest } from "./manifest.ts";
import { git, type Repository } from "./repository.ts";

export interface InitPlan {
  folder: string;
  source: string;
  template: { from: string; version: string | null; commit: string };
  /** Paths in the new project, relative to its folder. */
  files: string[];
}

/** Works out what `init` will write: the source's template at its newest commit. */
export async function planInit(
  source: Repository,
  sourceName: string,
  folder: string,
): Promise<InitPlan> {
  if (existsSync(folder) && readdirSync(folder).length > 0) {
    throw new LineageError(`${folder} already exists and isn't empty.`);
  }
  const commit = await source.head();
  const text = await source.readText(commit, CONFIG_FILE);
  const from =
    text === null ? undefined : parseConfig(text, `${source.label}: ${CONFIG_FILE}`).template;
  if (from === undefined) {
    throw new LineageError(
      text === null
        ? `${source.label} has no ${CONFIG_FILE}, so it has no template to start from.`
        : `${source.label}'s ${CONFIG_FILE} names no template ("template": "folder/"), so there is nothing to start from.`,
    );
  }
  const files = [...(await source.tree(commit)).keys()]
    .filter((path) => path.startsWith(from))
    .map((path) => path.slice(from.length))
    .sort();
  if (files.length === 0) throw new LineageError(`${source.label} has no files in ${from}.`);
  if (files.includes(MANIFEST_FILE)) {
    throw new LineageError(
      `${source.label}'s ${from} has its own ${MANIFEST_FILE}; lineage writes that.`,
    );
  }
  return {
    folder,
    source: sourceName,
    template: { from, version: await versionAt(source, commit), commit },
    files,
  };
}

/** Writes the template, a lineage.json saying where it came from, and the first commit. */
export async function writeInit(source: Repository, plan: InitPlan): Promise<void> {
  const { commit, from } = plan.template;
  const executables = await source.executables(commit);
  await mkdir(plan.folder, { recursive: true });
  for (const path of plan.files) {
    const bytes = await source.readBytes(commit, from + path);
    if (bytes === null) throw new LineageError(`${from + path} vanished from ${source.label}.`);
    const target = join(plan.folder, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    if (executables.has(from + path)) await chmod(target, 0o755);
  }
  const manifest: Manifest = {
    lineage: 1,
    source: plan.source,
    template: plan.template,
    units: {},
  };
  await writeFile(join(plan.folder, MANIFEST_FILE), formatManifest(manifest), "utf8");

  await git(plan.folder, ["init", "--quiet", "--initial-branch=main"]);
  await git(plan.folder, ["add", "--all"]);
  for (const path of plan.files) {
    if (executables.has(from + path)) {
      await git(plan.folder, ["update-index", "--chmod=+x", "--", path]);
    }
  }
  const at = plan.template.version ?? commit.slice(0, 7);
  await git(plan.folder, [
    "commit",
    "--quiet",
    "--message",
    `Start from ${plan.source}'s ${from} at ${at}`,
  ]);
}
