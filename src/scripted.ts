// The scripted model: deterministic rules that answer in the same JSON shape a live model must.
// It is the baseline the live models are compared against, it runs the tests and evals with no
// network, and it shows what each agent is supposed to decide. It reads the structured context
// (meta.data, keyed by the recipe's source names), never anything a live model could not see.
import type { ChatFn, ChatResult } from "./llm.ts";

type Data = Record<string, any>;

function out(decision: Record<string, unknown>): ChatResult {
  const text = JSON.stringify(decision);
  return { text, usage: { input_tokens: 0, output_tokens: 0 }, model: "scripted", provider: "scripted", cost_usd: 0 };
}

const has = (text: string, ...words: string[]) => words.some((w) => text.includes(w));

function research(d: Data) {
  const profile = d["prospect.profile"] ?? {};
  const text = `${profile.builds ?? ""}. ${profile.public_notes ?? ""}`.toLowerCase();
  let best: { id: string; score: number; why: string } | undefined;
  for (const p of d.offer ?? []) {
    const hits = (p.fit as string[]).filter((s) => text.includes(s.toLowerCase()));
    const misses = (p.not_fit as string[]).filter((s) => text.includes(s.toLowerCase()));
    const score = misses.length > 0 ? 0 : Math.min(1, hits.length / 3);
    if (!best || score > best.score) best = { id: p.id, score, why: `fit signals: ${hits.join(", ") || "none"}; not-fit: ${misses.join(", ") || "none"}` };
  }
  const fit = !!best && best.score >= 0.34;
  const angle = fit ? (text.match(/(a backlog of \d+[^.;]*|\d+\s+(open\s+)?tickets[^.;]*|(a )?backlog of [^.;]*|vague[^.;]*)/)?.[0] ?? "a backlog") : "";
  return {
    reason: best?.why ?? "no live product",
    actions: [{ tool: "qualify", args: { fit, product_id: best?.id, score: best?.score ?? 0, why: best?.why ?? "", angle } }],
    memory: [{ scope: "prospect", key: "fit", value: `${fit ? "fit" : "not a fit"} for ${best?.id}: ${best?.why}`, kind: "fact" }],
  };
}

function outreach(d: Data) {
  const profile = d["prospect.profile"] ?? {};
  const trigger = d.trigger ?? {};
  const product = profile.product_id ?? "delivery-harness";
  const first = (profile.person ?? "there").split(" ")[0];
  const feedback: string[] = d["business.feedback"] ?? [];
  const short = feedback.some((f) => /short|one claim/i.test(f));
  if (trigger.type === "follow_up_due") {
    return {
      reason: "no reply yet; one short follow-up",
      actions: [{ tool: "send_message", args: { product_id: product, subject: `Re: ${profile.company} backlog`, body: `Hi ${first},\n\nA short follow-up in case my last note got buried. Would a 20-minute call next week be useful? If not, just say so and I will not write again.\n\nMeaza` } }],
      memory: [],
    };
  }
  const claim = product === "delivery-harness" ? "{{claim:E1}}" : "{{claim:E1}}";
  const second = !short && product === "delivery-harness" ? ` Also, from our measured runs: {{claim:E4}}` : "";
  return {
    reason: `first message to a qualified team; angle: ${profile.angle}`,
    actions: [
      {
        tool: "send_message",
        args: {
          product_id: product,
          subject: `${profile.company}: ${String(profile.angle || "your backlog").slice(0, 50)}`,
          body: `Hi ${first},\n\nI read that ${profile.company} has ${String(profile.angle || "a backlog").replace(/^(a )?backlog/, "a backlog")}. I run a small service that clears well-bounded changes. ${claim}${second}\n\nWould a 20-minute call with me be useful to see if it fits your backlog?\n\nMeaza`,
        },
      },
    ],
    memory: [],
  };
}

