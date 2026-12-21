// Traces: one JSON line per step (an agent run, a heartbeat, an owner decision, a tool action),
// with its trigger, the agent and version, what entered its context (each source and its size;
// the full text in prompts/<step>.txt), the model, tokens and cost, what it did, and why.
import { join } from "node:path";

import { appendJsonl, writeAtomic } from "./util.ts";

export type TraceStep = {
  step: number;
  run_id: string;
  sim_at: number;
  sim_time: string;
  wall_at: string;
  kind: "agent" | "action" | "heartbeat" | "owner" | "system" | "kill";
  trigger?: { event_id: string; type: string; prospect_id?: string };
  agent?: string; // id@version
  context?: { sources: unknown[]; total_chars: number; prompt_file: string; replayed?: boolean };
  model?: { provider: string; name: string; input_tokens: number; output_tokens: number; cost_usd: number | null; seconds: number };
  decision?: { reason?: string; injection_suspected?: boolean; parse_error?: string };
  action?: { tool: string; key: string; tier: string; outcome: string; rules: string[]; reasons: string[]; claims?: unknown[]; prices?: unknown[]; args?: unknown };
  note?: string;
};

export class Tracer {
  private counter = 0;
  readonly dir: string;
  readonly run_id: string;
  constructor(dir: string, run_id: string, start = 0) {
    this.dir = dir;
    this.run_id = run_id;
    this.counter = start;
  }
  next(): number {
    return ++this.counter;
  }
  get count(): number {
    return this.counter;
  }
  write(step: Omit<TraceStep, "step" | "run_id" | "wall_at"> & { step?: number }): number {
    const n = step.step ?? this.next();
    appendJsonl(join(this.dir, "steps.jsonl"), { ...step, step: n, run_id: this.run_id, wall_at: new Date().toISOString() });
    return n;
  }
  prompt(step: number, text: string): string {
    const file = join("prompts", `${String(step).padStart(5, "0")}.txt`);
    writeAtomic(join(this.dir, file), text);
    return file;
  }
}
