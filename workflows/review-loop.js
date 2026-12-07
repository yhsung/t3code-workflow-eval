// review-loop.js — general T3 Code workflow (Labs, Nightly track)
//
// One model builds on a branch in its own worktree, two other models review it
// in parallel, and the builder revises in the same thread until every reviewer
// approves or MAX_ROUNDS is reached. Then T3 asks you whether to merge locally.
//
// Generalized from win4r/t3code-workflows-godot: no Godot-specific command is
// baked in. Set TEST_COMMAND (or pass `testCommand` in --input) to whatever your
// project uses; "" means "no tests to run".
//
// Install: copy this file to ~/.t3/workflows/review-loop.js and edit the
//          constants in the "EDIT THESE" block below.
// Start:   t3 workflow start review-loop --input '{"task":"Add a pause menu with Esc"}' --key pause-menu
// Answer:  the merge question shows on the Workflows page or with `t3 workflow questions`.
//
// ---- EDIT THESE ----------------------------------------------------------------
// Absolute path to the project's git repository. It must also be a project
// in T3: add it in the app or with `t3 project add <path>`.
const PROJECT = "/path/to/your/project";
// Local branch work starts from. Approved work is merged into this branch.
const BASE_REF = "main";

// Command the builder must run before saying it's done. "" to skip.
// Examples:
//   "npm test"
//   "cmake --build build && ctest --test-dir build"
//   "go test ./..."
//   "pytest -q"
const TEST_COMMAND = "";

// Provider instance ids: T3's built-in ones are "codex", "claudeAgent" and
// "antigravity" (Antigravity is off by default: enable it in Settings → Providers).
// Model slugs: copy them from the Models section under Settings → Providers.
const BUILDER = { instanceId: "codex", model: "gpt-6-astra" };
const REVIEWERS = [
  { name: "claude", model: { instanceId: "claudeAgent", model: "claude-opus-5-5" } },
  { name: "antigravity", model: { instanceId: "antigravity", model: "antigravity-default" } },
];

const MAX_ROUNDS = 3;
// ---------------------------------------------------------------------------------

const { workflow, agent, ask, stop, title } = T3;

const Build = Schema.Struct({
  branch: Schema.String,
  summary: Schema.String,
  testsPassed: Schema.Boolean,
});

const Review = Schema.Struct({
  approved: Schema.Boolean,
  problems: Schema.Array(Schema.String),
});

export default workflow(
  "review-loop",
  {
    version: 3, // v3: generalized; project / baseRef / testCommand can be overridden per run
    payload: Schema.Struct({
      task: Schema.String,
      project: Schema.optional(Schema.String),
      baseRef: Schema.optional(Schema.String),
      testCommand: Schema.optional(Schema.String),
    }),
  },
  Effect.fn(function* ({ task, project, baseRef, testCommand }) {
    const repo = project ?? PROJECT;
    const base = baseRef ?? BASE_REF;
    const cmd = testCommand ?? TEST_COMMAND;
    const testLine = cmd
      ? `Run \`${cmd}\` and report whether it passed.`
      : "Report testsPassed as true if there are no tests to run.";

    yield* title(`Review loop: ${task.slice(0, 120)}`);

    // 1. Build on a fresh branch in its own worktree.
    const build = yield* agent("build", {
      project: repo,
      model: BUILDER,
      workspace: { type: "worktree", baseRef: base },
      // "auto": the builder runs sandboxed and its approval requests are handled
      // automatically, so an unattended run does not wait on you.
      runtimeMode: "auto",
      timeout: "2 hours",
      brief: [
        task,
        "",
        "Work on a new branch. Commit everything when you are done.",
        testLine,
        "Return the branch name, a two-sentence summary and testsPassed.",
      ].join("\n"),
      returns: Build,
    });

    let latest = build.value;

    for (let round = 1; round <= MAX_ROUNDS; round++) {
      // 2. Every reviewer reads the branch at the same time, changing nothing.
      const reviews = yield* Effect.all(
        REVIEWERS.map((r) =>
          agent(`review-${round}-${r.name}`, {
            project: repo,
            model: r.model,
            interactionMode: "plan",
            timeout: "45 minutes",
            brief: [
              `Review the git branch ${latest.branch} against ${base} for the task below.`,
              `Read it with \`git diff ${base}...${latest.branch}\` and \`git show ${latest.branch}:<path>\`.`,
              "Do not edit, check out or commit anything.",
              "Approve only if it fully does the task, has no bugs you can find and tests pass.",
              `Builder's tests passed: ${latest.testsPassed}.`,
              "",
              `Task: ${task}`,
            ].join("\n"),
            returns: Review,
          }),
        ),
        { concurrency: REVIEWERS.length },
      );

      const problems = reviews.flatMap((rev, i) =>
        rev.value.problems.map((p) => `[${REVIEWERS[i].name}] ${p}`),
      );
      const allApproved = reviews.every((rev) => rev.value.approved) && latest.testsPassed;

      if (allApproved) {
        // 3. Ask before touching the base branch.
        const answer = yield* ask("approve-merge", {
          title: `Approved in round ${round}: merge ${latest.branch} into ${base}?`,
          choices: ["Merge", "Leave on branch"],
          data: { branch: latest.branch, summary: latest.summary },
          timeout: "7 days",
        });
        if (Option.isNone(answer) || answer.value.choice !== "Merge") {
          return { branch: latest.branch, rounds: round, merged: false };
        }
        const merge = yield* agent("merge", {
          project: repo, // the main checkout, not the builder's worktree
          runtimeMode: "auto",
          timeout: "30 minutes",
          brief: [
            `In the git repository at ${repo} (the main checkout), merge branch ${latest.branch} into ${base}.`,
            `1. Run \`git -C "${repo}" status --porcelain --untracked-files=no\`. If it prints anything, the main checkout has uncommitted changes: do NOT merge, stash, reset or commit them; report merged=false and why.`,
            `2. Check \`git -C "${repo}" branch --show-current\` is ${base}. If not, do not switch branches; report merged=false.`,
            `3. Run \`git -C "${repo}" merge --no-ff ${latest.branch}\`. If it conflicts, run \`git -C "${repo}" merge --abort\` and report merged=false with the conflicting files.`,
            "Do not push. Do not touch any other files.",
            "Return merged, the merge commit hash (empty if not merged) and a one-sentence reason.",
          ].join("\n"),
          returns: Schema.Struct({ merged: Schema.Boolean, commit: Schema.String, reason: Schema.String }),
        });
        return { branch: latest.branch, rounds: round, ...merge.value };
      }

      if (round === MAX_ROUNDS) break;

      // 4. Send the problems back to the builder's own thread.
      const revised = yield* agent(`revise-${round}`, {
        thread: build.thread,
        timeout: "2 hours",
        brief: [
          "Reviewers found these problems. Fix them on the same branch and commit:",
          ...(problems.length ? problems.map((p) => `- ${p}`) : ["- Tests did not pass."]),
          testLine,
          "Return the branch name, a two-sentence summary and testsPassed.",
        ].join("\n"),
        returns: Build,
      });
      latest = revised.value;
    }

    return yield* stop(`not approved after ${MAX_ROUNDS} rounds; branch ${latest.branch}`);
  }),
);
