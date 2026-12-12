import { LineageError } from "./errors.ts";
import type { GitHub } from "./github.ts";
import { git } from "./repository.ts";

/** Where a new GitHub repository goes, and what it pushes. */
export interface PublishPlan {
  /** `owner/name` on GitHub. */
  fullName: string;
  private: boolean;
  /** The local branch to push; it becomes the repository's default branch. */
  branch: string;
}

export interface PublishResult {
  url: string;
  /** Null when the branch is protected, else why it couldn't be. */
  protectionSkipped: string | null;
}

/** What `publish` will do, as a list for the confirmation. */
export function describePublish(plan: PublishPlan): string[] {
  return [
    `create the ${plan.private ? "private" : "public"} GitHub repository ${plan.fullName}`,
    `push ${plan.branch} and any tags to it`,
    `protect ${plan.branch} there against force-pushes and deletion`,
  ];
}

/** The name a new repository gets when none is given: the folder's, under the signed-in account. */
export async function defaultFullName(github: GitHub, folderName: string): Promise<string> {
  const { data: me } = await github.rest.users.getAuthenticated();
  const name = folderName.replace(/[^A-Za-z0-9._-]+/g, "-");
  return `${me.login}/${name}`;
}

/**
 * Creates a GitHub repository for a local clone, pushes one branch and the tags to it, adds it as
 * `origin`, and protects the branch. The token reaches git through its environment for this push
 * only; it is never written to the clone's config or put on a command line.
 */
export async function publish(
  github: GitHub,
  token: string,
  folder: string,
  plan: PublishPlan,
  gitUrl: (fullName: string) => string = (name) => `https://github.com/${name}.git`,
): Promise<PublishResult> {
  const [owner = "", name = ""] = plan.fullName.split("/");
  const { data: me } = await github.rest.users.getAuthenticated();
  try {
    const request = { name, private: plan.private, auto_init: false };
    if (owner.toLowerCase() === me.login.toLowerCase()) {
      await github.rest.repos.createForAuthenticatedUser(request);
    } else {
      await github.rest.repos.createInOrg({ org: owner, ...request });
    }
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (status === 422) throw new LineageError(`GitHub already has a repository ${plan.fullName}.`);
    if (status === 404 || status === 403) {
      throw new LineageError(`This token can't create repositories in ${owner}.`);
    }
    throw error;
  }

  const url = gitUrl(plan.fullName);
  await git(folder, ["remote", "add", "origin", url]);
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  await git(folder, ["push", "--quiet", "--set-upstream", "origin", plan.branch, "--tags"], {
    env: {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
      GIT_TERMINAL_PROMPT: "0",
    },
  });

  let protectionSkipped: string | null = null;
  try {
    await github.rest.repos.updateBranchProtection({
      owner,
      repo: name,
      branch: plan.branch,
      required_status_checks: null,
      enforce_admins: null,
      required_pull_request_reviews: null,
      restrictions: null,
      allow_force_pushes: false,
      allow_deletions: false,
    });
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (status !== 403 && status !== 404) throw error;
    protectionSkipped = plan.private
      ? "GitHub only protects branches of private repositories on paid plans"
      : "GitHub refused to protect it";
  }
  return { url: `https://github.com/${plan.fullName}`, protectionSkipped };
}
