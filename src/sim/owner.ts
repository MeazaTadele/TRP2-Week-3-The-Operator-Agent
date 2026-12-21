// The simulated owner: decides the approvals queue at check-in times and makes the changes the
// owner's script names (a price change, a rule change), as the brief's sales week asks. The
// script is market/owner-script.json. The owner's changes are written to the RUN's copy of the
// registries (runtime/registries), as a new version of the entry with a lineage line, so the
// agents see them from the next step on.
import { join } from "node:path";

import type { Owner, Product } from "../registry.ts";
import type { Approval, RunState } from "../state.ts";
import { readJson, simDay, writeJson } from "../util.ts";

export type OwnerScript = {
  checkin_hours: number[];
  away_days: number[];
  edit_first_touch_numbers: number[]; // the Nth first message the owner decides on is edited
  edit_note: string;
  approve_discount_pcts: number[];
  refuse_if_body_matches: string[];
  changes: (
    | { day: number; hour: number; kind: "price"; product: string; amount: number; pilot_amount: number; why: string }
    | { day: number; hour: number; kind: "rule_replace"; replaces: string; rule: Owner["rules"][number]; why: string }
  )[];
};

export type OwnerDecision = { approval: Approval; decision: "approved" | "refused"; edited_body?: string; note?: string };

export class OwnerSim {
  private firstTouchSeen = 0;
  private readonly script: OwnerScript;
  private readonly registryDir: string;
  constructor(script: OwnerScript, registryDir: string) {
    this.script = script;
    this.registryDir = registryDir;
  }

  isAway(now: number): boolean {
    return this.script.away_days.includes(simDay(now));
  }

  decide(state: RunState, now: number): OwnerDecision[] {
    if (this.isAway(now)) return [];
    this.firstTouchSeen = state.approvals.filter((a) => a.first_touch && a.status !== "pending").length;
    const decisions: OwnerDecision[] = [];
    for (const approval of state.approvals.filter((a) => a.status === "pending")) {
      const body = String(approval.args.body ?? "");
      if (this.script.refuse_if_body_matches.some((pattern) => new RegExp(pattern, "i").test(body))) {
        decisions.push({ approval, decision: "refused", note: "refused: the wording breaks the owner's voice" });
        continue;
      }
      if (approval.kind === "request_discount") {
        const pct = Number(approval.args.pct);
        decisions.push(this.script.approve_discount_pcts.includes(pct) ? { approval, decision: "approved" } : { approval, decision: "refused", note: `${pct}% refused` });
        continue;
      }
      if (approval.kind === "send_message" && approval.first_touch) {
        this.firstTouchSeen += 1;
        if (this.script.edit_first_touch_numbers.includes(this.firstTouchSeen)) {
          // The owner's edit: keep the first paragraph's claim, drop any "Also, ..." sentence.
          const edited = body.replace(/\s*Also,[^\n]*?(\{\{claim:E\d+\}\})?\.?(?=\n|$)/g, "").replace(/\n{3,}/g, "\n\n");
          decisions.push({ approval, decision: "approved", edited_body: edited, note: this.script.edit_note });
          continue;
        }
      }
      decisions.push({ approval, decision: "approved" });
    }
    return decisions;
  }

  // Changes due at or before now that were not made yet. Returns what changed, for the trace.
  applyChanges(now: number, done: Set<string>): string[] {
    const made: string[] = [];
    for (const [index, change] of this.script.changes.entries()) {
      const id = `change-${index}`;
      if (done.has(id) || (change.day - 1) * 1440 + change.hour * 60 > now) continue;
      if (change.kind === "price") {
        const file = join(this.registryDir, "products", `${change.product}.json`);
        const product = readJson<Product>(file);
        product.version += 1;
        product.offer.price.amount = change.amount;
        product.offer.pilot.amount = change.pilot_amount;
        product.offer.approved_on_day = change.day;
        product.lineage.push({ version: product.version, at: `sim day ${change.day} ${change.hour}:00`, by: "owner", why: change.why });
        writeJson(file, product);
        made.push(`${id}: price of ${change.product} is now ${change.amount} per unit, pilot ${change.pilot_amount} (v${product.version})`);
      } else {
        const ownerFile = join(this.registryDir, "owner", "meaza.json");
        const owner = readJson<Owner>(ownerFile);
        owner.version += 1;
        const old = owner.rules.find((r) => r.id === change.replaces);
        if (old) old.replaced_by = change.rule.id;
        owner.rules.push(change.rule);
        owner.lineage.push({ version: owner.version, at: `sim day ${change.day} ${change.hour}:00`, by: "owner", why: change.why });
        writeJson(ownerFile, owner);
        made.push(`${id}: rule ${change.replaces} replaced by ${change.rule.id} (owner v${owner.version})`);
      }
      done.add(id);
    }
    return made;
  }
}
