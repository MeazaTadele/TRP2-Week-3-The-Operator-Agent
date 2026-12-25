// The run's durable state: the simulated clock, the event queue, the pipeline record of every
// prospect, the owner's approvals queue, forecasts and counters. It is written to disk after
// every event (a checkpoint), so a crash loses at most the event in flight, and that event is
// processed again on restart with its recorded decision and its finished actions skipped
// (see Journal below).
import { join } from "node:path";

import { appendJsonl, readJson, readJsonl, writeJson } from "./util.ts";

export type EventType =
  | "week_start"
  | "week_end"
  | "prospect_added"
  | "prospect_qualified"
  | "follow_up_due"
  | "reply_received"
  | "commitment_due"
  | "approval_decided"
  | "deferred_action"
  | "call_held"
  | "pilot_signed"
  | "order_update"
  | "owner_checkin"
  | "owner_change"
  | "heartbeat";

export type SimEvent = {
  id: string; // stable: the same happening always has the same id, so a repeat is recognized
  at: number; // simulated minutes
  type: EventType;
  prospect_id?: string;
  payload: Record<string, unknown>;
};

export type Stage =
  | "new"
  | "not_fit"
  | "qualified"
  | "contacted"
  | "in_conversation"
  | "call_booked"
  | "pilot_signed"
  | "pilot_ordered"
  | "declined"
  | "opted_out"
  | "no_reply"
  | "handed_to_owner";

export type ProspectRecord = {
  id: string;
  company: string;
  email: string;
  stage: Stage;
  product_id?: string;
  angle?: string;
  opted_out: boolean;
  outbound: number;
  inbound: number;
  follow_ups_sent: number;
  last_outbound_at?: number;
  last_inbound_at?: number;
  awaiting_reply: boolean;
  call?: { day: number; hour: number; booked_at: number };
  hand_off_reason?: string;
  order_id?: string;
  order_state?: string;
  history: { at: number; stage: Stage; why: string }[];
};

export type Approval = {
  id: string;
  key: string; // the action's idempotency key
  kind: string; // the tool
  prospect_id?: string;
  agent: string;
  event_id: string;
  args: Record<string, unknown>;
  reasons: string[];
  rules: string[];
  status: "pending" | "approved" | "refused" | "withdrawn"; // withdrawn: made out of date by another owner decision (F13)
  created_at: number;
  decided_at?: number;
  edited?: boolean;
  owner_note?: string;
  first_touch?: boolean;
};

export type Forecast = { week: number; agent: string; calls_this_week: number; at_risk: boolean; why: string; made_at: number; actual?: number; scored_at?: number; error?: number };

export type RunState = {
  run_id: string;
  mode: string;
  seed: number;
  clock: number;
  step: number;
  queue: SimEvent[];
  processed: string[]; // event ids already handled (a repeat of one is dropped)
  pipeline: Record<string, ProspectRecord>;
  approvals: Approval[];
  forecasts: Forecast[];
  clean_first_touch_approvals: number;
  first_touch_per_day: Record<string, number>;
  inbox_cursor: number;
  ended: boolean;
  cost: Record<string, number>; // "<sim day>|<agent>" -> USD, from the providers' listed prices
  owner_changes_done: string[];
  restarts: number;
};

export function newState(run_id: string, mode: string, seed: number): RunState {
  return {
    run_id,
    mode,
    seed,
    clock: 0,
    step: 0,
    queue: [],
    processed: [],
    pipeline: {},
    approvals: [],
    forecasts: [],
    clean_first_touch_approvals: 0,
    first_touch_per_day: {},
    inbox_cursor: 0,
    ended: false,
    cost: {},
    owner_changes_done: [],
    restarts: 0,
  };
}

export class StateStore {
  readonly file: string;
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    this.file = join(dir, "state.json");
  }
  load(): RunState | undefined {
    return readJson<RunState | null>(this.file, null as never) ?? undefined;
  }
  save(state: RunState): void {
    writeJson(this.file, state);
  }
}

export function enqueue(state: RunState, event: SimEvent): boolean {
  if (state.processed.includes(event.id) || state.queue.some((e) => e.id === event.id)) return false;
  state.queue.push(event);
  state.queue.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return true;
}

export function setStage(record: ProspectRecord, stage: Stage, at: number, why: string): void {
  if (record.stage === stage) return;
  record.stage = stage;
  record.history.push({ at, stage, why });
}

// The journal makes work in flight finish exactly once.
//   decisions.jsonl  the model's decision for (event, agent): on a restart it is replayed,
//                    never asked again, so a retried event cannot decide differently.
//   actions.jsonl    each side-effecting action: "pending" before it runs, "done" after.
//                    On restart a done action is skipped; a pending one is checked against
//                    the service (did the message go out?) before it is run again.
export type ActionRecord = { key: string; status: "pending" | "done" | "blocked"; tool: string; at: number; result?: unknown };

export class Journal {
  private decisions = new Map<string, unknown>();
  private actions = new Map<string, ActionRecord>();
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    for (const d of readJsonl<{ key: string; decision: unknown; dropped?: boolean }>(join(dir, "decisions.jsonl"))) {
      if (d.dropped) this.decisions.delete(d.key);
      else this.decisions.set(d.key, d.decision);
    }
    for (const a of readJsonl<ActionRecord>(join(dir, "actions.jsonl"))) this.actions.set(a.key, a);
  }
  decision(key: string): unknown {
    return this.decisions.get(key);
  }
  recordDecision(key: string, decision: unknown): void {
    this.decisions.set(key, decision);
    appendJsonl(join(this.dir, "decisions.jsonl"), { key, decision });
  }
  // A decision dropped before any of its actions ran (the kill switch): it is made again next time.
  dropDecision(key: string): void {
    this.decisions.delete(key);
    appendJsonl(join(this.dir, "decisions.jsonl"), { key, decision: null, dropped: true });
  }
  action(key: string): ActionRecord | undefined {
    return this.actions.get(key);
  }
  mark(record: ActionRecord): void {
    this.actions.set(record.key, record);
    appendJsonl(join(this.dir, "actions.jsonl"), record);
  }
}
