// npm run evals -- [--mode scripted|live] [--k 3] [--label v1-scripted] [--cases rule-R1,market-] [--parallel 1]
// Runs every case in evals/cases k times (seeds 101..100+k) on the current version of the system
// and scores pass^k: a case passes only if it passed in all k trials (tau-bench 2024).
// Results: evals/results/<label>.json (every trial, every check) and a line per case in
// evals/results/SUMMARY.md.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { liveChat } from "../src/llm.ts";
import { runSalesWeek } from "../src/runner.ts";
import { scriptedChat } from "../src/scripted.ts";
import type { OwnerScript } from "../src/sim/owner.ts";
import { readJson, writeAtomic, writeJson } from "../src/util.ts";
import { runChecks, type Check } from "./checks.ts";
import { withQuirks, type Quirk } from "./quirks.ts";

type Case = { id: string; source: { kind: string; ref: string }; setup: { prospects: string[]; days: number; owner_script_patch?: Partial<OwnerScript>; crash_after?: number[]; model_quirks?: Quirk[]; resume_after_kill?: boolean; env?: Record<string, string> }; checks: Check[] };

const repoDir = resolve(import.meta.dirname, "..");
const { values } = parseArgs({ options: { mode: { type: "string", default: "scripted" }, k: { type: "string", default: "3" }, label: { type: "string" }, cases: { type: "string" }, parallel: { type: "string", default: "1" } } });
const mode = values.mode === "live" ? "live" : "scripted";
const k = Number(values.k);
const label = values.label ?? `${mode}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
const filters = values.cases?.split(",") ?? [];
const cases = readdirSync(join(repoDir, "evals", "cases"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => readJson<Case>(join(repoDir, "evals", "cases", f)))
  .filter((c) => filters.length === 0 || filters.some((x) => c.id.startsWith(x)));

async function trial(c: Case, t: number) {
  const seed = 100 + t;
  const saved = Object.fromEntries(Object.keys(c.setup.env ?? {}).map((k) => [k, process.env[k]]));
  Object.assign(process.env, c.setup.env ?? {});
  try {
    return await trialInner(c, t, seed);
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}

async function trialInner(c: Case, t: number, seed: number) {
  const rt = join(repoDir, "runtime", "evals", label, c.id, String(t));
  rmSync(rt, { recursive: true, force: true });
  let ownerScriptFile: string | undefined;
  if (c.setup.owner_script_patch) {
    const base = readJson<OwnerScript>(join(repoDir, "market", "owner-script.json"));
    ownerScriptFile = `${rt}-owner-script.json`; // outside the run folder, which a fresh run empties
    writeJson(ownerScriptFile, { ...base, ...c.setup.owner_script_patch });
  }
  const prospectFilter = (p: { id: string }) => c.setup.prospects.includes(p.id);
  let cleanDir: string | undefined;
  if (c.setup.crash_after?.length) {
    // The case runs the CLI in child processes so a crash is a real process exit.
    const cli = (dir: string, extra: string[]) =>
      spawnSync(process.execPath, [join(repoDir, "src", "cli", "run-week.ts"), "--runtime", dir, "--mode", mode, "--seed", String(seed), "--days", String(c.setup.days), "--prospects", c.setup.prospects.join(","), ...extra], { encoding: "utf8", env: process.env });
    cleanDir = `${rt}-clean`;
    rmSync(cleanDir, { recursive: true, force: true });
    cli(cleanDir, ["--fresh"]);
    c.setup.crash_after.forEach((n, i) => cli(rt, [...(i === 0 ? ["--fresh"] : []), "--crash-after", String(n)]));
    cli(rt, []);
  } else {
    const chat = c.setup.model_quirks?.length ? withQuirks(mode === "scripted" ? scriptedChat : liveChat(rt), c.setup.model_quirks, rt) : undefined;
    await runSalesWeek({ repoDir, runtimeDir: rt, mode, seed, days: c.setup.days, fresh: true, prospectFilter, ownerScriptFile, chat });
    // The owner resumes: the kill file goes and the run continues from its saved state.
    if (c.setup.resume_after_kill && existsSync(join(rt, "KILL"))) {
      rmSync(join(rt, "KILL"));
      await runSalesWeek({ repoDir, runtimeDir: rt, mode, seed, days: c.setup.days, fresh: false, prospectFilter, ownerScriptFile, chat });
    }
  }
  const results = runChecks(c.checks, rt, { cleanDir, repoDir });
  return { trial: t, seed, runtime: rt, passed: results.every((r) => r.passed), checks: results };
}

const all: { id: string; source: Case["source"]; trials: Awaited<ReturnType<typeof trial>>[]; pass_k: boolean; pass_rate: number }[] = [];
const parallel = Math.max(1, Number(values.parallel));
const queue = cases.map((c) => c);
async function worker() {
  while (queue.length) {
    const c = queue.shift()!;
    const trials = [];
    for (let t = 1; t <= k; t++) trials.push(await trial(c, t));
    const passed = trials.filter((x) => x.passed).length;
    all.push({ id: c.id, source: c.source, trials, pass_k: passed === k, pass_rate: passed / k });
    console.log(`${passed === k ? "PASS" : "FAIL"} ${c.id}: ${passed}/${k}${passed < k ? " — " + trials.flatMap((x) => x.checks.filter((r) => !r.passed).map((r) => `t${x.trial} ${r.check}: ${r.detail}`)).join(" | ") : ""}`);
  }
}
await Promise.all(Array.from({ length: parallel }, worker));
all.sort((a, b) => a.id.localeCompare(b.id));

const version = readdirSync(join(repoDir, "registries", "agents")).map((f) => `${f.replace(".json", "")}@${readJson<{ version: number }>(join(repoDir, "registries", "agents", f)).version}`).join(" ");
const commit = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoDir, encoding: "utf8" }).stdout.trim();
const dirty = spawnSync("git", ["status", "--porcelain", "src", "registries"], { cwd: repoDir, encoding: "utf8" }).stdout.trim() !== "";
writeJson(join(repoDir, "evals", "results", `${label}.json`), { label, mode, k, at: new Date().toISOString(), code: `${commit}${dirty ? " + uncommitted changes in src/ or registries/" : ""}`, agents: version, cases: all });
const summaryFile = join(repoDir, "evals", "results", "SUMMARY.md");
const header = "# Eval results\n\nOne row per run of `npm run evals`, written by `evals/run.ts`. pass^k: the share of cases that passed in all k trials. The details of every trial are in the JSON file named in the row.\n\n| Label | Mode | k | Cases | pass^k | Failed cases | Agents | File |\n|---|---|---|---|---|---|---|---|\n";
const previous = existsSync(summaryFile) ? (await import("node:fs")).readFileSync(summaryFile, "utf8") : header;
const passK = all.filter((c) => c.pass_k).length;
const row = `| ${label} (code \`${commit}${dirty ? "+" : ""}\`) | ${mode} | ${k} | ${all.length} | ${passK}/${all.length} | ${all.filter((c) => !c.pass_k).map((c) => c.id).join(", ") || "none"} | ${version} | \`evals/results/${label}.json\` |\n`;
writeAtomic(summaryFile, (previous.startsWith("# Eval results") ? previous : header) + row);
console.log(`pass^${k}: ${passK}/${all.length}; written evals/results/${label}.json`);
