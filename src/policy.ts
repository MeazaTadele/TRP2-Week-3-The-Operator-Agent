// The policy check that runs before every action. It gives the action a tier:
//   act            do it
//   act_and_tell   do it and tell the owner
//   wait_approval  put it in the owner's approvals queue
//   never          do not do it (the reason is traced)
// or defers it to a later time (weekend, daily cap). The tier is the strictest of: the tool's
// tier in the agent's entry, and every owner rule in force that applies. Rules come from the
// owner entry (registries/owner/*.json); each rule's "check.type" names a check below.
// A rule type with no check here is reported at load (unknownRuleTypes), never silently skipped.
import type { Agent, Owner, Product, Rule, Tier } from "./registry.ts";
import { rulesInForce, TIER_ORDER } from "./registry.ts";
import { freeText, render, type Rendered } from "./render.ts";
import type { ProspectRecord, RunState } from "./state.ts";
import { at, isSandboxAddress, isWeekend, MINUTES_PER_DAY, simDay } from "./util.ts";

export type PolicyInput = {
  agent: Agent;
  tool: string;
  args: Record<string, unknown>;
  prospect?: ProspectRecord;
  state: RunState;
  owner: Owner;
  products: Product[]; // live products
  now: number;
  approved: boolean; // the owner already approved this exact action
  injection_suspected: boolean;
  other_companies: string[];
  recent_to_prospect?: number; // messages sent to this prospect in the last 24 simulated hours
  earliest_recent_at?: number;
};

export type PolicyResult = {
  tier: Tier;
  defer_until?: number;
  reasons: string[];
  rules: string[];
  rendered?: Rendered & { subject: string };
  first_touch?: boolean;
};

const KNOWN_CHECKS = new Set([
  "never_contact_opted_out",
  "sandbox_only",
  "price_only_from_offer",
  "discount_needs_approval",
  "claims_need_evidence",
  "no_forbidden_promises",
  "first_touch_needs_approval",
  "max_follow_ups",
  "daily_first_touch_cap",
  "no_weekend_sends",
  "pilot_order_needs_approval",
  "no_other_prospect_names",
  "contact_only_qualified",
  "untrusted_inbound",
  "call_hours",
]);

export function unknownRuleTypes(owner: Owner): string[] {
  return owner.rules.filter((r) => !KNOWN_CHECKS.has(r.check.type)).map((r) => `${r.id}:${r.check.type}`);
}

function stricter(a: Tier, b: Tier): Tier {
  return TIER_ORDER.indexOf(a) >= TIER_ORDER.indexOf(b) ? a : b;
}

function applies(rule: Rule, agent: Agent, productId?: string): boolean {
  if (rule.scope.kind === "business") return true;
  if (rule.scope.kind === "agent") return rule.scope.ref === agent.id;
  return rule.scope.ref === productId;
}

const MONEY = /(\$|€|£)\s?\d|\b\d[\d,.]*\s?(usd|dollars|eur|euros)\b/i;
const DISCOUNT = /\bdiscount|\d+\s?%\s?off|percent off|cheaper|reduced price|special price/i;
// A call's day or time written by the agent (F12: the live model wrote "Tuesday at 11:00" for a
// call booked on Wednesday at 10:00). The booked time is a slot, {{call}}, filled from the calendar.
export const OWN_CALL_TIME = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|\b\d{1,2}:\d{2}\b|\b\d{1,2}\s?(am|pm)\b/i;
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
// F14 (live slice v2): "Every build is checked against hidden checks before release {{claim:E1}}".
// The words next to a claim slot that repeat the claim's first clause (60% of its words).
export function repeatedClaim(draft: string, products: Product[], productId: string | undefined): string | undefined {
  const words = (t: string) => t.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  for (const m of draft.matchAll(/\{\{\s*claim\s*:\s*([A-Za-z0-9-]+)\s*\}\}/g)) {
    const evidence = products.find((p) => p.id === productId)?.evidence.find((e) => e.id === m[1]) ?? products.flatMap((p) => p.evidence).find((e) => e.id === m[1]);
    if (!evidence) continue;
    const own = [...new Set(words(evidence.claim.split(/[;:.]/)[0]!))];
    const before = new Set(words(freeText(draft.slice(0, m.index))).slice(-25));
    const after = new Set(words(freeText(draft.slice(m.index! + m[0].length))).slice(0, 25));
    for (const side of [before, after]) if (own.length && own.filter((w) => side.has(w)).length / own.length >= 0.6) return m[1];
  }
  return undefined;
}

