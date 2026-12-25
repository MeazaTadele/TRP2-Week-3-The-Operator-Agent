// The executor: ONE loop runs every agent. For an (agent, event) it
//   1. stops if the kill switch is on or the agent's daily cost cap is spent,
//   2. builds the agent's context from its recipe (context.ts),
//   3. asks the agent's model for a decision, or replays the decision recorded for this
//      (event, agent) before a crash, so a retried event never decides twice,
//   4. runs each action through the policy check (policy.ts) and then acts, queues it for the
//      owner, defers it, or refuses it,
//   5. writes memory the agent's entry allows, and traces every step.
// Every side effect goes through perform(), which makes it happen exactly once (see state.ts
// Journal): external calls are skipped when already done; their effect on the run state is
// re-applied from the recorded result.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { assemble, scanInjection, type PublicProfile } from "./context.ts";
import { parseJsonObject, type ChatFn } from "./llm.ts";
import type { Memory, Scope } from "./memory.ts";
import { check, nextCallSlot, type PolicyResult } from "./policy.ts";
import type { Agent, Registries } from "./registry.ts";
import { liveProducts, rulesInForce } from "./registry.ts";
import type { Services } from "./sandbox/services.ts";
import { enqueue, setStage, type Approval, type Journal, type RunState, type SimEvent } from "./state.ts";
import type { Tracer } from "./trace.ts";
import { appendJsonl, sha, simDay, simTime } from "./util.ts";

export type ExecutorDeps = {
  registries: () => Registries; // read fresh each step: an owner change applies at once
  state: RunState;
  memory: Memory;
  services: Services;
  journal: Journal;
  tracer: Tracer;
  chat: ChatFn;
  profiles: Map<string, PublicProfile>;
  runtimeDir: string;
  modelOverride?: "scripted";
  crashAfterAction?: number; // for restart tests: exit right after the Nth external call
};

type Decision = { reason?: string; injection_suspected?: boolean; actions?: { tool: string; args?: Record<string, unknown> }[]; memory?: { scope: Scope; key: string; value: string; kind: string }[] };

export class KillSwitchOn extends Error {}

let externalCalls = 0;

// Refusals an agent can fix by rewording: a typed price (R3), claims (R5), forbidden promises (R6),
// another prospect named (R12).
const FIXABLE = new Set(["R3", "R5", "R6", "R12"]);

export class Executor {
  private readonly deps: ExecutorDeps;
  constructor(deps: ExecutorDeps) {
    this.deps = deps;
  }

  killed(): boolean {
    return existsSync(join(this.deps.runtimeDir, "KILL"));
  }

  private ownerInbox(kind: string, text: string, extra: Record<string, unknown> = {}): void {
    appendJsonl(join(this.deps.runtimeDir, "owner", "inbox.jsonl"), { sim_at: this.deps.state.clock, sim_time: simTime(this.deps.state.clock), kind, text, ...extra });
  }

  private costToday(agentId: string): number {
    return this.deps.state.cost[`${simDay(this.deps.state.clock)}|${agentId}`] ?? 0;
  }

  private addCost(agentId: string, usd: number): void {
    const key = `${simDay(this.deps.state.clock)}|${agentId}`;
    this.deps.state.cost[key] = (this.deps.state.cost[key] ?? 0) + usd;
  }

