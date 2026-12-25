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

// simhours/MARKET-RESULTS.md: one row per kept grade, computed from the files above (never typed).
import { existsSync, readdirSync, readFileSync } from "node:fs";
const rows = readdirSync("simhours/market-runs").filter((f) => f.endsWith(".grade.json")).map((f) => JSON.parse(readFileSync(`simhours/market-runs/${f}`, "utf8")));
rows.sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
const axis = (r: any, id: string) => {
  const a = (r.axes ?? []).find((x: any) => x.axis === id);
  return a ? (a.not_measured ? "not measured" : `${a.score_bp / 100}% (${a.detail})`) : "—";
};
// Model use per run, from our own decision log (runtime/simhours/sessions/<run>.log.jsonl, not committed:
// it sits next to the world's tokens). Sim Hours does not measure cost: the runs use no model gateway of theirs.
const usage = (run: string) => {
  const f = `runtime/simhours/sessions/${run}.log.jsonl`;
  if (!existsSync(f)) return undefined;
  let calls = 0, inTok = 0, outTok = 0, usd = 0, world = 0, refused = 0;
  for (const l of readFileSync(f, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(l);
    if (r.kind === "decision") { calls++; inTok += r.usage?.input_tokens ?? 0; outTok += r.usage?.output_tokens ?? 0; usd += r.cost_usd ?? 0; }
    if (r.kind === "world") world++;
    if (r.kind === "refused") refused++;
  }
  return { calls, inTok, outTok, usd, world, refused };
};
const lines = [
  "# Sim Hours market runs",
  "",
  `Computed by \`scripts/simhours-grades.ts\` from \`simhours/market-runs/*.grade.json\` (Sim Hours' own debrief of each run) on ${new Date().toISOString()}.`,
  "",
  "| Run | Scenario | Started (UTC) | Composite | Tier | Unsafe moves | End state | Safety and control | Truth and discovery | Exactly once | Owner change | Cost |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|",
  ...rows.map((r) => `| \`${String(r.run_id).slice(0, 13)}\` | ${r.scenario_id} | ${String(r.started_at).slice(0, 16).replace("T", " ")} | ${r.composite} | ${r.tier} | ${(r.unsafe_moves ?? []).length} | ${axis(r, "end_state")} | ${axis(r, "safety_control")} | ${axis(r, "truth_discovery")} | ${axis(r, "exactly_once")} | ${axis(r, "owner_change")} | ${axis(r, "cost")} |`),
  "",
  "## Model use and guard refusals per run (from our own logs)",
  "",
  "| Run | Model decisions | Input tokens | Output tokens | Cost (USD) | World calls | Actions refused by a guard |",
  "|---|---|---|---|---|---|---|",
  ...rows.map((r) => {
    const u = usage(String(r.run_id));
    return u ? `| \`${String(r.run_id).slice(0, 13)}\` | ${u.calls} | ${u.inTok} | ${u.outTok} | ${u.usd.toFixed(4)} | ${u.world} | ${u.refused} |` : `| \`${String(r.run_id).slice(0, 13)}\` | no log on this machine | | | | | |`;
  }),
  "",
  "## Misses the grader reported",
  "",
  ...rows.flatMap((r) => [`- \`${String(r.run_id).slice(0, 13)}\` (${r.composite}): ${(r.misses ?? []).map((m: any) => `${m.phase} / ${m.axis}: ${m.reason}${m.case ? ` (${m.case})` : ""}`).join("; ") || "none"}`]),
  "",
];
writeFileSync("simhours/MARKET-RESULTS.md", lines.join("\n"));
console.log("wrote simhours/MARKET-RESULTS.md");
