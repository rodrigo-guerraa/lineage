import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { Command, CommanderError } from "commander";
import { readGhToken, resolveToken, type ReadGhToken } from "./auth.ts";
import { adoptCopy, formatAdoption } from "./commands/adopt.ts";
import { loadManifest, status } from "./commands/status.ts";
import { formatWhoAmI, whoami } from "./commands/whoami.ts";
import { LineageError } from "./errors.ts";
import { createGitHub, type GitHub } from "./github.ts";
import { formatManifest, MANIFEST_FILE } from "./manifest.ts";
import { planRelease, type ReleasePlan } from "./release.ts";
import { formatStatus } from "./report.ts";
import { CONFIG_FILE, parseConfig } from "./config.ts";
import { planInit, writeInit } from "./init.ts";
import { defaultFullName, describePublish, publish, type PublishPlan } from "./publish.ts";
import { LocalRepository, openRepository, type Repository } from "./repository.ts";
import pkg from "../package.json" with { type: "json" };

/** Everything the commands touch outside themselves, so tests can supply their own. */
export interface Environment {
  env: NodeJS.ProcessEnv;
  readGhToken: ReadGhToken;
  fetch?: typeof fetch;
  out: (text: string) => void;
  err: (text: string) => void;
  /** Asks a yes-or-no question; null when no one can answer (no terminal). */
  confirm: (question: string) => Promise<boolean | null>;
  /** Where git pushes a GitHub repository; tests point it at a local folder. */
  gitUrl?: (fullName: string) => string;
}

async function confirmInTerminal(question: string): Promise<boolean | null> {
  if (!process.stdin.isTTY) return null;
  const { createInterface } = await import("node:readline/promises");
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await terminal.question(`${question} [y/N] `)).trim());
  } finally {
    terminal.close();
  }
}

export const defaultEnvironment: Environment = {
  env: process.env,
  readGhToken,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  confirm: confirmInTerminal,
};

function formatPlan(plan: ReleasePlan, label: string): string {
  const since = plan.previous
    ? `${String(plan.commits.length)} commit${plan.commits.length === 1 ? "" : "s"} since ${plan.previous.tag}`
    : "no earlier release";
  return [
    `${label}: ${plan.tag} at ${plan.commit.slice(0, 7)} (${plan.reason}; ${since})`,
    "",
    plan.notes,
  ].join("\n");
}