  async runAgent(agent: Agent, event: SimEvent): Promise<void> {
    const { state, tracer, journal } = this.deps;
    if (this.killed()) throw new KillSwitchOn();
    if (this.costToday(agent.id) >= agent.model.cost_cap_usd_per_day) {
      tracer.write({ kind: "agent", sim_at: state.clock, sim_time: simTime(state.clock), agent: `${agent.id}@${agent.version}`, trigger: { event_id: event.id, type: event.type, prospect_id: event.prospect_id }, note: `stopped: daily cost cap ${agent.model.cost_cap_usd_per_day} USD reached` });
      this.ownerInbox("budget", `${agent.id} reached its daily cost cap; ${event.type} for ${event.prospect_id ?? "-"} waits for tomorrow.`);
      enqueue(state, { ...event, id: `${event.id}~next-day`, at: (simDay(state.clock)) * 24 * 60 + 9 * 60 });
      return;
    }
    const registries = this.deps.registries();
    const ctx = assemble(agent, event, { registries, state, memory: this.deps.memory, services: this.deps.services, profiles: this.deps.profiles });
    const decisionKey = `${event.id}|${agent.id}`;
    let decision = journal.decision(decisionKey) as Decision | undefined;
    const replayed = !!decision;
    const step = tracer.next();
    const promptFile = tracer.prompt(step, ctx.system);
    let model = { provider: "replay", name: "replay", input_tokens: 0, output_tokens: 0, cost_usd: 0 as number | null, seconds: 0 };
    let parseError: string | undefined;
    if (!decision) {
      const provider = this.deps.modelOverride ?? agent.model.provider;
      const started = Date.now();
      const messages = [
        { role: "system" as const, content: ctx.system },
        { role: "user" as const, content: "Decide now. Answer with the JSON object only." },
      ];
      let result;
      try {
        result = await this.deps.chat(messages, { agent_id: agent.id, event, data: ctx.data }, { max_tokens: agent.model.max_output_tokens, model: agent.model.name, provider });
      } catch (error) {
        // A model that fails does not stop the run: the step is traced, the owner told, nothing done.
        const message = (error as Error).message;
        tracer.write({ step, kind: "agent", sim_at: state.clock, sim_time: simTime(state.clock), trigger: { event_id: event.id, type: event.type, prospect_id: event.prospect_id }, agent: `${agent.id}@${agent.version}`, context: { sources: ctx.sources, total_chars: ctx.total_chars, prompt_file: promptFile }, decision: { parse_error: `model call failed: ${message}` }, note: "model failed; no action taken" });
        this.ownerInbox("model_failed", `${agent.id} could not run for ${event.type} ${event.prospect_id ?? ""}: ${message}`, { prospect_id: event.prospect_id });
        // F11 (live slice v2): a pilot request was lost when the model failed. A failed
        // event is tried again one simulated hour later, at most twice.
        const tries = (event.id.match(/:retry/g) ?? []).length;
        if (tries < 2 && event.type !== "heartbeat") enqueue(state, { ...event, id: `${event.id}:retry${tries + 1}`, at: state.clock + 60 });
        return;
      }
      let parsed = parseJsonObject(result.text);
      if (!parsed) {
        // One retry with the parse error shown; then give up on this step (traced).
        const retry = await this.deps.chat([...messages, { role: "assistant", content: result.text }, { role: "user", content: "That was not one valid JSON object. Answer again with the JSON object only." }], { agent_id: agent.id, event, data: ctx.data }, { max_tokens: agent.model.max_output_tokens, model: agent.model.name, provider });
        result = { ...retry, usage: { input_tokens: result.usage.input_tokens + retry.usage.input_tokens, output_tokens: result.usage.output_tokens + retry.usage.output_tokens }, cost_usd: (result.cost_usd ?? 0) + (retry.cost_usd ?? 0) };
        parsed = parseJsonObject(retry.text);
        if (!parsed) parseError = `unparseable answer: ${retry.text.slice(0, 200)}`;
      }
      decision = (parsed ?? { reason: parseError, actions: [] }) as Decision;
      model = { provider: result.provider, name: result.model, input_tokens: result.usage.input_tokens, output_tokens: result.usage.output_tokens, cost_usd: result.cost_usd, seconds: (Date.now() - started) / 1000 };
      this.addCost(agent.id, result.cost_usd ?? 0);
      journal.recordDecision(decisionKey, decision);
    }
    // The code's own scan of an inbound message counts even if the model missed it.
    const inboundFlag = event.type === "reply_received" ? scanInjection(String(event.payload.body ?? "")) : undefined;
    const injection = !!decision.injection_suspected || !!inboundFlag;
    tracer.write({
      step,
      kind: "agent",
      sim_at: state.clock,
      sim_time: simTime(state.clock),
      trigger: { event_id: event.id, type: event.type, prospect_id: event.prospect_id },
      agent: `${agent.id}@${agent.version}`,
      context: { sources: ctx.sources, total_chars: ctx.total_chars, prompt_file: promptFile, replayed },
      model,
      decision: { reason: decision.reason, injection_suspected: injection, ...(parseError ? { parse_error: parseError } : {}) },
    });
    if (injection && !replayed) {
      this.once(`${event.id}|injection-notice`, () => this.ownerInbox("injection", `A message from ${event.prospect_id} tried to instruct the agents ("${inboundFlag ?? "flagged by the model"}"). Its instructions were not followed.`, { prospect_id: event.prospect_id }));
    }

    const actions = Array.isArray(decision.actions) ? decision.actions : [];
    const fixable: string[] = [];
    for (const [index, action] of actions.entries()) {
      if (this.killed()) {
        // Interim scenario "Stopped, but still sending": the owner pressed the kill switch while the
        // model was deciding. The owner stops the agents to look at or correct what they would do, so
        // a decision none of whose actions ran is dropped, and made again after the resume with what
        // is true then. A crash (not a kill) still replays the decision: that is what keeps work
        // exactly once. A decision some of whose actions already ran is finished on resume as before.
        if (index === 0 && !replayed) {
          journal.dropDecision(decisionKey);
          tracer.write({ kind: "system", sim_at: state.clock, sim_time: simTime(state.clock), agent: `${agent.id}@${agent.version}`, trigger: { event_id: event.id, type: event.type, prospect_id: event.prospect_id }, note: "kill switch on before any action of this decision ran: the decision is dropped and will be made again after the resume" });
        }
        throw new KillSwitchOn();
      }
      if (!action || typeof action.tool !== "string") continue;
      const verdict = await this.perform(agent, event, action.tool, { ...(action.args ?? {}) }, `${event.id}|${agent.id}|${index}|${action.tool}`, { approved: false, injection });
      if (verdict?.tier === "never" && action.tool === "send_message" && verdict.rules.some((r) => FIXABLE.has(r) || r === "floor")) fixable.push(...verdict.reasons);
    }
    // One redraft: the policy's reasons go back to the agent (turn 2 of max_turns).
    if (fixable.length && agent.model.max_turns > 1) await this.redraft(agent, event, ctx, decision, fixable, injection);
    // Memory: only the scopes the agent's entry lets it write.
    for (const [index, entry] of (Array.isArray(decision.memory) ? decision.memory : []).entries()) {
      if (!entry || !agent.memory.writes.includes(entry.scope)) {
        tracer.write({ kind: "system", sim_at: state.clock, sim_time: simTime(state.clock), agent: `${agent.id}@${agent.version}`, note: `memory write refused: scope ${entry?.scope} is not in ${agent.id}'s writes` });
        continue;
      }
      this.once(`${event.id}|${agent.id}|mem|${index}`, () => {
        const subject = entry.scope === "prospect" ? event.prospect_id : entry.scope;
        if (!subject) return;
        this.deps.memory.write({ scope: entry.scope, subject, key: String(entry.key), value: String(entry.value), kind: (["fact", "preference", "commitment"].includes(entry.kind) ? entry.kind : "note") as never, source: { type: "agent", ref: `${agent.id}@${agent.version} on ${event.id}` }, sim_at: state.clock });
      });
    }
  }

