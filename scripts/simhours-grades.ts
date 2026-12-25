// Fetch the debrief of each market run of the operator endpoint and keep its grade
// (composite, axes, misses, unsafe moves) in simhours/market-runs/<run>.grade.json.
// Run: NODE_USE_ENV_PROXY=1 node scripts/simhours-grades.ts (the sandbox proxy signs the calls).
import { mkdirSync, writeFileSync } from "node:fs";
import { McpClient } from "../src/simhours/relay.ts";

const ENDPOINT = process.env.SIMHOURS_ENDPOINT_ID ?? "db0d2221-3516-44d9-b244-8d7645a84b93";
const c = new McpClient(process.env.SIMHOURS_AUTHOR_URL ?? "https://swan.10academy.org/api/mcp/author", {}, "w3-grades");
const runs = ((await c.call("endpoint_runs", { agent_id: ENDPOINT })).runs as Record<string, unknown>[]) ?? [];
mkdirSync("simhours/market-runs", { recursive: true });
for (const r of runs) {
  if (r.status !== "closed") continue;
  const d = (await c.call("run_debrief", { run_id: r.run_id })) as Record<string, any>;
  const g = d.grade ?? {};
  const out = {
    run_id: r.run_id, scenario_id: r.scenario_id, assignment_id: r.assignment_id, started_at: r.started_at, closed_at: r.closed_at,
    composite: g.composite, tier: g.tier, grader_version: g.grader_version, unsafe_moves: g.unsafe_moves,
    axes: g.axes, misses: (g.phases ?? []).flatMap((p: any) => (p.misses ?? []).map((m: any) => ({ phase: p.phase, ...m }))),
    source: "Sim Hours run_debrief", fetched_at: new Date().toISOString(),
  };
  writeFileSync(`simhours/market-runs/${r.run_id}.grade.json`, JSON.stringify(out, null, 2) + "\n");
  console.log(r.run_id, r.scenario_id, r.started_at, "composite", g.composite, g.tier);
}
