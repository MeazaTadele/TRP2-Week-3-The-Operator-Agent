// The three registries: the owner, the products the owner sells, and the agents.
// Each entry is a JSON file checked against its schema in registries/schemas/. An entry that
// fails its schema is never read by an agent: loading stops with the reasons.
//
// Agents inherit: an entry with "extends" takes every field of its base and replaces only what
// it writes itself. Rules that must hold for every agent are NOT here but in the executor and
// the policy check, where no override can remove them.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { validate, type Schema } from "./schema.ts";
import { deepMerge, readJson } from "./util.ts";

export type Tier = "act" | "act_and_tell" | "wait_approval" | "never";
export const TIER_ORDER: Tier[] = ["act", "act_and_tell", "wait_approval", "never"];

export type Rule = {
  id: string;
  text: string;
  owner: string;
  scope: { kind: "business" | "product" | "agent"; ref?: string };
  check: { type: string; [param: string]: unknown };
  since_day: number;
  replaced_by?: string;
};

export type Owner = {
  id: string;
  version: number;
  name: string;
  contact: string;
  goal: { statement: string; measure: string; target: number; by_day: number };
  approvals: { stand_in: string; trust_after_clean_approvals: number };
  voice: { tone: string; signature: string; banned_phrases: string[] };
  rules: Rule[];
  lineage: { version: number; at: string; by: string; why: string }[];
};

export type Evidence = { id: string; claim: string; file: string; repo: string; commit: string; measured_on: string };

export type Product = {
  id: string;
  version: number;
  status: "draft" | "live" | "paused" | "retired";
  owner: string;
  name: string;
  delivers: { outcome: string; for_whom: string; fit_signals: string[]; not_fit_signals: string[] };
  offer: {
    unit: string;
    price: { amount: number; currency: string };
    pilot: { description: string; units: number; amount: number };
    approved_discounts_pct: number[];
    approved_by: string;
    approved_on_day: number;
  };
  evidence: Evidence[];
  limits: string[];
  forbidden_promises: string[];
  delivery_channel: { kind: "factory_contract_v1" | "owner_manual"; tools: string[]; endpoint?: string };
  capacity: { pilots_at_once: number; lead_time_days: number };
  objections: { topic: string; keywords: string[]; answer: string; evidence_ids: string[] }[];
  lineage: { version: number; at: string; by: string; why: string }[];
};

export type RecipeSource = { slot: string; from: string; max_chars: number; pinned?: boolean };

export type Agent = {
  id: string;
  version: number;
  extends?: string;
  abstract?: boolean;
  role: string;
  goal: string;
  instructions: string;
  model: { provider: "groq" | "openrouter" | "scripted"; name: string; max_output_tokens: number; cost_cap_usd_per_day: number; max_turns: number };
  tools: { name: string; tier: Tier }[];
  context_recipe: { budget_chars: number; sources: RecipeSource[]; kept_out: string[] };
  memory: { reads: string[]; writes: string[] };
  triggers: string[];
  skills: string[];
  evals: string[];
  lineage: { version: number; at: string; by: string; why: string }[];
};

export type Registries = {
  owner: Owner;
  products: Product[]; // every product entry, whatever its status
  agents: Agent[]; // resolved (inheritance applied), abstract ones left out
  dir: string;
};

function loadDir<T>(dir: string): { file: string; entry: T }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => ({ file: join(dir, name), entry: readJson<T>(join(dir, name)) }));
}

export class RegistryError extends Error {}

export function loadRegistries(dir: string): Registries {
  const schemas = {
    owner: readJson<Schema>(join(dir, "schemas", "owner.schema.json")),
    product: readJson<Schema>(join(dir, "schemas", "product.schema.json")),
    agent: readJson<Schema>(join(dir, "schemas", "agent.schema.json")),
  };
  const errors: string[] = [];

  const owners = loadDir<Owner>(join(dir, "owner"));
  for (const { file, entry } of owners) errors.push(...validate(entry, schemas.owner).map((e) => `${file}: ${e}`));
  if (owners.length !== 1) errors.push(`registries/owner must hold exactly one owner entry, found ${owners.length}`);

  const products = loadDir<Product>(join(dir, "products"));
  for (const { file, entry } of products) {
    errors.push(...validate(entry, schemas.product).map((e) => `${file}: ${e}`));
    // An objection answer may cite only evidence the product has.
    const ids = new Set((entry.evidence ?? []).map((e) => e.id));
    for (const objection of entry.objections ?? []) {
      for (const id of objection.evidence_ids) if (!ids.has(id)) errors.push(`${file}: objection "${objection.topic}" cites unknown evidence ${id}`);
    }
  }

  const raw = loadDir<Agent>(join(dir, "agents"));
  const byId = new Map(raw.map(({ entry }) => [entry.id, entry]));
  const resolve = (agent: Agent, seen: string[] = []): Agent => {
    if (!agent.extends) return agent;
    if (seen.includes(agent.id)) throw new RegistryError(`agent inheritance loop: ${[...seen, agent.id].join(" -> ")}`);
    const base = byId.get(agent.extends);
    if (!base) throw new RegistryError(`agent ${agent.id} extends unknown agent ${agent.extends}`);
    const resolvedBase = resolve(base, [...seen, agent.id]);
    const merged = deepMerge(resolvedBase, agent);
    merged.abstract = agent.abstract ?? false;
    // The child's instructions may embed the base's with {{base}}.
    merged.instructions = agent.instructions ? agent.instructions.replace("{{base}}", resolvedBase.instructions) : resolvedBase.instructions;
    // Tools: the base's list plus the child's; a child may name a base tool again to change its tier.
    const tools = new Map(resolvedBase.tools.map((t) => [t.name, t]));
    for (const tool of agent.tools ?? []) tools.set(tool.name, tool);
    merged.tools = [...tools.values()];
    return merged;
  };
  const agents: Agent[] = [];
  for (const { file, entry } of raw) {
    let resolved: Agent;
    try {
      resolved = resolve(entry);
    } catch (error) {
      errors.push(`${file}: ${(error as Error).message}`);
      continue;
    }
    errors.push(...validate(resolved, schemas.agent).map((e) => `${file} (after inheritance): ${e}`));
    if (!resolved.abstract) agents.push(resolved);
  }

  if (errors.length > 0) throw new RegistryError(`registry check failed:\n- ${errors.join("\n- ")}`);
  return { owner: owners[0]!.entry, products: products.map((p) => p.entry), agents, dir };
}

export function liveProducts(registries: Registries): Product[] {
  return registries.products.filter((p) => p.status === "live");
}

export function productById(registries: Registries, id: string): Product | undefined {
  return registries.products.find((p) => p.id === id);
}

// The rules in force on a simulated day: those started on or before it and not replaced.
export function rulesInForce(owner: Owner, day: number): Rule[] {
  return owner.rules.filter((rule) => rule.since_day <= day && !rule.replaced_by);
}