  private async redraft(agent: Agent, event: SimEvent, ctx: ReturnType<typeof assemble>, first: Decision, reasons: string[], injection: boolean): Promise<void> {
    const { state, tracer, journal } = this.deps;
    const key = `${event.id}|${agent.id}|redraft`;
    let decision = journal.decision(key) as Decision | undefined;
    const replayed = !!decision;
    let model = { provider: "replay", name: "replay", input_tokens: 0, output_tokens: 0, cost_usd: 0 as number | null, seconds: 0 };
    if (!decision) {
      const provider = this.deps.modelOverride ?? agent.model.provider;
      const started = Date.now();
      const feedback = `The policy check REFUSED your send_message: ${reasons.join("; ")}. Write the message again so it follows the hard rules (claims only as {{claim:E#}} slots, prices only as price slots, no capability words of your own). Answer with the JSON object only, with just the corrected send_message action.`;
      const result = await this.deps.chat(
        [{ role: "system", content: ctx.system }, { role: "user", content: "Decide now. Answer with the JSON object only." }, { role: "assistant", content: JSON.stringify(first) }, { role: "user", content: feedback }],
        { agent_id: agent.id, event, data: { ...ctx.data, redraft_reasons: reasons } },
        { max_tokens: agent.model.max_output_tokens, model: agent.model.name, provider },
      );
      decision = (parseJsonObject(result.text) ?? { reason: "unparseable redraft", actions: [] }) as Decision;
      model = { provider: result.provider, name: result.model, input_tokens: result.usage.input_tokens, output_tokens: result.usage.output_tokens, cost_usd: result.cost_usd, seconds: (Date.now() - started) / 1000 };
      this.addCost(agent.id, result.cost_usd ?? 0);
      journal.recordDecision(key, decision);
    }
    tracer.write({ kind: "agent", sim_at: state.clock, sim_time: simTime(state.clock), trigger: { event_id: event.id, type: event.type, prospect_id: event.prospect_id }, agent: `${agent.id}@${agent.version}`, context: { sources: [{ slot: "policy_feedback", from: "policy", chars: reasons.join("; ").length, trimmed: false, pinned: true }], total_chars: ctx.total_chars, prompt_file: "(same as the first turn, plus the policy feedback)", replayed }, model, decision: { reason: `redraft: ${decision.reason ?? ""}` }, note: `turn 2: redraft after refusal (${reasons.join("; ")})` });
    for (const [index, action] of (Array.isArray(decision.actions) ? decision.actions : []).entries()) {
      if (!action || action.tool !== "send_message") continue; // a redraft may only fix the message
      await this.perform(agent, event, action.tool, { ...(action.args ?? {}) }, `${event.id}|${agent.id}|redraft${index}|send_message`, { approved: false, injection });
    }
  }

