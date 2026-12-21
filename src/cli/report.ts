// npm run report -- [--runtime runtime/scripted] [--out RESULTS.md]
// Writes the results of a run, computed from its files (see src/report.ts).
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { buildReport } from "../report.ts";
import { writeAtomic } from "../util.ts";

const repoDir = resolve(import.meta.dirname, "..", "..");
const { values } = parseArgs({ options: { runtime: { type: "string" }, out: { type: "string" }, label: { type: "string" } } });
const rt = resolve(values.runtime ?? join(repoDir, "runtime", "scripted"));
const report = buildReport(rt, values.label ?? rt, join(repoDir, "market", "prospects.json"));
const out = resolve(values.out ?? join(rt, "RESULTS.md"));
writeAtomic(out, report.markdown);
console.log(`wrote ${out}: ${JSON.stringify(report.figures)}`);