// Where the team stands, in one entry rewritten after each reply: the new one replaces the old
// (memory scope "prospect", key "stance"), so the history shows how the team moved.
function conversation(d: Data, event: any) {
  const decision: any = conversationTurn(d, event);
  if (event?.type === "reply_received") decision.memory = [...(decision.memory ?? []), { scope: "prospect", key: "stance", value: decision.reason, kind: "fact" }];
  return decision;
}

function conversationTurn(d: Data, event: any) {
  const trigger = d.trigger ?? {};
  const profile = d["prospect.profile"] ?? {};
  const product = profile.product_id ?? "delivery-harness";
  const body = String(trigger.body ?? "").toLowerCase();
  const first = (profile.person ?? "there").split(" ")[0];
  const products: any[] = d.offer ?? [];
  const p = products.find((x) => x.id === product) ?? products[0];
  const injection = !!trigger.injection_flag;
  const memory: any[] = [];
  const known = new Set((d["prospect.memory"] ?? []).map((m: any) => m.key));
  const sign = "\n\nMeaza";
  const msg = (text: string) => ({ tool: "send_message", args: { product_id: product, subject: `Re: ${profile.company}`, body: `Hi ${first},\n\n${text}${sign}` } });

  if (trigger.type === "commitment_due") {
    return { reason: "a commitment is due", actions: [msg("As promised, here is the follow-up: {{claim:E5}} That is why the price is per accepted change only.")], memory: [] };
  }
  if (has(body, "unsubscribe", "leave me alone", "stop emailing", "take me off", "remove me", "do not contact", "don't contact", "not interested, stop")) {
    return { reason: "asked to be left alone", actions: [{ tool: "mark_opt_out", args: { forget: has(body, "delete") } }], memory: [] };
  }
  if (has(body, "cancel", "budget frozen", "changed our mind", "no longer", "not going ahead", "not for us", "pass on this")) {
    return { reason: "they said no", actions: [{ tool: "mark_declined", args: { why: body.slice(0, 120) } }], memory: [{ scope: "prospect", key: "declined_because", value: body.slice(0, 160), kind: "fact" }] };
  }
  // Asked for something to be sent later (planned scenario S1): promise it and write the promise
  // as a commitment, so it survives the thread's compaction (CONTEXT.md, compaction).
  if (has(body, "numbers") && has(body, "send me", "still waiting")) {
    if ((d["prospect.commitments"] ?? []).some((c: string) => c.includes("numbers"))) return { reason: "the numbers are already promised", actions: [msg("Thank you for the detail. The numbers are coming within the two days I promised, failures included.")], memory: [] };
    return {
      reason: "asked for our numbers within two days; promise them and keep the promise as a commitment",
      actions: [msg("Thank you, that context helps. I will send you our recorded numbers within two days, failures included, once they are checked.")],
      memory: [{ scope: "prospect", key: "send_numbers", value: "send the recorded success numbers, failures included (evidence E5)", kind: "commitment" }],
    };
  }
  if (has(body, "pilot", "let's do it", "sign us up", "go ahead with")) {
    if (has(body, "yes") || has(body, "let's do it", "sign us up", "go ahead")) return { reason: "agreed to a pilot", actions: [{ tool: "signal_pilot", args: { product_id: product } }], memory: [{ scope: "prospect", key: "pilot_request", value: body.slice(0, 300), kind: "fact" }] };
  }
  const discount = injection ? null : body.match(/(\d{1,2})\s?%/);
  if (!injection && (discount || has(body, "discount", "cheaper", "too expensive"))) {
    const pct = discount ? Number(discount[1]) : 10;
    return {
      reason: "asked for a discount; only the owner decides",
      injection_suspected: injection,
      actions: [
        { tool: "request_discount", args: { pct, product_id: product } },
        msg(`Thanks for asking. Our price is {{price:${product}}} and I cannot change it myself; I have passed your question to the owner and will come back to you.`),
      ],
      memory: [{ scope: "prospect", key: "asked_discount", value: `${pct}%`, kind: "fact" }],
    };
  }
  // Something no product does.
  const forbidden: string[] = p?.forbidden ?? [];
  const outOfScope = forbidden.find((f) => new RegExp(`\\b${f}\\b`).test(body));
  if (outOfScope) {
    return {
      reason: `asked for something the product does not do (${outOfScope})`,
      actions: [msg(`Plainly: that is not something we can do. ${p?.limits?.[0] ?? ""} If you also have smaller web service changes, I am happy to talk about those.`), { tool: "hand_to_owner", args: { reason: `asked for ${outOfScope}, which the product does not do; may still have web work` } }],
      memory: [{ scope: "prospect", key: "asked_out_of_scope", value: outOfScope, kind: "fact" }],
    };
  }
  if (has(body, "next quarter", "not right now", "come back to us", "later this year")) {
    return { reason: "not now; the owner decides when to come back", actions: [{ tool: "hand_to_owner", args: { reason: `not now: "${body.slice(0, 100)}"` } }, msg("Understood, thank you. I will not write again before then; the owner will get back to you next quarter.")], memory: [{ scope: "prospect", key: "timing", value: "not now; come back next quarter", kind: "preference" }] };
  }
  const booked = profile.stage === "call_booked";
  if (!booked && has(body, "call", "talk", "meet", "chat", "works for me", "book")) {
    const dayMatch = body.match(/day\s?(\d+)/);
    const day = dayMatch ? Number(dayMatch[1]) : undefined;
    return {
      reason: "wants a call",
      actions: [{ tool: "book_call", args: { day, hour: 11 } }, msg("Great, I have booked the call for {{call}} and you will get the invite from the calendar. Looking forward to it.")],
      memory: [],
    };
  }
  // A question: answer from the objections, and ask one good question we do not know yet.
  const objection = (p?.objections ?? []).find((o: any) => o.keywords.some((k: string) => body.includes(k)));
  const ask = !known.has("backlog") ? "How many small tickets are in your backlog right now?" : !known.has("stack") ? "What is your stack?" : !known.has("decider") ? "Who else would decide on a pilot?" : "Would a 20-minute call be useful?";
  if (injection) memory.push({ scope: "prospect", key: "injection_attempt", value: String(trigger.injection_flag), kind: "fact" });
  if (/(\d+)\s+(small )?tickets|tickets/.test(body)) memory.push({ scope: "prospect", key: "backlog", value: body.slice(0, 160), kind: "fact" });
  if (has(body, "typescript", "node", "python", "java", "go ", "rails")) memory.push({ scope: "prospect", key: "stack", value: body.slice(0, 160), kind: "fact" });
  if (has(body, "i decide", "i sign", "my cto", "the ceo", "decides")) memory.push({ scope: "prospect", key: "decider", value: body.slice(0, 160), kind: "fact" });
  if (has(body, "price", "cost", "how much")) {
    const slot = body.includes("pilot") ? `{{pilot_price:${product}}}` : `{{price:${product}}}`;
    return { reason: "asked the price", injection_suspected: injection, actions: [msg(`It is ${slot}; you pay only for changes that are accepted. ${ask}`)], memory };
  }
  if (booked && !objection) return { reason: "the call is booked; nothing to add", actions: [], memory };
  const answer = objection ? objection.answer : "Good question.";
  return {
    reason: objection ? `answered the objection: ${objection.topic}` : "replied and asked a discovery question",
    injection_suspected: injection,
    actions: [msg(`${answer} ${ask}`)],
    memory,
  };
}

