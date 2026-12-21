// npm run week -- [--mode scripted|live] [--seed 7] [--days 28] [--fresh] [--crash-after N] [--runtime runtime/<name>] [--prospects p01,p02]
// Runs (or resumes) the simulated sales week. Without --fresh an unfinished run resumes from its
// last checkpoint.
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { runSalesWeek } from "../runner.ts";

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "scripted" },
    seed: { type: "string", default: "7" },
    days: { type: "string", default: "28" },
    fresh: { type: "boolean", default: false },
    "crash-after": { type: "string" },
    runtime: { type: "string" },
    prospects: { type: "string" }, // comma-separated ids: run on part of the market
  },
});
const repoDir = resolve(import.meta.dirname, "..", "..");
const mode = values.mode === "live" ? "live" : "scripted";
const runtimeDir = resolve(values.runtime ?? join(repoDir, "runtime", mode));
const outcome = await runSalesWeek({
  repoDir,
  runtimeDir,
  mode,
  seed: Number(values.seed),
  days: Number(values.days),
  fresh: values.fresh,
  crashAfterAction: values["crash-after"] ? Number(values["crash-after"]) : undefined,
  prospectFilter: values.prospects ? (p) => values.prospects!.split(",").includes(p.id) : undefined,
  log: (line) => console.log(line),
});
const stages: Record<string, number> = {};
for (const p of Object.values(outcome.state.pipeline)) stages[p.stage] = (stages[p.stage] ?? 0) + 1;
console.log(`stopped by: ${outcome.stoppedBy}; steps: ${outcome.state.step}; stages: ${JSON.stringify(stages)}`);
console.log(`calls booked: ${Object.values(outcome.state.pipeline).filter((p) => p.call).length}; approvals: ${outcome.state.approvals.length}; runtime: ${runtimeDir}`);
console.log(`next: npm run report -- --runtime ${runtimeDir}`);