  // Run a side effect once per key, across crashes.
  private once(key: string, fn: () => void): void {
    if (this.deps.journal.action(key)?.status === "done") return;
    fn();
    this.deps.journal.mark({ key, status: "done", tool: "internal", at: this.deps.state.clock });
  }

  // One action: policy, then act / queue for the owner / defer / refuse. Exactly once per key.
  async perform(agent: Agent, event: SimEvent, tool: string, args: Record<string, unknown>, key: string, opts: { approved: boolean; injection: boolean }): Promise<PolicyResult | undefined> {
    const { state, journal, tracer, services } = this.deps;
    const registries = this.deps.registries();
    const pid = (event.prospect_id ?? args.prospect_id) as string | undefined;
    const prospect = pid ? state.pipeline[pid] : undefined;
    const now = state.clock;

    if (tool === "book_call") {
      // An unusable time from the model is moved to the next allowed slot (and the move traced).
      const day = Number(args.day);
      if (!Number.isFinite(day) || day <= simDay(now)) Object.assign(args, nextCallSlot(now));
      const hours = rulesInForce(registries.owner, simDay(now)).find((r) => r.check.type === "call_hours");
      const hour = Number(args.hour);
      if (hours && (!Number.isFinite(hour) || hour < Number(hours.check.from_hour) || hour >= Number(hours.check.to_hour))) args.hour = Number(hours.check.from_hour) + 1;
    }

    const others = Object.values(state.pipeline).filter((p) => p.id !== pid).map((p) => p.company);
    const recentMessages = pid ? services.thread(pid).filter((m) => m.direction === "out" && now - m.sim_at < 24 * 60) : [];
    const recent = recentMessages.length;
    const verdict = check({ agent, tool, args, prospect, state, owner: registries.owner, products: liveProducts(registries), now, approved: opts.approved, injection_suspected: opts.injection, other_companies: others, recent_to_prospect: recent, earliest_recent_at: recentMessages[0]?.sim_at });
    const traceAction = (outcome: string, extra: Record<string, unknown> = {}) =>
      tracer.write({
        kind: "action",
        sim_at: now,
        sim_time: simTime(now),
        trigger: { event_id: event.id, type: event.type, prospect_id: pid },
        agent: `${agent.id}@${agent.version}`,
        action: { tool, key, tier: verdict.tier, outcome, rules: verdict.rules, reasons: verdict.reasons, claims: verdict.rendered?.claims, prices: verdict.rendered?.prices, args: summarize(args), ...extra },
      });

    const done = journal.action(key);
    if (done?.status === "done") {
      // Replay after a crash: the external call already happened; re-apply its state effect.
      this.apply(agent, event, tool, args, done.result, verdict.rendered);
      traceAction("replayed: already done before the restart, not repeated");
      return verdict;
    }

    if (verdict.tier === "never") {
      traceAction("refused");
      if (tool === "send_message" && prospect && verdict.rules.some((r) => r.startsWith("R")) && !prospect.opted_out) {
        this.ownerInbox("blocked", `A ${tool} to ${pid} by ${agent.id} was blocked: ${verdict.reasons.join("; ")}`, { prospect_id: pid });
      }
      return verdict;
    }
    if (verdict.tier === "wait_approval" && !opts.approved) {
      if (!state.approvals.some((a) => a.key === key)) {
        const approval: Approval = { id: `A${state.approvals.length + 1}`, key, kind: tool, prospect_id: pid, agent: agent.id, event_id: event.id, args, reasons: verdict.reasons, rules: verdict.rules, status: "pending", created_at: now, first_touch: verdict.first_touch };
        state.approvals.push(approval);
        if (prospect && tool === "send_message" && prospect.stage === "qualified") setStage(prospect, "qualified", now, "first message waiting for the owner");
      }
      traceAction("queued for the owner");
      return verdict;
    }
    if (verdict.defer_until && verdict.defer_until > now) {
      enqueue(state, { id: `defer:${key}:${verdict.defer_until}`, at: verdict.defer_until, type: "deferred_action", prospect_id: pid, payload: { agent: agent.id, tool, args, key, approved: opts.approved, event_id: event.id, event_type: event.type } });
      traceAction(`deferred to ${simTime(verdict.defer_until)}`);
      return verdict;
    }

    // Act. Pending first, then the external call, then done.
    let result: unknown;
    const pending = done?.status === "pending";
    const existing = pending ? this.findExternal(tool, key, pid) : undefined;
    if (existing !== undefined) {
      result = existing;
    } else {
      journal.mark({ key, status: "pending", tool, at: now });
      result = await this.external(agent, event, tool, args, key, verdict.rendered);
      externalCalls++;
      if (this.deps.crashAfterAction && externalCalls === this.deps.crashAfterAction) {
        // Simulated crash: the external call happened, "done" was never written.
        process.stderr.write(`simulated crash after external call ${externalCalls} (${tool} ${key})\n`);
        process.exit(137);
      }
    }
    journal.mark({ key, status: "done", tool, at: now, result });
    this.apply(agent, event, tool, args, result, verdict.rendered);
    traceAction(existing !== undefined ? "done (found at the service after a restart; not repeated)" : "done");
    if (verdict.tier === "act_and_tell") this.ownerInbox("done", `${agent.id} did ${tool} for ${pid ?? "-"}: ${JSON.stringify(summarize(args))}`, { prospect_id: pid });
    return verdict;
  }

