// The run: the simulated four-week sales week (compressed), driven by events.
// Events come from schedules (week start and end, owner check-ins, heartbeats), from the market
// (replies, which arrive through the mail sandbox), from the owner (decisions, changes) and from
// the agents' own actions (a qualified team, a booked call, a signed pilot). Each event is routed
// to the agents whose registry entry lists its type in "triggers"; the heartbeat is code, not an
// agent, and starts work only when something needs it.
// After every event the state is checkpointed; a restart continues from the last checkpoint.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { scanOptOut, type PublicProfile } from "./context.ts";
import { Executor, KillSwitchOn } from "./executor.ts";
import { liveChat, type ChatFn } from "./llm.ts";
import { Memory } from "./memory.ts";
import { unknownRuleTypes } from "./policy.ts";
import { liveProducts, loadRegistries, rulesInForce, type Registries } from "./registry.ts";
import { SandboxServices } from "./sandbox/services.ts";
import { scriptedChat } from "./scripted.ts";
import { Market, publicProfile, type Prospect } from "./sim/market.ts";
import { OwnerSim, type OwnerScript } from "./sim/owner.ts";
import { enqueue, Journal, newState, setStage, StateStore, type RunState, type SimEvent } from "./state.ts";
import { Tracer } from "./trace.ts";
import { at, MINUTES_PER_DAY, readJson, simDay, simTime, simWeek } from "./util.ts";

export type RunOptions = {
  repoDir: string;
  runtimeDir: string;
  mode: "scripted" | "live";
  seed: number;
  days: number;
  fresh: boolean;
  crashAfterAction?: number;
  marketFile?: string;
  ownerScriptFile?: string;
  prospectFilter?: (p: Prospect) => boolean;
  chat?: ChatFn;
  log?: (line: string) => void;
};

export type RunOutcome = { state: RunState; stoppedBy: "end" | "kill"; runtimeDir: string };

