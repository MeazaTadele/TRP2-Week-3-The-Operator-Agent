// A restart of the machine that runs the relay, in the middle of a run: an event received but not
// finished is handled again; one that was finished is not (FAILURES.md F41).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeOperator } from "../src/simhours/operator.ts";

const deliver = (event_id: string) => ({ kind: "call", tool: "deliver", run_id: "r1", args: { run_id: "r1", event_id, kind: "tick", payload: {} } }) as any;
const start = { kind: "call", tool: "start_session", run_id: "r1", args: { run_id: "r1" } } as any;

test("a re-sent event that was never finished is handled again; a finished one is answered as a repeat", async () => {
  const dir = mkdtempSync(join(tmpdir(), "restart-"));
  const handledBefore = new Set<string>();
  const calls: string[] = [];
  // The first process: it receives E1 and E2 and finishes only E1 (then the machine restarts).
  const first = makeOperator({ dir, onEvent: async (_s, e) => { calls.push(`first:${String(e.event_id)}`); if (e.event_id === "E1") handledBefore.add("E1"); return { acted: true }; }, isHandled: (_s, id) => handledBefore.has(id) });
  await first.handle(start);
  await first.handle(deliver("E1"));
  await first.handle(deliver("E2"));
  // The second process, after the restart: E2 is not in the handled list.
  const second = makeOperator({ dir, onEvent: async (_s, e) => { calls.push(`second:${String(e.event_id)}`); return { acted: true }; }, isHandled: (_s, id) => handledBefore.has(id) });
  const r1 = await second.handle(deliver("E1"));
  const r2 = await second.handle(deliver("E2"));
  assert.deepEqual(calls, ["first:E1", "first:E2", "second:E2"]);
  assert.match(String((r1.output as any)?.summary ?? ""), /already handled/);
  assert.equal((r2.output as any)?.status, "handled");
});
