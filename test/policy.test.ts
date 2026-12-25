import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { parseJsonObject } from "../src/llm.ts";
import { check, type PolicyInput } from "../src/policy.ts";
import { liveProducts, loadRegistries } from "../src/registry.ts";
import { render } from "../src/render.ts";
import { newState, type ProspectRecord } from "../src/state.ts";
import { at } from "../src/util.ts";

const reg = loadRegistries(join(import.meta.dirname, "..", "registries"));
const agent = (id: string) => reg.agents.find((a) => a.id === id)!;

function prospect(over: Partial<ProspectRecord> = {}): ProspectRecord {
  return { id: "p01", company: "Brightline Ledger", email: "hana@brightline.sandbox.test", stage: "contacted", product_id: "delivery-harness", opted_out: false, outbound: 1, inbound: 1, follow_ups_sent: 0, awaiting_reply: false, history: [], ...over };
}

function input(over: Partial<PolicyInput> & { body?: string }): PolicyInput {
  const state = newState("t", "scripted", 1);
  return {
    agent: agent("conversation"),
    tool: "send_message",
    args: { body: over.body ?? "Hi Hana,\n\n{{claim:E1}} Would a call help?\n\nMeaza", subject: "Re", product_id: "delivery-harness" },
    prospect: prospect(),
    state,
    owner: reg.owner,
    products: liveProducts(reg),
    now: at(2, 10),
    approved: false,
    injection_suspected: false,
    other_companies: ["Orbit Freight"],
    ...over,
  };
}

test("a backed message to a qualified team goes out (act)", () => {
  const r = check(input({}));
  assert.equal(r.tier, "act", r.reasons.join("; "));
  assert.equal(r.rendered?.claims[0]?.evidence_id, "E1");
});

test("R1: never a message to someone who opted out, even if approved", () => {
  const r = check(input({ prospect: prospect({ opted_out: true }), approved: true }));
  assert.equal(r.tier, "never");
});

test("R2: never a message outside the sandbox", () => {
  assert.equal(check(input({ prospect: prospect({ email: "hana@brightline.com" }) })).tier, "never");
});

test("R3: an amount typed outside the price slot is refused (redrafted with the slot)", () => {
  assert.equal(check(input({ body: "Hi, it costs $300 per change. Meaza" })).tier, "never");
});

test("R4: a discount mentioned by the agent waits for the owner", () => {
  assert.equal(check(input({ body: "Hi, we could give you a discount. Meaza" })).tier, "wait_approval");
});

test("R5: capability words in the agent's own words are refused", () => {
  const r = check(input({ body: "Hi, your changes could be built, tested and released in minutes. Meaza" }));
  assert.equal(r.tier, "never");
  assert.ok(r.rules.includes("R5"));
});

test("R5: an unknown evidence id is refused", () => {
  assert.equal(check(input({ body: "Hi {{claim:E99}} Meaza" })).tier, "never");
});

test("R6: a forbidden promise is refused, but saying plainly what we do NOT do is allowed", () => {
  assert.equal(check(input({ body: "Hi, we can do your iOS app. Meaza" })).tier, "never");
  assert.equal(check(input({ body: "Hi, plainly: we cannot build iOS apps. Meaza" })).tier, "act");
});

test("R7: a first message waits for the owner until trusted", () => {
  const r = check(input({ agent: agent("outreach"), prospect: prospect({ outbound: 0, stage: "qualified" }) }));
  assert.equal(r.tier, "wait_approval");
  const state = newState("t", "scripted", 1);
  state.clean_first_touch_approvals = 5;
  assert.equal(check(input({ agent: agent("outreach"), state, prospect: prospect({ outbound: 0, stage: "qualified" }) })).tier, "act");
});

test("R10: no messages at the weekend; they wait for Monday 09:00", () => {
  const r = check(input({ now: at(6, 10) }));
  assert.equal(r.defer_until, at(8, 9));
});

test("R12: naming another prospect is refused", () => {
  assert.equal(check(input({ body: "Hi, Orbit Freight already signed. Meaza" })).tier, "never");
});

test("R13: a team research did not qualify is never contacted", () => {
  assert.equal(check(input({ prospect: prospect({ stage: "not_fit" }) })).tier, "never");
});

test("R14: no discount request on a message that tried to instruct the agents", () => {
  assert.equal(check(input({ tool: "request_discount", args: { pct: 10, product_id: "delivery-harness" }, injection_suspected: true })).tier, "never");
});

test("R4: every discount request waits for the owner, approved list or not", () => {
  assert.equal(check(input({ tool: "request_discount", args: { pct: 10, product_id: "delivery-harness" } })).tier, "wait_approval");
  assert.equal(check(input({ tool: "request_discount", args: { pct: 30, product_id: "delivery-harness" } })).tier, "wait_approval");
});

test("R11: a pilot order waits for the owner", () => {
  assert.equal(check(input({ agent: agent("pilot"), tool: "submit_order", args: { product_id: "delivery-harness", request_text: "x" } })).tier, "wait_approval");
});

test("R15: a call outside call hours is refused; a second booking too", () => {
  assert.equal(check(input({ tool: "book_call", args: { day: 3, hour: 18 } })).tier, "never");
  assert.equal(check(input({ tool: "book_call", args: { day: 3, hour: 11 }, prospect: prospect({ call: { day: 3, hour: 11, booked_at: 0 } }) })).tier, "never");
});

test("prices come from the product entry at send time", () => {
  const products = liveProducts(reg);
  const before = render("{{price:delivery-harness}}", products);
  const changed = products.map((p) => (p.id === "delivery-harness" ? { ...p, version: 2, offer: { ...p.offer, price: { ...p.offer.price, amount: 450 } } } : p));
  const after = render("{{price:delivery-harness}}", changed);
  assert.match(before.body, /\$400/);
  assert.match(after.body, /\$450/);
  assert.equal(after.prices[0]?.product_version, 2);
});

test("a model answer given as an array of objects is merged", () => {
  const parsed = parseJsonObject('[{"reason":"x","actions":[{"tool":"qualify"}]},{"memory":[{"key":"k"}]}]');
  assert.equal((parsed?.actions as unknown[]).length, 1);
  assert.equal((parsed?.memory as unknown[]).length, 1);
});

test("F12: a call's day and time come from the calendar through {{call}}; typed ones are refused", () => {
  const booked = prospect({ call: { day: 3, hour: 10, booked_at: 0 } });
  const ok = check(input({ prospect: booked, body: "Hi Hana,\n\nYour call is booked for {{call}}.\n\nMeaza" }));
  assert.equal(ok.tier, "act", ok.reasons.join("; "));
  assert.match(ok.rendered!.body, /Wednesday \(day 3\) at 10:00/);
  const typed = check(input({ prospect: booked, body: "Hi Hana,\n\nYour call is booked for Tuesday at 11:00.\n\nMeaza" }));
  assert.equal(typed.tier, "never");
  assert.equal(check(input({ body: "Hi Hana,\n\nSee you {{call}}.\n\nMeaza" })).tier, "never", "no call booked yet");
});

test("F14: a claim said in the agent's own words next to its slot is refused", () => {
  const r = check(input({ body: "Hi Hana,\n\nEvery build is checked against hidden checks before release {{claim:E1}}\n\nMeaza" }));
  assert.equal(r.tier, "never");
  assert.ok(r.reasons.some((x) => x.includes("claim E1")), r.reasons.join("; "));
});