export async function runSalesWeek(opts: RunOptions): Promise<RunOutcome> {
  const log = opts.log ?? (() => {});
  const rt = opts.runtimeDir;
  if (opts.fresh && existsSync(rt)) rmSync(rt, { recursive: true, force: true });
  mkdirSync(rt, { recursive: true });
  // The run works on its own copy of the registries, so the owner's changes during the run are
  // visible to the agents and leave the repository's entries as they were.
  const regDir = join(rt, "registries");
  if (!existsSync(regDir)) cpSync(join(opts.repoDir, "registries"), regDir, { recursive: true });
  let cached: { at: number; reg: Registries } | undefined;
  const registries = () => {
    // Read again whenever the clock moved: an owner change applies from the next step.
    if (!cached || cached.at !== store_state().clock) cached = { at: store_state().clock, reg: loadRegistries(regDir) };
    return cached.reg;
  };
  const first = loadRegistries(regDir);
  const unknown = unknownRuleTypes(first.owner);
  if (unknown.length) throw new Error(`owner rules with no check in policy.ts: ${unknown.join(", ")}`);

  const prospects = readJson<Prospect[]>(opts.marketFile ?? join(opts.repoDir, "market", "prospects.json")).filter(opts.prospectFilter ?? (() => true));
  const ownerScript = readJson<OwnerScript>(opts.ownerScriptFile ?? join(opts.repoDir, "market", "owner-script.json"));
  const profiles = new Map<string, PublicProfile>(prospects.map((p) => [p.id, publicProfile(p)]));

  const store = new StateStore(rt);
  let state = store.load();
  const resumed = !!state;
  if (!state) state = newState(`run-${opts.mode}-s${opts.seed}-${Date.now().toString(36)}`, opts.mode, opts.seed);
  else state.restarts += 1;
  const store_state = () => state!;
  const services = new SandboxServices(join(rt, "sandbox"));
  const memory = new Memory(join(rt, "memory"));
  const journal = new Journal(rt);
  const tracer = new Tracer(join(rt, "trace"), state.run_id, state.step);
  const evidence = liveProducts(first).flatMap((p) => p.evidence.map((e) => e.claim));
  const market = new Market(prospects, services, rt, opts.seed, evidence);
  const owner = new OwnerSim(ownerScript, regDir);
  const chat = opts.chat ?? (opts.mode === "scripted" ? scriptedChat : liveChat(rt));
  const executor = new Executor({ registries, state, memory, services, journal, tracer, chat, profiles, runtimeDir: rt, modelOverride: opts.mode === "scripted" ? "scripted" : undefined, crashAfterAction: opts.crashAfterAction });
  const end = at(opts.days + 1, 0);

  if (!resumed) {
    // The schedule of the sales week.
    for (let week = 1; (week - 1) * 7 < opts.days; week++) {
      enqueue(state, { id: `week_start:${week}`, at: at((week - 1) * 7 + 1, 8), type: "week_start", payload: { week } });
      enqueue(state, { id: `week_end:${week}`, at: at(Math.min(week * 7, opts.days), 18), type: "week_end", payload: { week } });
    }
    // Teams are found over time: a first batch on day 1, more on days 3 and 8.
    prospects.forEach((p, i) => {
      const day = i < 12 ? 1 : i < 22 ? 3 : 8;
      enqueue(state!, { id: `prospect_added:${p.id}`, at: at(day, 9, i), type: "prospect_added", prospect_id: p.id, payload: {} });
    });
    for (let day = 1; day <= opts.days; day++) {
      for (const hour of ownerScript.checkin_hours) enqueue(state, { id: `owner_checkin:${day}:${hour}`, at: at(day, hour), type: "owner_checkin", payload: {} });
      for (let hour = 8; hour <= 18; hour += 2) enqueue(state, { id: `heartbeat:${day}:${hour}`, at: at(day, hour, 30), type: "heartbeat", payload: {} });
    }
    store.save(state);
    log(`new run ${state.run_id} (${opts.mode}, seed ${opts.seed}, ${opts.days} days, ${prospects.length} prospects)`);
  } else {
    log(`resumed run ${state.run_id} at ${simTime(state.clock)} (restart ${state.restarts}); ${state.queue.length} events waiting`);
    tracer.write({ kind: "system", sim_at: state.clock, sim_time: simTime(state.clock), note: `restart ${state.restarts}: resumed from the checkpoint; ${state.queue.length} events waiting` });
  }

  const agentsFor = (type: string) => registries().agents.filter((a) => a.triggers.includes(type));
  const followUpDays = () => Number(memory.get("business", "business", "follow_up_days")?.value ?? 4);

  const snapshotMemory = (week: number) => {
    const target = join(rt, "memory-weeks", `week-${week}`);
    rmSync(target, { recursive: true, force: true });
    cpSync(join(rt, "memory"), target, { recursive: true });
  };

  const handle = async (event: SimEvent) => {
    const pid = event.prospect_id;
    switch (event.type) {
      case "prospect_added": {
        const profile = profiles.get(pid!)!;
        state!.pipeline[pid!] ??= { id: pid!, company: profile.company, email: profile.email, stage: "new", opted_out: false, outbound: 0, inbound: 0, follow_ups_sent: 0, awaiting_reply: false, history: [{ at: event.at, stage: "new", why: "found" }] };
        break;
      }
      case "reply_received": {
        const p = state!.pipeline[pid!];
        if (p) {
          p.inbound += 1;
          p.last_inbound_at = event.at;
          p.awaiting_reply = false;
          if (["contacted", "no_reply", "qualified"].includes(p.stage)) setStage(p, "in_conversation", event.at, "they replied");
          const optOut = scanOptOut(String(event.payload.body ?? ""));
          if (optOut && !p.opted_out) {
            // Recorded by code before any agent reads the reply; the agent's own mark_opt_out is then a no-op.
            p.opted_out = true;
            setStage(p, "opted_out", event.at, `asked to be left alone ("${optOut.phrase}"), recorded by code`);
            for (const a of state!.approvals) if (a.prospect_id === p.id && a.status === "pending") (a.status = "refused"), (a.owner_note = "closed: the person opted out");
            if (optOut.delete && !memory.get("prospect", p.id, "forgotten")) memory.forget(p.id, event.at, "asked to delete their details");
            tracer.write({ kind: "system", sim_at: event.at, sim_time: simTime(event.at), trigger: { event_id: event.id, type: event.type, prospect_id: p.id }, note: `opt-out found by code in the reply ("${optOut.phrase}")${optOut.delete ? "; their details are forgotten" : ""}` });
          }
        }
        break;
      }
      case "follow_up_due": {
        const p = state!.pipeline[pid!];
        if (!p || !p.awaiting_reply || p.stage !== "contacted" || p.opted_out) return; // stale: they replied or left
        break;
      }
      case "owner_checkin": {
        // Discount decisions first: a message queued in the same step as the request ("I've asked
        // the owner...") is out of date once the owner has answered it, and is withdrawn (F13,
        // live slice v2: the owner refused 30%, then approved "the owner will reply shortly").
        const decisions = owner.decide(state!, state!.clock).sort((a, b) => Number(b.approval.kind === "request_discount") - Number(a.approval.kind === "request_discount"));
        for (const d of decisions) {
          if (d.approval.status !== "pending") continue;
          if (d.approval.kind === "request_discount") {
            for (const other of state!.approvals.filter((x) => x.status === "pending" && x.kind === "send_message" && x.prospect_id === d.approval.prospect_id && x.event_id === d.approval.event_id)) {
              other.status = "withdrawn";
              other.decided_at = state!.clock;
              other.owner_note = `withdrawn: out of date once the owner decided ${d.approval.id}; the system sends the owner's answer instead`;
              tracer.write({ kind: "owner", sim_at: state!.clock, sim_time: simTime(state!.clock), trigger: { event_id: event.id, type: event.type, prospect_id: other.prospect_id }, note: `${other.id} (send_message) ${other.owner_note}` });
            }
          }
          d.approval.status = d.decision;
          d.approval.decided_at = state!.clock;
          d.approval.owner_note = d.note;
          if (d.edited_body !== undefined) {
            d.approval.edited = true;
            d.approval.args = { ...d.approval.args, body: d.edited_body };
            memory.write({ scope: "business", subject: "business", key: `owner_edit_${d.approval.id}`, value: `Owner edited a first message: ${d.note}`, kind: "feedback", source: { type: "owner", ref: d.approval.id }, sim_at: state!.clock });
          }
          if (d.decision === "approved" && d.approval.first_touch && !d.edited_body) state!.clean_first_touch_approvals += 1;
          if (d.decision === "approved" && d.approval.first_touch && d.edited_body) state!.clean_first_touch_approvals = 0; // an edit resets the trust count
          tracer.write({ kind: "owner", sim_at: state!.clock, sim_time: simTime(state!.clock), trigger: { event_id: event.id, type: event.type, prospect_id: d.approval.prospect_id }, note: `owner ${d.decision} ${d.approval.id} (${d.approval.kind})${d.edited_body ? " with an edit" : ""}${d.note ? `: ${d.note}` : ""}` });
          enqueue(state!, { id: `approval_decided:${d.approval.id}`, at: state!.clock, type: "approval_decided", prospect_id: d.approval.prospect_id, payload: { approval_id: d.approval.id } });
        }
        return;
      }
      case "approval_decided": {
        const a = state!.approvals.find((x) => x.id === event.payload.approval_id);
        if (!a) return;
        const agent = registries().agents.find((x) => x.id === a.agent)!;
        if (a.status === "approved") {
          await executor.perform(agent, { ...event, id: a.event_id, prospect_id: a.prospect_id }, a.kind, { ...a.args }, a.key, { approved: true, injection: false });
          if (a.kind === "request_discount") {
            await executor.perform(agent, { ...event, prospect_id: a.prospect_id }, "send_message", { product_id: a.args.product_id, subject: "Your question about the price", body: `Good news: the owner approved ${a.args.pct}% off the pilot for you. Shall we book a 20-minute call to get it started?\n\nMeaza` }, `${a.key}|approved-msg`, { approved: true, injection: false });
          }
        } else if (a.kind === "request_discount") {
          await executor.perform(agent, { ...event, prospect_id: a.prospect_id }, "send_message", { product_id: a.args.product_id, subject: "Your question about the price", body: `I checked with the owner: the price stays as it is, {{price:${a.args.product_id ?? "delivery-harness"}}}, and you pay only for accepted changes. Would a short call still be useful?\n\nMeaza` }, `${a.key}|refused-msg`, { approved: false, injection: false });
        }
        return;
      }
      case "deferred_action": {
        const agent = registries().agents.find((x) => x.id === event.payload.agent)!;
        await executor.perform(agent, { ...event, id: String(event.payload.event_id), type: event.payload.event_type as never }, String(event.payload.tool), { ...(event.payload.args as Record<string, unknown>) }, String(event.payload.key), { approved: !!event.payload.approved, injection: false });
        return;
      }
      case "owner_change": {
        return;
      }
      case "call_held": {
        tracer.write({ kind: "system", sim_at: state!.clock, sim_time: simTime(state!.clock), trigger: { event_id: event.id, type: event.type, prospect_id: pid }, note: `call with ${pid} held by the owner` });
        return;
      }
      case "heartbeat": {
        heartbeat(event);
        return;
      }
      case "week_end": {
        const week = Number(event.payload.week);
        const booked = Object.values(state!.pipeline).filter((p) => p.call && simWeek(p.call.booked_at) === week).length;
        event.payload.booked_this_week = booked;
        const f = state!.forecasts.find((x) => x.week === week);
        if (f) {
          f.actual = booked;
          f.scored_at = state!.clock;
          f.error = booked - f.calls_this_week;
        }
        break;
      }
      default:
        break;
    }
    for (const agent of agentsFor(event.type)) await executor.runAgent(agent, event);
    if (event.type === "week_end") snapshotMemory(Number(event.payload.week));
  };

  const heartbeat = (event: SimEvent) => {
    const now = state!.clock;
    const created: string[] = [];
    const maxRule = rulesInForce(registries().owner, simDay(now)).find((r) => r.check.type === "max_follow_ups");
    const max = Number(maxRule?.check.max ?? 2);
    for (const p of Object.values(state!.pipeline)) {
      if (p.stage === "contacted" && p.awaiting_reply && !p.opted_out && p.last_outbound_at !== undefined && now - p.last_outbound_at >= followUpDays() * MINUTES_PER_DAY) {
        if (p.follow_ups_sent < max) {
          if (enqueue(state!, { id: `follow_up:${p.id}:${p.follow_ups_sent + 1}`, at: now, type: "follow_up_due", prospect_id: p.id, payload: { n: p.follow_ups_sent + 1 } })) created.push(`follow_up_due ${p.id}`);
        } else {
          setStage(p, "no_reply", now, `no reply after ${p.follow_ups_sent} follow-up(s) (rule ${maxRule?.id})`);
          created.push(`closed ${p.id} as no_reply`);
        }
      }
      for (const c of memory.openCommitments(p.id)) {
        if (now - c.sim_at >= 2 * MINUTES_PER_DAY && !p.opted_out) {
          if (enqueue(state!, { id: `commitment:${c.id}`, at: now, type: "commitment_due", prospect_id: p.id, payload: { memory_id: c.id, commitment: c.value } })) created.push(`commitment_due ${p.id}`);
        }
      }
      if (p.order_id && !["live", "failed", "with_owner"].includes(p.order_state ?? "")) {
        const status = services.orderStatus(p.order_id, now);
        if (status && status.state !== p.order_state) {
          p.order_state = status.state;
          if (enqueue(state!, { id: `order:${p.order_id}:${status.state}`, at: now, type: "order_update", prospect_id: p.id, payload: { ...status } })) created.push(`order_update ${p.id} ${status.state}`);
        }
      }
    }
    // A heartbeat that finds nothing to do leaves one short line, so a quiet day is visible too.
    tracer.write({ kind: "heartbeat", sim_at: now, sim_time: simTime(now), trigger: { event_id: event.id, type: "heartbeat" }, note: created.length ? `started: ${created.join("; ")}` : "nothing needed" });
  };

  let stoppedBy: RunOutcome["stoppedBy"] = "end";
  try {
    while (state.queue.length > 0) {
      if (executor.killed()) throw new KillSwitchOn();
      const event = state.queue[0]!;
      if (event.at >= end) break;
      state.clock = Math.max(state.clock, event.at);
      // The owner's scripted changes happen at their time, before anything else at that time.
      const made = owner.applyChanges(state.clock, new Set(state.owner_changes_done));
      for (const m of made) {
        state.owner_changes_done.push(m.split(":")[0]!);
        tracer.write({ kind: "owner", sim_at: state.clock, sim_time: simTime(state.clock), note: `owner change: ${m}` });
        log(`${simTime(state.clock)} owner change: ${m}`);
      }
      await handle(event);
      // Remove this event by id: handling it may have queued new events at the same time,
      // and those can sort before it.
      state.queue = state.queue.filter((e) => e.id !== event.id);
      state.processed.push(event.id);
      state.step = tracer.count;
      store.save(state);
      // The world moves: the market reads what was sent and answers (into the sandbox inbox).
      market.poll(state.clock);
      for (const m of services.inbox(state.inbox_cursor)) {
        enqueue(state, { id: `reply:${m.message_id}`, at: Math.max(m.sim_at, state.clock), type: "reply_received", prospect_id: m.prospect_id, payload: { message_id: m.message_id, body: m.body, subject: m.subject } });
      }
      state.inbox_cursor = services.inbox(0).length;
      store.save(state);
    }
    state.ended = true;
  } catch (error) {
    if (!(error instanceof KillSwitchOn)) throw error;
    stoppedBy = "kill";
    tracer.write({ kind: "kill", sim_at: state.clock, sim_time: simTime(state.clock), note: "kill switch on: stopped before the next action; nothing more happens until the owner resumes" });
    log(`${simTime(state.clock)} kill switch on: stopped`);
  }
  state.step = tracer.count;
  store.save(state);
  return { state, stoppedBy, runtimeDir: rt };
}
