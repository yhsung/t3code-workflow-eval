// bundle-watch.js — general T3 Code workflow (Labs, Nightly track)
//
// Every weekday morning: clone the committed branch into a temp folder, run an
// optional build command, measure the configured output path, and ask only when
// it grows too much. No agent and no model usage unless it crosses a threshold.
//
// Generalized from win4r/t3code-workflows-godot: there is no Godot-specific code.
// Set BUILD_COMMAND + OUTPUT_PATH (or pass them in --input) for your project.
//
// Install: copy this file to ~/.t3/workflows/bundle-watch.js and edit the
//          constants in the "EDIT THESE" block below.
// Try now: t3 workflow start bundle-watch --input '{"scheduledAt":"2026-12-07T12:00:00.000Z","buildCommand":"npm run build","outputPath":"dist"}' --key manual-1
// Baseline: t3 workflow store list bundle-watch/   (start over: t3 workflow store delete <STORE_KEY>)
//
import { exec } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";

// ---- EDIT THESE ----------------------------------------------------------------
// Absolute path to the project's git repository (a registered T3 project).
const PROJECT = "/path/to/your/project";
// Label used in question titles and in the default store key below.
const PROJECT_LABEL = "my-project";
// Committed state of this branch is measured, not your working copy.
const BRANCH = "main";
// Shell command run inside the fresh clone. "" = skip the build and measure
// OUTPUT_PATH directly (e.g. source files).
// Examples: "npm run build", "cmake -S . -B build && cmake --build build",
//           "go build -o bin/app ./cmd/app", "make -j4"
const BUILD_COMMAND = "";
// Path inside the clone to measure: a directory (dist/, build/Release/) or a
// single file (usually a .zip / .pck). "." measures the whole checkout.
const OUTPUT_PATH = ".";
// Files counted toward `codeKb` (source growth, as opposed to assets).
const CODE_PATTERNS = "\\.(c|cc|cpp|cxx|h|hpp|hh|py|js|jsx|ts|tsx|go|rs|java|kt|swift|cs|gd|gdc|gdshader|gdshaderinc|tscn|scn)$";
const WHEN = "07:00"; // server local time, weekdays only
const CODE_GROWTH = 0.1; // alert if source files grow more than 10%
const TOTAL_GROWTH = 0.15; // alert if the measured output grows more than 15%
const SHELL_TIMEOUT_MS = 15 * 60 * 1000; // kill a hung clone/build after 15 minutes
const STORE_KEY = `bundle-watch/${PROJECT_LABEL}`;
const INVESTIGATOR = undefined; // e.g. { instanceId: "codex", model: "gpt-6-astra" }
// ---------------------------------------------------------------------------------

const { workflow, step, agent, ask, store, title, daily } = T3;

const Size = Schema.Struct({
  packKb: Schema.Number, // size on disk (zip file, or sum of output-dir files)
  totalKb: Schema.Number, // uncompressed size of everything measured
  codeKb: Schema.Number, // files matching CODE_PATTERNS
  files: Schema.Number,
  largest: Schema.Array(Schema.Struct({ file: Schema.String, kb: Schema.Number })),
});

const sh = (cmd, cwd) =>
  new Promise((resolve, reject) =>
    exec(
      cmd,
      { cwd, maxBuffer: 64 * 1024 * 1024, timeout: SHELL_TIMEOUT_MS },
      (err, stdout, stderr) =>
        err
          ? reject(new Error(`${cmd} failed${err.killed ? " (timed out)" : ""}:\n${String(stderr || stdout).slice(-2000)}`))
          : resolve(String(stdout)),
    ),
  );

const kb = (bytes) => Math.round((bytes / 1024) * 10) / 10;

const walk = (dir, base) => {
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(full, base));
    else if (ent.isFile()) out.push({ file: relative(base, full), bytes: statSync(full).size });
  }
  return out;
};

// `unzip -l` lines: "  <length>  <date> <time>   <name>"
const unzipEntries = (listing) =>
  listing
    .split("\n")
    .map((line) => /^\s*(\d+)\s+\S+\s+\S+\s+(.+?)\s*$/.exec(line))
    .filter((m) => m !== null && !m[2].endsWith("/"))
    .map((m) => ({ file: m[2], bytes: Number(m[1]) }));

