// npm run export -- --runtime runtime/<run> [--submit]
// Copies a finished run into the repository: traces/<run_id>/ (every step, the context of each
// agent step, the sandbox mail, calendar and orders, the owner's inbox, the state and the market's
// own record). With --submit it is the submitted sales week: memory/week-N/ (memory at the end of
// each simulated week) and RESULTS.md (computed from the copied files) are written too.
import { cpSync, existsSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import { buildReport } from "../report.ts";
import type { RunState } from "../state.ts";
import { readJson, writeAtomic } from "../util.ts";

const repoDir = resolve(import.meta.dirname, "..", "..");
const { values } = parseArgs({ options: { runtime: { type: "string" }, submit: { type: "boolean", default: false }, label: { type: "string" } } });
const rt = resolve(values.runtime ?? join(repoDir, "runtime", "scripted"));
const state = readJson<RunState>(join(rt, "state.json"));
if (!state.ended) console.warn(`warning: run ${state.run_id} did not reach its end (clock ${state.clock})`);
const target = join(repoDir, "traces", state.run_id);
rmSync(target, { recursive: true, force: true });
for (const part of ["trace", "sandbox", "owner", "registries", "state.json", "market-state.json", "decisions.jsonl", "actions.jsonl"]) {
  if (existsSync(join(rt, part))) cpSync(join(rt, part), join(target, part), { recursive: true });
}
for (const f of ["prices-groq.json", "prices-openrouter.json"]) if (existsSync(join(rt, f))) cpSync(join(rt, f), join(target, f));
if (values.submit) {
  rmSync(join(repoDir, "memory"), { recursive: true, force: true });
  cpSync(join(rt, "memory-weeks"), join(repoDir, "memory"), { recursive: true });
}
// A submitted run's memory is reported from memory/ (what the repository holds); another run's
// memory snapshots stay in runtime/ and are not reported.
const memoryWeeks = values.submit ? { dir: join(repoDir, "memory"), shown_as: "memory" } : { dir: join(target, "no-memory-weeks"), shown_as: "" };
const report = buildReport(target, values.label ?? `${state.run_id} (${state.mode})`, join(repoDir, "market", "prospects.json"), relative(repoDir, target), memoryWeeks);
writeAtomic(join(target, "RESULTS.md"), report.markdown);
console.log(`exported ${state.run_id} to ${relative(repoDir, target)}`);
if (values.submit) {
  writeAtomic(join(repoDir, "RESULTS.md"), report.markdown.replace(/^# Results: .*/, `# Results: the submitted sales week\n\nRun \`${state.run_id}\`. Every file named below is in \`${relative(repoDir, target)}/\`; memory at the end of each simulated week is in \`memory/\`.`));
  console.log(`submitted: RESULTS.md and memory/ written: ${JSON.stringify(report.figures)}`);
}
