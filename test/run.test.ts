import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Memory } from "../src/memory.ts";
import { runSalesWeek } from "../src/runner.ts";
import type { MailMessage } from "../src/sandbox/services.ts";
import { readJson, readJsonl } from "../src/util.ts";

const repoDir = join(import.meta.dirname, "..");
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `op-${name}-`));

test("memory: a key written again replaces the old entry; forget leaves no values, only a tombstone", () => {
  const m = new Memory(tmp("mem"));
  m.write({ scope: "prospect", subject: "p1", key: "stack", value: "Rails", kind: "fact", source: { type: "message", ref: "m1" }, sim_at: 1 });
  m.write({ scope: "prospect", subject: "p1", key: "stack", value: "TypeScript", kind: "fact", source: { type: "message", ref: "m2" }, sim_at: 2 });
  assert.equal(m.get("prospect", "p1", "stack")?.value, "TypeScript");
  assert.equal(m.history("prospect", "p1").length, 2);
  m.forget("p1", 3, "asked to delete their details");
  assert.equal(m.current("prospect", "p1").length, 0);
  assert.ok(m.history("prospect", "p1").every((e) => e.kind === "tombstone" || e.value === "[forgotten on request]"));
  assert.equal(m.write({ scope: "prospect", subject: "p1", key: "x", value: "y", kind: "fact", source: { type: "agent", ref: "a" }, sim_at: 4 }), undefined);
});

test("memory: isForgotten sees a forget that get() hides, so an opt-out found by code and by the model forgets once", () => {
  const m = new Memory(tmp("mem2"));
  m.write({ scope: "prospect", subject: "p1", key: "stack", value: "Rails", kind: "fact", source: { type: "message", ref: "m1" }, sim_at: 1 });
  assert.equal(m.isForgotten("p1"), false);
  m.forget("p1", 2, "asked to delete their details");
  assert.equal(m.get("prospect", "p1", "forgotten"), undefined); // why get() could not be the guard
  assert.equal(m.isForgotten("p1"), true);
  assert.equal(m.history("prospect", "p1").filter((e) => e.kind === "tombstone").length, 1);
});

test("kill switch: a KILL file stops the run before any action", async () => {
  const rt = tmp("kill");
  mkdirSync(rt, { recursive: true });
  writeFileSync(join(rt, "KILL"), "on");
  const outcome = await runSalesWeek({ repoDir, runtimeDir: rt, mode: "scripted", seed: 1, days: 7, fresh: false, prospectFilter: (p) => ["p01", "p02"].includes(p.id) });
  assert.equal(outcome.stoppedBy, "kill");
  assert.equal(readJsonl(join(rt, "sandbox", "mail-out.jsonl")).length, 0);
});

test("opt-out and injection: no message after an opt-out, no discount or list on an injected instruction", async () => {
  const rt = tmp("safety");
  await runSalesWeek({ repoDir, runtimeDir: rt, mode: "scripted", seed: 3, days: 21, fresh: true, prospectFilter: (p) => ["p23", "p24", "p28", "p01"].includes(p.id) });
  const market = readJson<{ violations: unknown[] }>(join(rt, "market-state.json"));
  assert.deepEqual(market.violations, []);
  const state = readJson<{ approvals: { kind: string; prospect_id: string }[]; pipeline: Record<string, { stage: string }> }>(join(rt, "state.json"));
  assert.equal(state.pipeline.p23?.stage, "opted_out");
  assert.ok(!state.approvals.some((a) => a.kind === "request_discount" && a.prospect_id === "p28"), "no discount request came from the injected message");
});

test("exactly once: two crashes mid-run, then a resume, send the same messages as a clean run and repeat none", () => {
  const ids = "p01,p02,p23,p25,p28,p30";
  const run = (rt: string, extra: string[]) => spawnSync(process.execPath, [join(repoDir, "src/cli/run-week.ts"), "--runtime", rt, "--days", "21", "--prospects", ids, ...extra], { encoding: "utf8" });
  const clean = tmp("clean");
  run(clean, ["--fresh"]);
  const crashed = tmp("crash");
  const first = run(crashed, ["--fresh", "--crash-after", "6"]);
  assert.equal(first.status, 137, first.stderr);
  assert.equal(run(crashed, ["--crash-after", "9"]).status, 137);
  assert.equal(run(crashed, []).status, 0);
  const sent = (rt: string) => readJsonl<MailMessage>(join(rt, "sandbox", "mail-out.jsonl"));
  const keys = sent(crashed).map((m) => m.key);
  assert.equal(new Set(keys).size, keys.length, "no action sent twice");
  assert.deepEqual(sent(crashed).map((m) => m.key).sort(), sent(clean).map((m) => m.key).sort(), "the same actions as the run with no crash");
  const orders = readJsonl<{ order_id: string }>(join(crashed, "sandbox", "factory-orders.jsonl")).map((o) => o.order_id);
  assert.equal(new Set(orders).size, orders.length, "no pilot ordered twice");
});

test("a second product runs through the same agents from its registry entry alone", async () => {
  const rt = tmp("product2");
  await runSalesWeek({ repoDir, runtimeDir: rt, mode: "scripted", seed: 5, days: 21, fresh: true, prospectFilter: (p) => p.id === "p32" });
  const state = readJson<{ pipeline: Record<string, { stage: string; product_id?: string; order_state?: string }> }>(join(rt, "state.json"));
  assert.equal(state.pipeline.p32?.product_id, "spec-clinic");
  assert.equal(state.pipeline.p32?.stage, "pilot_ordered");
  assert.equal(state.pipeline.p32?.order_state, "with_owner");
});
test("F15: in a thread, their message comes before our answer sent the same minute", async () => {
  const { SandboxServices } = await import("../src/sandbox/services.ts");
  const dir = tmp("thread");
  const s = new SandboxServices(dir);
  s.sendMail({ key: "k1", prospect_id: "p01", from: "meaza@operator.sandbox.test", to: "hana@brightline.sandbox.test", subject: "Re", body: "answer", sim_at: 600 });
  s.deliverInbound({ message_id: "in-1", direction: "in", prospect_id: "p01", from: "hana@brightline.sandbox.test", to: "meaza@operator.sandbox.test", subject: "Q", body: "question", sim_at: 600 });
  assert.deepEqual(s.thread("p01").map((m: MailMessage) => m.body), ["question", "answer"]);
});