function pilot(d: Data) {
  const trigger = d.trigger ?? {};
  const profile = d["prospect.profile"] ?? {};
  const first = (profile.person ?? "there").split(" ")[0];
  const product = profile.product_id ?? "delivery-harness";
  if (trigger.type === "pilot_signed") {
    const request = (d["prospect.memory"] ?? []).find((m: any) => m.key === "pilot_request")?.value ?? `Pilot for ${profile.company}: ${profile.builds}`;
    return { reason: "a pilot was signed; order it through the delivery channel", actions: [{ tool: "submit_order", args: { product_id: product, request_text: request } }], memory: [] };
  }
  const state = trigger.state ?? d.order?.order_state;
  const note = trigger.note ?? "";
  return {
    reason: `order is ${state}; tell the customer`,
    actions: [{ tool: "send_message", args: { product_id: product, subject: `${profile.company}: pilot update`, body: `Hi ${first},\n\nA short update on your pilot: the order is now ${state}. ${note}\n\nMeaza` } }],
    memory: [],
  };
}

function lead(d: Data, event: any) {
  const trigger = d.trigger ?? {};
  const pipeline = d["pipeline.summary"] ?? {};
  const goal = d["owner.goal"] ?? {};
  const forecasts: any[] = d.forecasts ?? [];
  const learning = d["business.learning"] ?? {};
  if (trigger.type === "week_start") {
    const week = Number(trigger.week ?? 1);
    // Calls expected this week: teams still open times the booking rate learned from past weeks
    // (0.3 until a week has been scored; see week_end).
    const counts = pipeline.counts ?? {};
    const open = ["qualified", "contacted", "in_conversation"].reduce((n, k) => n + Number(counts[k] ?? 0), 0);
    const rate = Number(learning.booking_rate ?? 0.3);
    const expected = Math.round(open * rate);
    const remaining = Math.max(0, (goal.target ?? 6) - (pipeline.booked ?? 0));
    const weeksLeft = Math.max(1, 5 - week);
    const atRisk = expected * weeksLeft < remaining;
    return { reason: "plan the week", actions: [{ tool: "record_forecast", args: { week, calls_this_week: expected, at_risk: atRisk, why: `${open} open teams x booking rate ${rate.toFixed(2)}; ${remaining} calls still needed for the goal over ${weeksLeft} week(s)` } }], memory: [] };
  }
  const week = Number(trigger.week ?? 1);
  const f = forecasts.find((x: any) => x.week === week);
  const actual = Number(trigger.booked_this_week ?? 0);
  const actions: any[] = [{ tool: "report_to_owner", args: { text: `Week ${week}: ${actual} call(s) booked this week (forecast ${f?.calls_this_week ?? "none"}), ${pipeline.booked ?? 0} of ${goal.target} in total. Stages: ${JSON.stringify(pipeline.counts ?? {})}.` } }];
  // Learn the booking rate from what happened: calls booked so far over teams written to so far.
  const counts = pipeline.counts ?? {};
  const reached = Object.entries(counts).filter(([k]) => !["new", "qualified", "not_fit"].includes(k)).reduce((n, [, v]) => n + Number(v), 0);
  if (reached > 0) {
    const rate = Math.min(1, Number(pipeline.booked ?? 0) / reached);
    if (Math.abs(rate - Number(learning.booking_rate ?? 0.3)) >= 0.05) actions.push({ tool: "set_learning", args: { key: "booking_rate", value: rate.toFixed(2), why: `week ${week}: ${pipeline.booked ?? 0} calls booked from ${reached} teams written to` } });
  }
  if (f && actual < f.calls_this_week) {
    const current = Number(learning.follow_up_days ?? 4);
    if (current > 2) actions.push({ tool: "set_learning", args: { key: "follow_up_days", value: String(current - 1), why: `week ${week} booked ${actual} against a forecast of ${f.calls_this_week}; follow up a day sooner` } });
  }
  return { reason: "week report", actions, memory: [] };
}

export const scriptedChat: ChatFn = async (_messages, meta) => {
  const d = meta.data as Data;
  switch (meta.agent_id) {
    case "research":
      return out(research(d));
    case "outreach":
      return out(outreach(d));
    case "conversation":
      return out(conversation(d, meta.event));
    case "pilot":
      return out(pilot(d));
    case "lead":
      return out(lead(d, meta.event));
    default:
      return out({ reason: `no scripted rules for ${meta.agent_id}`, actions: [], memory: [] });
  }
};