function createProgram(environment: Environment): Command {
  const connect = async () => {
    const token = await resolveToken(environment.env, environment.readGhToken);
    const github = createGitHub(token.value, {
      ...(environment.fetch ? { fetch: environment.fetch } : {}),
      warn: environment.err,
      debug: Boolean(environment.env.LINEAGE_DEBUG),
    });
    return { token, github };
  };
  let client: Promise<GitHub> | undefined;
  const github = () => (client ??= connect().then(({ github }) => github));
  const open = (where: string) => openRepository(where, github);

  /** Asks before writing; --yes skips the question, and with no terminal nothing happens. */
  const approve = async (actions: string[], yes: boolean | undefined) => {
    if (yes) return true;
    const answer = await environment.confirm(
      ["This will:", ...actions.map((action) => `  - ${action}`), "Go ahead?"].join("\n"),
    );
    if (answer === null) {
      throw new LineageError(
        "Nothing was done: there is no terminal to ask in. Add --yes to go ahead.",
      );
    }
    if (!answer) environment.err("Nothing was done.");
    return answer;
  };

  const publishPlan = async (
    folder: string,
    branch: string,
    options: { repo?: string; public?: boolean },
  ): Promise<PublishPlan> => {
    const fullName = options.repo ?? (await defaultFullName(await github(), basename(folder)));
    if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(fullName)) {
      throw new LineageError(
        `"${fullName}" is not a GitHub repository name written as owner/name.`,
      );
    }
    return { fullName, private: !options.public, branch };
  };

  const runPublish = async (folder: string, plan: PublishPlan) => {
    const { token, github: client } = await connect();
    const result = await publish(client, token.value, folder, plan, environment.gitUrl);
    environment.err(`Pushed to ${result.url}.`);
    if (result.protectionSkipped !== null) {
      environment.err(`${plan.branch} is not protected: ${result.protectionSkipped}.`);
    }
  };

  /** The source's game settings file, for a copy that has none yet. */
  const templateSettings = async (source: Repository) => {
    const commit = await source.head();
    const text = await source.readText(commit, CONFIG_FILE);
    if (text === null) return null;
    const { template } = parseConfig(text, `${source.label}: ${CONFIG_FILE}`);
    return template === undefined ? null : source.readBytes(commit, template + CONFIG_FILE);
  };

  const program = new Command("lineage")
    .description("Track code copied from one repository into others.")
    .version(pkg.version)
    .exitOverride()
    .configureOutput({
      writeOut: (text) => {
        environment.out(text.trimEnd());
      },
      writeErr: (text) => {
        environment.err(text.trimEnd());
      },
    });

  program
    .command("whoami")
    .description("Show the GitHub account lineage acts as, and where its token came from.")
    .option("--json", "print the result as JSON")
    .action(async (options: { json?: boolean }) => {
      const { token, github } = await connect();
      const me = await whoami(github, token);
      environment.out(options.json ? JSON.stringify(me, null, 2) : formatWhoAmI(me));
    });

  program
    .command("status")
    .description("Report how far each file a copy took has moved from its source.")
    .argument("[copy]", "the copy: a local clone, or a GitHub repository as owner/name", ".")
    .option(
      "--source <where>",
      "read the source from here instead of the GitHub repository the record names",
    )
    .option(
      "--manifest <file>",
      `read the record from this file instead of the copy's committed ${MANIFEST_FILE}`,
    )
    .option("--all", "list files that are current too")
    .option("--json", "print the result as JSON")
    .action(
      async (
        where: string,
        options: { source?: string; manifest?: string; all?: boolean; json?: boolean },
      ) => {
        const copy = await open(where);
        const manifest = await loadManifest(copy, options.manifest);
        const source = await open(options.source ?? manifest.source);
        const units = await status(copy, source, manifest);
        environment.out(
          options.json ? JSON.stringify(units, null, 2) : formatStatus(units, options.all),
        );
      },
    );

  program
    .command("adopt")
    .description("Work out what a copy made before lineage took from its source, and record it.")
    .argument("[copy]", "the copy: a local clone, or a GitHub repository as owner/name", ".")
    .requiredOption(
      "--source <where>",
      "the source: a local clone, or a GitHub repository as owner/name",
    )
    .option(
      "--write",
      `save the record as ${MANIFEST_FILE} in the copy, and the source's ${CONFIG_FILE} for projects if it has none (local clones only)`,
    )
    .option("--out <file>", "save the record to this file")
    .option("--force", `replace an existing ${MANIFEST_FILE}`)
    .option(
      "--create",
      "also create a private GitHub repository for a clone that has none, and push to it",
    )
    .option(
      "--repo <owner/name>",
      "with --create: the repository's name (default: yours, named after the folder)",
    )
    .option("--public", "with --create: make the repository public")
    .option("--yes", "with --create: don't ask first")
    .option("--json", "print the record instead of a summary")
    .action(
      async (
        where: string,
        options: {
          source: string;
          write?: boolean;
          out?: string;
          force?: boolean;
          create?: boolean;
          repo?: string;
          public?: boolean;
          yes?: boolean;
          json?: boolean;
        },
      ) => {
        const copy = await open(where);
        if ((options.write || options.create) && !(copy instanceof LocalRepository)) {
          throw new LineageError(
            `${options.create ? "--create" : "--write"} needs a local clone of the copy${options.create ? "" : "; use --out <file> instead"}.`,
          );
        }
        let publishing: PublishPlan | undefined;
        if (options.create && copy instanceof LocalRepository) {
          if (await copy.hasOrigin()) {
            throw new LineageError(`${copy.label} already has a remote named origin.`);
          }
          const branch = await copy.branch();
          if (branch === null) throw new LineageError(`${copy.label} has no branch checked out.`);
          publishing = await publishPlan(copy.folder, branch, options);
        }
        const target =
          options.write && copy instanceof LocalRepository
            ? join(copy.folder, MANIFEST_FILE)
            : options.out;
        if (target !== undefined && existsSync(target) && !options.force) {
          throw new LineageError(`${target} already exists; add --force to replace it.`);
        }

        const adoption = await adoptCopy(copy, await open(options.source));
        const text = formatManifest(adoption.manifest);
        environment.out(options.json ? text.trimEnd() : formatAdoption(adoption, copy.label));
        if (target !== undefined) {
          await writeFile(target, text, "utf8");
          environment.err(`Wrote ${target}.`);
        }
        if (options.write && copy instanceof LocalRepository) {
          const settingsFile = join(copy.folder, CONFIG_FILE);
          const settings = existsSync(settingsFile)
            ? null
            : await templateSettings(await open(options.source));
          if (settings) {
            await writeFile(settingsFile, settings);
            environment.err(`Wrote ${settingsFile}, the source's settings for projects.`);
          }
        }
        if (publishing && copy instanceof LocalRepository) {
          if (await approve(describePublish(publishing), options.yes)) {
            await runPublish(copy.folder, publishing);
          }
        }
      },
    );

  program
    .command("init")
    .description(
      "Start a project from a source's template, and give it a private GitHub repository.",
    )
    .argument("<folder>", "the new project's folder (new or empty)")
    .requiredOption(
      "--source <where>",
      "the source: a local clone, or a GitHub repository as owner/name",
    )
    .option("--repo <owner/name>", "the repository's name (default: yours, named after the folder)")
    .option("--public", "make the repository public")
    .option("--local", "don't create a GitHub repository")
    .option("--yes", "don't ask first")
    .action(
      async (
        folder: string,
        options: {
          source: string;
          repo?: string;
          public?: boolean;
          local?: boolean;
          yes?: boolean;
        },
      ) => {
        const target = resolve(folder);
        const source = await open(options.source);
        const sourceName = await source.githubName();
        if (sourceName === null) {
          throw new LineageError(
            `${source.label} has no GitHub remote named origin, and ${MANIFEST_FILE} records the source as owner/name.`,
          );
        }
        const plan = await planInit(source, sourceName, target);
        const publishing = options.local ? undefined : await publishPlan(target, "main", options);
        const at = plan.template.version ?? plan.template.commit.slice(0, 7);
        const actions = [
          `write ${String(plan.files.length)} files from ${sourceName}'s ${plan.template.from} at ${at} into ${target}, with a ${MANIFEST_FILE} recording that`,
          "make the first commit, on main",
          ...(publishing ? describePublish(publishing) : []),
        ];
        if (!(await approve(actions, options.yes))) return;

        await writeInit(source, plan);
        environment.err(`Started ${target} from ${sourceName}'s ${plan.template.from} at ${at}.`);
        if (publishing) await runPublish(target, publishing);
      },
    );

  program
    .command("release")
    .description(
      "After a publish, tag the commit with the next version and draft release notes for it.",
    )
    .argument("[repository]", "a local clone, or a GitHub repository as owner/name", ".")
    .option("--commit <sha>", "release this commit of the default branch instead of the newest")
    .option("--as <x.y.z>", "use this version instead of the proposed one")
    .option("--dry-run", "only show the plan and the notes")
    .option("--yes", "don't ask before creating the tag and the draft")
    .option("--json", "print the plan as JSON")
    .action(
      async (
        where: string,
        options: {
          commit?: string;
          as?: string;
          dryRun?: boolean;
          yes?: boolean;
          json?: boolean;
        },
      ) => {
        const repository = await open(where);
        const plan = await planRelease(repository, { commit: options.commit, version: options.as });
        environment.out(
          options.json ? JSON.stringify(plan, null, 2) : formatPlan(plan, repository.label),
        );
        if (options.dryRun) return;

        const record = { tag: plan.tag, commit: plan.commit, title: plan.tag, notes: plan.notes };
        if (!options.yes) {
          const question = `This will ${repository.describeRelease(record)}. Go ahead?`;
          const answer = await environment.confirm(question);
          if (answer === null) {
            throw new LineageError(
              "Nothing was created: there is no terminal to ask in. Add --yes to create it, or --dry-run to only look.",
            );
          }
          if (!answer) {
            environment.err("Nothing was created.");
            return;
          }
        }
        environment.err(await repository.recordRelease(record));
      },
    );

  return program;
}

/** Runs the command line and returns the exit code; errors meant for people are printed, not thrown. */
export async function run(
  args: string[],
  environment: Environment = defaultEnvironment,
): Promise<number> {
  try {
    await createProgram(environment).parseAsync(args, { from: "user" });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    if (error instanceof LineageError) {
      environment.err(`lineage: ${error.message}`);
      return 1;
    }
    throw error;
  }
}