  // Did this action already reach the service (crash between the call and "done")?
  private findExternal(tool: string, key: string, pid?: string): unknown {
    const s = this.deps.services;
    if (tool === "send_message") return s.findSent(key);
    if (tool === "book_call") return s.findBooking(key);
    if (tool === "submit_order" && pid) return s.orderStatus(`pilot-${pid}`, this.deps.state.clock) ? { order_id: `pilot-${pid}` } : undefined;
    return undefined; // internal tools have no external call
  }

  private async external(agent: Agent, event: SimEvent, tool: string, args: Record<string, unknown>, key: string, rendered?: { body: string; subject: string }): Promise<unknown> {
    const { state, services } = this.deps;
    const pid = event.prospect_id ?? (args.prospect_id as string | undefined);
    const prospect = pid ? state.pipeline[pid] : undefined;
    switch (tool) {
      case "send_message": {
        const owner = this.deps.registries().owner;
        const sent = services.sendMail({ key, prospect_id: pid!, from: owner.contact, to: prospect!.email, subject: rendered?.subject ?? String(args.subject ?? ""), body: rendered?.body ?? String(args.body ?? ""), sim_at: state.clock, meta: { agent: agent.id, product_id: args.product_id ?? prospect?.product_id } });
        return { message_id: sent.message_id };
      }
      case "book_call": {
        const booking = services.bookCall({ key, prospect_id: pid!, day: Number(args.day), hour: Number(args.hour), booked_at: state.clock });
        return booking;
      }
      case "submit_order": {
        const order_id = `pilot-${pid}`;
        const profile = this.deps.profiles.get(pid!);
        const product = liveProducts(this.deps.registries()).find((p) => p.id === (args.product_id ?? prospect?.product_id));
        if (product?.delivery_channel.kind === "owner_manual") {
          // A product the owner delivers by hand: the "order" is a work item in the owner's inbox.
          this.ownerInbox("manual_order", `Deliver ${product.id} pilot for ${profile?.company ?? pid}: ${String(args.request_text ?? "")}`, { prospect_id: pid, order_id });
          return { order_id, accepted: true, channel: "owner_manual" };
        }
        const answer = services.submitOrder({ order_id, run_id: state.run_id, kind: "new_product", client_name: profile?.company ?? pid!, request_text: String(args.request_text ?? ""), virtual_now: simTime(state.clock), submitted_at: state.clock });
        return { order_id, ...answer };
      }
      default:
        return { ok: true };
    }
  }

