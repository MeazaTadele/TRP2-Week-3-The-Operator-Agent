// npm run check-registries [-- --week2 <path to a clone of the Week 2 repository>]
// Every registry entry against its schema, and every owner rule has a check in the policy. With
// --week2, every evidence file a product cites must exist in that clone. Exit code 1 on any problem.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { unknownRuleTypes } from "../policy.ts";
import { loadRegistries } from "../registry.ts";

try {
  const r = loadRegistries(resolve(import.meta.dirname, "..", "..", "registries"));
  const unknown = unknownRuleTypes(r.owner);
  if (unknown.length) throw new Error(`owner rules with no check in src/policy.ts: ${unknown.join(", ")}`);
  const flag = process.argv.indexOf("--week2");
  if (flag > 0) {
    const clone = resolve(process.argv[flag + 1]!);
    const head = execFileSync("git", ["-C", clone, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const missing: string[] = [];
    for (const p of r.products) {
      for (const e of p.evidence) {
        if (!head.startsWith(e.commit) && !e.commit.startsWith(head)) missing.push(`${p.id} ${e.id}: cites commit ${e.commit.slice(0, 10)}, the clone is at ${head.slice(0, 10)}`);
        for (const file of e.file.split(";").map((f) => f.replace(/\(.*\)/, "").trim()).filter(Boolean)) {
          if (!existsSync(join(clone, file))) missing.push(`${p.id} ${e.id}: ${file} not found in ${clone}`);
        }
      }
    }
    if (missing.length) throw new Error(`evidence check failed:\n- ${missing.join("\n- ")}`);
    console.log(`evidence: every file cited exists in the Week 2 clone at ${head.slice(0, 10)}`);
  }
  console.log(`ok: owner ${r.owner.id} v${r.owner.version} (${r.owner.rules.length} rules), products ${r.products.map((p) => `${p.id} v${p.version} ${p.status}`).join(", ")}, agents ${r.agents.map((a) => `${a.id} v${a.version}`).join(", ")}`);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