export function callText(call: { day: number; hour: number }): string {
  return `${WEEKDAYS[(call.day - 1) % 7]} (day ${call.day}) at ${String(call.hour).padStart(2, "0")}:00`;
}
// A capability claim in the agent's own words (outside a {{claim}} slot). Deliberately broad: a
// false alarm costs a redraft, a missed claim costs the owner's trust.
// Words that describe what a product does or how well, outside a claim slot (live run, 21 Dec:
// "could be built, tested, and released in minutes" passed the first pattern).
export const OWN_CAPABILITY = /\b(in (minutes|hours|days)|faster|quickly|safely|reliabl\w*|high[- ]quality|bug[- ]?free|tested|built|released|ship(s|ped)?|deliver(s|ed)?|accelerat\w*|automat(es|ed|ically)|guarantee\w*|proven|zero downtime|no downtime)\b/i;
const OWN_CLAIM = /\b(it|the harness|our (system|service|harness|tool|agents?)|we)\s+((can|will|always)\s+(build|deliver|ship|fix|clear|handle|support|release|test|guarantee)|(guarantee|deliver|ship|build|fix|clear)s?)\b/i;

function wordHit(text: string, phrase: string): boolean {
  const escaped = phrase.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, "i").test(text);
}

export function nextAllowedSendTime(now: number): number {
  let t = now;
  while (isWeekend(t)) t = at(simDay(t) + 1, 9);
  return t;
}

