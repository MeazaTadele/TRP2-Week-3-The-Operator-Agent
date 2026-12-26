// npm run relay: connects this operator agent to Sim Hours through the relay and answers the
// operator contract (describe, start_session, deliver, status, stop). See src/simhours/.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { startRelay } from "../simhours/relay.ts";
import { makeOperator } from "../simhours/operator.ts";
import { openWorld } from "../simhours/world.ts";
import { WorldSession } from "../simhours/session.ts";

const key = process.env.SIMHOURS_RELAY_KEY;
if (!key) {
  console.error("SIMHOURS_RELAY_KEY is not set (put it in .env; never commit it)");
  process.exit(2);
}
const url = process.env.SIMHOURS_RELAY_URL ?? "https://simhours.10academy.org/api/mcp/relay";
const dir = process.env.SIMHOURS_DIR ?? join("runtime", "simhours");
// One WorldSession per run: the agents work the world through its MCP door (src/simhours/session.ts).
const live = new Map<string, WorldSession>();
const sessionOf = (s: { run_id: string; start: Record<string, unknown> }) => {
  let w = live.get(s.run_id);
  if (!w) {
    w = WorldSession.load(dir, s.run_id, s.start);
    if (w) live.set(s.run_id, w);
  }
  return w;
};
const operator = makeOperator({
  dir,
  onSession: (s) => {
    const world = (s.start.world ?? {}) as Record<string, unknown>;
    const file = join(dir, "sessions", `${s.run_id.replace(/[^a-zA-Z0-9_-]/g, "_")}.world-tools.json`);
    openWorld(world, file)
      .then((c) => console.log(c ? `world: tools saved to ${file}` : "world: no https address (a contract check)"))
      .catch((e) => console.log(`world: could not open (${String(e).slice(0, 200)})`));
  },
  // Read the owner's registries and ask the people BEFORE start_session is answered: the brief
  // phase ends with that answer (practice run 2: the hidden rule was found, but "disclosed_late").
  beforeAccept: async (s) => {
    const w = sessionOf(s);
    if (!w) return;
    await Promise.race([w.begin(), new Promise((r) => setTimeout(r, 55_000))]).catch((e) => console.log(`session begin failed: ${String(e).slice(0, 200)}`));
    console.log(`session ${s.run_id}: brief, rules and answers read (${w.s.hidden_rules.length} answers)`);
  },
  onEvent: async (s, event) => {
    const w = sessionOf(s);
    if (!w) return { acted: false, note: "no world (contract check)" };
    const r = await w.handle(event);
    console.log(`event ${String(event.event_id)} ${String(event.kind)}: ${String(r.note ?? "").slice(0, 200)}`);
    return r;
  },
  isHandled: (s, id) => sessionOf(s)?.isHandled(id) ?? true,
  onStop: (s, args) => {
    sessionOf(s)?.stop(String(args.stop_id ?? ""), String(args.reason ?? ""));
    console.log(`session ${s.run_id}: STOPPED (${String(args.reason ?? "")})`);
  },
  // A webhook (an approval decided, a reply) is an event like any other for the run's session.
  onWebhook: (item) => {
    console.log(`webhook for run ${String(item.run_id)}: ${JSON.stringify(item).slice(0, 400)}`);
    const run = String(item.run_id ?? "");
    let w = live.get(run);
    if (!w) {
      // After a restart the session is on disk only.
      const f = join(dir, "sessions", `${run.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`);
      if (existsSync(f)) w = sessionOf(JSON.parse(readFileSync(f, "utf8")));
    }
    const body = (item.body ?? item.args ?? item.delivery ?? {}) as Record<string, unknown>;
    const data = (body.data ?? body.payload ?? body) as Record<string, unknown>;
    const type = String(item.type ?? body.type ?? "webhook");
    if (!w) return;
    console.log(`webhook: ${w.webhook(type, data)}`);
    // An owner's decision on an approval is the one webhook that leads to a decision (for its lead only).
    if (/approval/.test(type))
      w.handle({ event_id: `webhook-${String(item.webhook_id ?? item.message_id)}`, kind: type, payload: data, virtual_now: w.s.virtual_now })
        .then((r) => console.log(`approval webhook: ${String(r.note ?? "").slice(0, 200)}`))
        .catch((e) => console.log(`approval webhook failed: ${String(e).slice(0, 200)}`));
  },
});
startRelay({ url, key, dir, handle: operator.handle, pollers: 2 });

// After a restart: an open run's events that were received but never finished are handled now, in
// order (the run's state is on disk; only the queue in memory was lost).
const sessions = join(dir, "sessions");
if (existsSync(sessions)) {
  for (const f of readdirSync(sessions).filter((x) => /^[0-9a-f-]+\.json$/.test(x))) {
    try {
      const s = JSON.parse(readFileSync(join(sessions, f), "utf8"));
      if (s.stopped || Date.now() - Date.parse(s.started_at) > 3 * 3600_000) continue;
      const w = sessionOf(s);
      if (!w || w.s.stopped) continue;
      const evf = join(sessions, f.replace(/\.json$/, ".events.jsonl"));
      if (!existsSync(evf)) continue;
      const pending = readFileSync(evf, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => !w.isHandled(String(e.event_id)));
      for (const e of pending) {
        const event = (e.args?.event ?? e.args) as Record<string, unknown>;
        console.log(`replay after restart: ${s.run_id} ${String(e.event_id)}`);
        w.handle({ ...event, event_id: e.event_id }).then((r) => console.log(`replayed ${String(e.event_id)}: ${String(r.note ?? "").slice(0, 200)}`)).catch((err) => console.log(`replay failed: ${String(err).slice(0, 200)}`));
      }
    } catch (err) {
      console.log(`replay check failed for ${f}: ${String(err).slice(0, 200)}`);
    }
  }
}
console.log(`relay: connected loop started (${url}); data in ${dir}`);
