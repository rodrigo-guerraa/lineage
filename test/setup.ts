// The commands run git themselves (init's first commit, release's tag), and CI machines have no
// identity of their own: give every git started during the tests one.
process.env.GIT_AUTHOR_NAME ??= "Test";
process.env.GIT_AUTHOR_EMAIL ??= "test@example.com";
process.env.GIT_COMMITTER_NAME ??= "Test";
process.env.GIT_COMMITTER_EMAIL ??= "test@example.com";