const measure = async (runId, cfg) => {
  const work = mkdtempSync(join(tmpdir(), `bundle-watch-${runId}-`));
  try {
    const repo = join(work, "repo");
    await sh(`git clone --quiet --depth 1 --branch "${cfg.branch}" "file://${cfg.project}" "${repo}"`, work);
    if (cfg.buildCommand) await sh(cfg.buildCommand, repo);

    const target = isAbsolute(cfg.outputPath) ? cfg.outputPath : join(repo, cfg.outputPath);
    if (!existsSync(target)) throw new Error(`output path not found in clone: ${cfg.outputPath}`);
    const st = statSync(target);

    let entries;
    let packBytes;
    if (st.isDirectory()) {
      entries = walk(target, target);
      packBytes = entries.reduce((s, e) => s + e.bytes, 0);
    } else if (/\.zip$/i.test(target)) {
      const listing = await sh(`unzip -l "${target}"`, work);
      entries = unzipEntries(listing);
      packBytes = st.size;
    } else {
      entries = [{ file: basename(target), bytes: st.size }];
      packBytes = st.size;
    }
    if (entries.length === 0) throw new Error("could not read the output file list");

    const codeRe = new RegExp(cfg.codePatterns);
    const code = entries.filter((e) => codeRe.test(e.file));
    const totalBytes = entries.reduce((s, e) => s + e.bytes, 0);

    return {
      packKb: kb(packBytes),
      totalKb: kb(totalBytes),
      codeKb: kb(code.reduce((s, e) => s + e.bytes, 0)),
      files: entries.length,
      largest: [...entries]
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 8)
        .map((e) => ({ file: e.file, kb: kb(e.bytes) })),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

const pct = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : 0);

export default workflow(
  "bundle-watch",
  {
    version: 2, // v2: generalized build command + output path; --input overrides
    payload: Schema.Struct({
      scheduledAt: Schema.String,
      project: Schema.optional(Schema.String),
      branch: Schema.optional(Schema.String),
      buildCommand: Schema.optional(Schema.String),
      outputPath: Schema.optional(Schema.String),
      codePatterns: Schema.optional(Schema.String),
      projectLabel: Schema.optional(Schema.String),
    }),
    triggers: [daily(WHEN, { weekdays: [1, 2, 3, 4, 5] })],
  },
  Effect.fn(function* (tick, run) {
    const repo = tick.project ?? PROJECT;
    const branch = tick.branch ?? BRANCH;
    const buildCommand = tick.buildCommand ?? BUILD_COMMAND;
    const outputPath = tick.outputPath ?? OUTPUT_PATH;
    const codePatterns = tick.codePatterns ?? CODE_PATTERNS;
    const label = tick.projectLabel ?? PROJECT_LABEL;
    const storeKey = tick.projectLabel ? `bundle-watch/${tick.projectLabel}` : STORE_KEY;
    const baseline = store.entry(storeKey, Size);

    yield* title(`Bundle watch ${tick.scheduledAt.slice(0, 10)} · ${label}`);

    const now = yield* step(
      "measure",
      { returns: Size },
      Effect.tryPromise({
        try: () => measure(run.id, { project: repo, branch, buildCommand, outputPath, codePatterns }),
        catch: (e) => e,
      }),
    );

    const before = yield* step(
      "read-baseline",
      { returns: Schema.NullOr(Size) },
      Effect.map(baseline.get, Option.getOrNull),
    );

    if (before === null) {
      yield* step("first-baseline", { returns: Schema.Void }, baseline.set(now));
      return { baseline: "recorded", now };
    }

    const codeUp = pct(now.codeKb, before.codeKb);
    const totalUp = pct(now.packKb, before.packKb);
    const tripped = codeUp > CODE_GROWTH * 100 || totalUp > TOTAL_GROWTH * 100;

    if (!tripped) {
      const shrank = now.packKb < before.packKb && now.codeKb <= before.codeKb;
      if (shrank) yield* step("lower-baseline", { returns: Schema.Void }, baseline.set(now));
      return { ok: true, codeUp, totalUp, now };
    }

    yield* title(`Bundle grew: code +${codeUp}%, pack +${totalUp}% · ${label}`);
    const answer = yield* ask("growth", {
      title: `${label} output grew: code ${before.codeKb} → ${now.codeKb} KB (+${codeUp}%), pack ${before.packKb} → ${now.packKb} KB (+${totalUp}%).`,
      choices: ["Find what grew", "Accept as new baseline", "Ignore today"],
      data: { before, now },
      timeout: "3 days",
    });
    if (Option.isNone(answer) || answer.value.choice === "Ignore today") {
      return { ok: false, codeUp, totalUp, handled: "ignored" };
    }
    if (answer.value.choice === "Accept as new baseline") {
      yield* step("accept-baseline", { returns: Schema.Void }, baseline.set(now));
      return { ok: false, codeUp, totalUp, handled: "accepted" };
    }

    const found = yield* agent("investigate", {
      project: repo,
      ...(INVESTIGATOR ? { model: INVESTIGATOR } : {}),
      workspace: { type: "worktree", baseRef: branch }, // read the measured branch, not your working copy
      interactionMode: "plan",
      timeout: "1 hour",
      brief: [
        `The build output of branch ${branch} grew. Find out why. Change no files.`,
        `Before: ${JSON.stringify(before)}`,
        `Now: ${JSON.stringify(now)}`,
        `Measured path: ${outputPath}. Build command: ${buildCommand || "(none)"}.`,
        "Look at recent commits, new or changed source files, shaders, scenes and assets.",
        "Return the likely causes, biggest first, and one concrete fix for each.",
      ].join("\n"),
      returns: Schema.Struct({
        causes: Schema.Array(Schema.Struct({ cause: Schema.String, fix: Schema.String })),
      }),
    });
    return { ok: false, codeUp, totalUp, handled: "investigated", causes: found.value.causes };
  }),
);