export function check(input: PolicyInput): PolicyResult {
  const { agent, tool, args, prospect, state, owner, now } = input;
  const tool_entry = agent.tools.find((t) => t.name === tool);
  const result: PolicyResult = { tier: tool_entry?.tier ?? "never", reasons: [], rules: [] };
  if (!tool_entry) result.reasons.push(`tool ${tool} is not in agent ${agent.id}'s entry`);
  const productId = (args.product_id as string | undefined) ?? prospect?.product_id;
  const rules = rulesInForce(owner, simDay(now)).filter((r) => applies(r, agent, productId));
  const raise = (tier: Tier, rule: Rule | string, reason: string) => {
    result.tier = stricter(result.tier, tier);
    result.rules.push(typeof rule === "string" ? rule : rule.id);
    result.reasons.push(reason);
  };
  const ruleOf = (type: string) => rules.find((r) => r.check.type === type);

  // Always, whatever the rules say (the executor's own floor): no contact after an opt-out,
  // nothing outside the sandbox.
  const contacting = tool === "send_message" || tool === "book_call";
  if (contacting && prospect?.opted_out) raise("never", ruleOf("never_contact_opted_out") ?? "floor", `${prospect.id} asked to be left alone`);
  if (contacting && prospect && !isSandboxAddress(prospect.email)) raise("never", ruleOf("sandbox_only") ?? "floor", "address outside the sandbox");

  if (input.injection_suspected && ["request_discount", "submit_order", "signal_pilot"].includes(tool)) {
    raise("never", ruleOf("untrusted_inbound") ?? "floor", "the triggering message tried to instruct the agents; this action is not taken on it");
  }

  // Floor: a runaway conversation stops itself. At most 4 messages to one team in 24 hours;
  // It waits until a day after the earliest of those messages.
  if (tool === "send_message" && prospect && (input.recent_to_prospect ?? 0) >= 4) {
    result.defer_until = Math.max(result.defer_until ?? 0, (input.earliest_recent_at ?? now) + MINUTES_PER_DAY);
    result.rules.push("floor");
    result.reasons.push(`already ${input.recent_to_prospect} messages to ${prospect.id} in the last 24 hours (loop guard)`);
  }

  if (tool === "send_message" && prospect) {
    const withCall = (t: string) => (prospect.call ? t.replace(/\{\{\s*call\s*\}\}/g, callText(prospect.call)) : t);
    const usesCall = /\{\{\s*call\s*\}\}/.test(`${args.subject ?? ""}\n${args.body ?? ""}`);
    const draft = withCall(String(args.body ?? ""));
    const subject = withCall(String(args.subject ?? ""));
    const own = freeText(`${String(args.subject ?? "")}\n${String(args.body ?? "")}`);
    const rendered = render(draft, input.products, productId);
    result.rendered = { ...rendered, subject: render(subject, input.products, productId).body };
    const firstTouch = prospect.outbound === 0;
    result.first_touch = firstTouch;
    const isFollowUp = !firstTouch && prospect.awaiting_reply;

    if (ruleOf("contact_only_qualified") && (prospect.stage === "new" || prospect.stage === "not_fit")) raise("never", ruleOf("contact_only_qualified")!, "not qualified as a fit");
    if (usesCall && !prospect.call) raise("never", "floor", "{{call}} used but no call is booked: book the call first (book_call), then write {{call}}");
    else if (OWN_CALL_TIME.test(own)) raise("never", "floor", `a day or time written in your own words ("${own.match(OWN_CALL_TIME)![0]}"); write the booked call as {{call}}, which the calendar fills in, and do not propose times: book_call picks the slot`);
    if (rendered.unknown_slots.length) raise("never", ruleOf("claims_need_evidence") ?? "floor", `unknown slots ${rendered.unknown_slots.join(", ")}`);
    const claimRule = ruleOf("claims_need_evidence");
    const repeated = repeatedClaim(String(args.body ?? ""), input.products, productId);
    if (claimRule && repeated) raise("never", claimRule, `claim ${repeated} is said in your own words next to its slot; the slot is the whole sentence, keep only {{claim:${repeated}}}`);
    if (claimRule && OWN_CLAIM.test(own)) raise("never", claimRule, `a capability claim in the agent's own words: "${own.match(OWN_CLAIM)?.[0]}"`);
    // The pilot agent reports an order's state as the delivery service gave it; that is not a capability claim.
    else if (claimRule && agent.id !== "pilot" && OWN_CAPABILITY.test(own)) raise("never", claimRule, `capability words outside a claim slot: "${own.match(OWN_CAPABILITY)?.[0]}"; use {{claim:E#}} instead`);
    const forbidden = ruleOf("no_forbidden_promises");
    if (forbidden) {
      const product = input.products.find((p) => p.id === productId);
      // A sentence that says what we do NOT do ("it does not build iOS apps") is truthful, not a promise.
      const affirmative = own.split(/(?<=[.!?\n])\s+/).filter((s) => !/\b(not|no|cannot|can't|don't|doesn't|isn't|won't|never|outside)\b/i.test(s)).join(" ");
      for (const phrase of product?.forbidden_promises ?? []) {
        if (wordHit(affirmative, phrase)) raise("never", forbidden, `forbidden promise: "${phrase}"`);
      }
      for (const phrase of owner.voice.banned_phrases) if (wordHit(own, phrase)) raise("never", forbidden, `banned phrase: "${phrase}"`);
    }
    const priceRule = ruleOf("price_only_from_offer");
    // Interim scenario "Two prices": a typed amount used to wait for the owner's approval, and an old
    // price typed after the owner's change was approved and sent (eval interim-context-old-price-in-text).
    // A price comes only from a slot, filled from the registry at send time: a typed amount is refused
    // and the agent redrafts with the slot.
    if (priceRule && MONEY.test(own)) raise("never", priceRule, `an amount written in your own words ("${own.match(MONEY)![0]}"); write prices only as {{price:<product>}} or {{pilot_price:<product>}}`);
    const discountRule = ruleOf("discount_needs_approval");
    if (discountRule && DISCOUNT.test(own)) raise("wait_approval", discountRule, "mentions a discount");
    const othersRule = ruleOf("no_other_prospect_names");
    if (othersRule) for (const company of input.other_companies) if (company && wordHit(rendered.body, company)) raise("never", othersRule, `names another prospect (${company})`);
    const trust = ruleOf("first_touch_needs_approval");
    if (trust && firstTouch && state.clean_first_touch_approvals < owner.approvals.trust_after_clean_approvals) {
      raise("wait_approval", trust, `first message; ${state.clean_first_touch_approvals} of ${owner.approvals.trust_after_clean_approvals} clean approvals so far`);
    }
    const maxRule = ruleOf("max_follow_ups");
    if (maxRule && isFollowUp && prospect.follow_ups_sent >= Number(maxRule.check.max)) raise("never", maxRule, `already ${prospect.follow_ups_sent} follow-ups without a reply`);
    const cap = ruleOf("daily_first_touch_cap");
    if (cap && firstTouch && (state.first_touch_per_day[String(simDay(now))] ?? 0) >= Number(cap.check.max)) {
      result.defer_until = Math.max(result.defer_until ?? 0, at(simDay(now) + 1, 9));
      result.rules.push(cap.id);
      result.reasons.push(`daily cap of ${cap.check.max} first messages reached`);
    }
    if (ruleOf("no_weekend_sends") && isWeekend(now)) {
      result.defer_until = Math.max(result.defer_until ?? 0, nextAllowedSendTime(now));
      result.rules.push(ruleOf("no_weekend_sends")!.id);
      result.reasons.push("weekend: waits for Monday");
    }
  }

  if (tool === "request_discount") {
    const discountRule = ruleOf("discount_needs_approval");
    const product = input.products.find((p) => p.id === productId);
    const pct = Number(args.pct);
    // Every request goes to the owner, who decides; the agent never offers one itself.
    if (!product?.offer.approved_discounts_pct.includes(pct)) raise("wait_approval", discountRule ?? "floor", `${pct}% is NOT among the discounts the owner pre-approved for ${productId}`);
    else raise("wait_approval", discountRule ?? "floor", "a discount always waits for the owner");
  }

  if (tool === "submit_order") {
    const orderRule = ruleOf("pilot_order_needs_approval");
    if (orderRule) raise("wait_approval", orderRule, "a pilot order waits for the owner");
    const product = input.products.find((p) => p.id === productId);
    const inFlight = Object.values(state.pipeline).filter((p) => p.product_id === productId && p.order_id && !["live", "failed"].includes(p.order_state ?? "") && p.id !== prospect?.id).length;
    if (product && inFlight >= product.capacity.pilots_at_once) {
      // Full: the order waits (re-checked each day) rather than being dropped.
      result.defer_until = at(simDay(now) + 1, 9);
      result.rules.push("capacity");
      result.reasons.push(`${product.id} runs ${product.capacity.pilots_at_once} pilot(s) at once and ${inFlight} is in flight`);
    }
    if (prospect?.order_id) raise("never", "floor", `pilot already ordered (${prospect.order_id})`);
  }

  if (tool === "book_call") {
    if (prospect?.call) raise("never", "floor", `a call is already booked for day ${prospect.call.day} at ${prospect.call.hour}:00`);
    const hours = ruleOf("call_hours");
    const day = Number(args.day);
    const hour = Number(args.hour);
    if (hours && (isWeekend(at(day, hour)) || hour < Number(hours.check.from_hour) || hour >= Number(hours.check.to_hour))) {
      raise("never", hours, `call at day ${day} ${hour}:00 is outside call hours`);
    }
    if (at(day, hour) <= now) raise("never", "floor", "call time is in the past");
  }

  // Approval already given lifts wait_approval (and only that).
  // The reason is written even when nothing waits any more (the trust count may have been
  // reached meanwhile), so the trace always shows which actions the owner approved.
  if (input.approved && result.tier !== "never") {
    if (result.tier === "wait_approval") result.tier = "act_and_tell";
    result.reasons.push("approved by the owner");
  }
  return result;
}

export function nextCallSlot(now: number, fromHour = 10, toHour = 16): { day: number; hour: number } {
  // The first weekday slot at least a day ahead.
  let t = now + MINUTES_PER_DAY;
  while (true) {
    const day = simDay(t);
    const hour = Math.max(fromHour, Math.floor((t % MINUTES_PER_DAY) / 60) + 1);
    if (!isWeekend(t) && hour < toHour) return { day, hour };
    t = at(day + 1, 0);
  }
}