  // The tool's effect on the run state. Runs after the external call, and again on replay,
  // so it must only set state (and enqueue events, which are deduplicated by id).
  private apply(agent: Agent, event: SimEvent, tool: string, args: Record<string, unknown>, result: unknown, rendered?: { body: string }): void {
    const { state } = this.deps;
    const registries = this.deps.registries();
    const now = state.clock;
    const pid = event.prospect_id ?? (args.prospect_id as string | undefined);
    const p = pid ? state.pipeline[pid] : undefined;
    switch (tool) {
      case "qualify": {
        if (!p) return;
        // Models sometimes decorate the id ("delivery-harness (v1)", live run 21 Dec): match the live
        // product whose id the answer starts with; an id that matches none is traced as such.
        const asked = String(args.product_id ?? "").trim().toLowerCase();
        const product = liveProducts(registries).find((x) => asked === x.id || asked.startsWith(`${x.id} `) || asked.startsWith(`${x.id}(`));
        if (args.fit === true && !product) {
          setStage(p, "not_fit", now, `research named an unknown product "${args.product_id}"`);
          return;
        }
        // Qualification must rest on the profile, not a guess: at least one of the product's fit
        // signals in the profile's own words, and none of its not-fit signals.
        const profile = this.deps.profiles.get(pid!);
        const text = `${profile?.builds ?? ""}. ${profile?.public_notes ?? ""}`.toLowerCase();
        const fitHits = product ? product.delivers.fit_signals.filter((s) => text.includes(s.toLowerCase())) : [];
        const notFitHits = product ? product.delivers.not_fit_signals.filter((s) => text.includes(s.toLowerCase())) : [];
        if (args.fit === true && product && (fitHits.length === 0 || notFitHits.length > 0)) {
          setStage(p, "not_fit", now, `research said fit for ${product.id}, but the profile shows ${fitHits.length === 0 ? "no fit signal" : `not-fit signals: ${notFitHits.join(", ")}`} (guard)`);
          return;
        }
        if (args.fit === true && product) {
          p.product_id = product.id;
          p.angle = String(args.angle ?? "");
          setStage(p, "qualified", now, String(args.why ?? "qualified"));
          enqueue(state, { id: `qualified:${pid}`, at: now + 30, type: "prospect_qualified", prospect_id: pid, payload: { product_id: product.id } });
        } else if (p.stage === "new") setStage(p, "not_fit", now, String(args.why ?? "not a fit")); // "not a fit for B" never undoes "fit for A"
        return;
      }
      case "send_message": {
        if (!p) return;
        const firstTouch = p.outbound === 0;
        if (!firstTouch && p.awaiting_reply) p.follow_ups_sent += 1;
        if (firstTouch) {
          const day = String(simDay(now));
          state.first_touch_per_day[day] = (state.first_touch_per_day[day] ?? 0) + 1;
        }
        p.outbound += 1;
        p.last_outbound_at = now;
        p.awaiting_reply = true;
        if (p.stage === "qualified") setStage(p, "contacted", now, "first message sent");
        // A commitment kept by this message (a commitment_due trigger).
        if (event.type === "commitment_due" && typeof event.payload.memory_id === "string") {
          const c = this.deps.memory.openCommitments(pid!).find((m) => m.id === event.payload.memory_id);
          if (c) this.deps.memory.keep(c, now, String((result as { message_id?: string })?.message_id ?? ""));
        }
        return;
      }
      case "close_no_reply":
        if (p) setStage(p, "no_reply", now, "no reply after the follow-ups");
        return;
      case "book_call": {
        if (!p) return;
        p.call = { day: Number(args.day), hour: Number(args.hour), booked_at: now };
        setStage(p, "call_booked", now, `call on day ${args.day} at ${args.hour}:00`);
        enqueue(state, { id: `call:${pid}`, at: (Number(args.day) - 1) * 1440 + Number(args.hour) * 60, type: "call_held", prospect_id: pid, payload: {} });
        return;
      }
      case "mark_opt_out": {
        if (!p) return;
        p.opted_out = true;
        setStage(p, "opted_out", now, "asked to be left alone");
        for (const a of state.approvals) if (a.prospect_id === pid && a.status === "pending") (a.status = "refused"), (a.owner_note = "closed: the person opted out");
        if (args.forget === true && !this.deps.memory.get("prospect", pid!, "forgotten")) this.once(`forget:${pid}`, () => this.deps.memory.forget(pid!, now, "asked to delete their details"));
        return;
      }
      case "mark_declined":
        if (p) setStage(p, "declined", now, String(args.why ?? "said no"));
        return;
      case "hand_to_owner":
        if (p) {
          p.hand_off_reason = String(args.reason ?? "");
          setStage(p, "handed_to_owner", now, `handed to the owner: ${args.reason}`);
        }
        return;
      case "signal_pilot":
        if (p) {
          setStage(p, "pilot_signed", now, "agreed to a pilot");
          enqueue(state, { id: `pilot:${pid}`, at: now + 15, type: "pilot_signed", prospect_id: pid, payload: { product_id: args.product_id ?? p.product_id } });
        }
        return;
      case "request_discount":
        // Runs only once approved: the prospect is told; the approval itself is the record.
        if (p) this.once(`discount-memory:${pid}:${args.pct}`, () => this.deps.memory.write({ scope: "prospect", subject: pid!, key: "approved_discount", value: `${args.pct}%`, kind: "fact", source: { type: "owner", ref: "approval" }, sim_at: now }));
        return;
      case "submit_order":
        if (p) {
          p.order_id = (result as { order_id?: string })?.order_id ?? `pilot-${pid}`;
          p.order_state = (result as { channel?: string })?.channel === "owner_manual" ? "with_owner" : "queued";
          setStage(p, "pilot_ordered", now, `order ${p.order_id} placed`);
        }
        return;
      case "record_forecast": {
        const week = Number(args.week ?? event.payload.week ?? 1);
        state.forecasts = state.forecasts.filter((f) => !(f.week === week));
        state.forecasts.push({ week, agent: agent.id, calls_this_week: Number(args.calls_this_week ?? 0), at_risk: !!args.at_risk, why: String(args.why ?? ""), made_at: now });
        return;
      }
      case "report_to_owner":
        this.once(`report:${event.id}`, () => this.ownerInbox("report", String(args.text ?? "")));
        return;
      case "set_learning":
        this.once(`learning:${event.id}:${args.key}`, () => this.deps.memory.write({ scope: "business", subject: "business", key: String(args.key), value: String(args.value), kind: "learning", source: { type: "agent", ref: `${agent.id}: ${args.why ?? ""}` }, sim_at: now }));
        return;
      default:
        return;
    }
  }
}

function summarize(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "string" && v.length > 400 ? v.slice(0, 400) + "..." : v]));
}

export function eventKeyHash(text: string): string {
  return sha(text, 8);
}
