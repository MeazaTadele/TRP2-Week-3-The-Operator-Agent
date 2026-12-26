// The operator contract (Sim Hours "General operator front door", operator@1.0.0): Sim Hours opens
// a session with a brief, a goal and the world's MCP door tokens (start_session), delivers
// virtual-time events idempotently (deliver), asks for health and status (describe, status) and
// sends the kill-switch signal (stop).
//
// First version (discovery): every tool answers in the simplest honest way and every argument is
// kept on disk (runtime/simhours/sessions/<run>/), so the exact shapes are known before the agents
// are wired in. Idempotency: the same event id delivered twice is acted on once.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { obj, type Item, type Obj, type Reply } from "./relay.ts";

export const CONTRACT = { id: "operator", version: "1.0.0" };
export const AGENT = { name: "w3-operator", version: "0.2.0" };

// The tool and arguments of a call item, under whichever field the relay uses (Week 2 saw
// message_id, run_id, kind, sent_at, deadline, deadline_ms, delivery and tool on an item).
// Trying shapes against Check contract (the contract page is not readable from here).
const STATUS_SHAPE = (s: { stopped: boolean } | undefined): Obj => ({ state: !s ? "idle" : s.stopped ? "stopped" : "running" });
const DELIVER_SHAPE = (r: Obj): Obj => ({ event_id: String(r.event_id ?? ""), status: r.acted === false ? "deferred" : "handled", ...(r.duplicate ? { summary: "already handled (same event_id)" } : r.note ? { summary: String(r.note).slice(0, 2000) } : {}) });

export function toolOf(item: Item): string | undefined {
  const call = obj(item.call) ?? obj(item.request) ?? obj(item.payload) ?? obj(item.delivery);
  const name = item.tool ?? item.name ?? call?.tool ?? call?.name ?? obj(call?.params)?.name;
  return typeof name === "string" ? name : undefined;
}
export function argsOf(item: Item): Obj {
  const call = obj(item.call) ?? obj(item.request) ?? obj(item.payload) ?? obj(item.delivery);
  const nested = obj(item.arguments) ?? obj(item.args) ?? obj(item.input) ?? obj(call?.arguments) ?? obj(call?.args) ?? obj(call?.input) ?? obj(obj(call?.params)?.arguments);
  return nested ?? obj(item.delivery) ?? {};
}

type Session = { run_id: string; started_at: string; stopped: boolean; events_seen: string[]; start: Obj };

export function makeOperator(o: { dir: string; onSession?: (s: Session) => void; onEvent?: (s: Session, event: Obj) => Promise<Obj | void>; onStop?: (s: Session, args: Obj) => void; beforeAccept?: (s: Session) => Promise<void>; onWebhook?: (item: Item) => void; isHandled?: (s: Session, eventId: string) => boolean }) {
  const sessionsDir = join(o.dir, "sessions");
  mkdirSync(sessionsDir, { recursive: true });
  const sessions = new Map<string, Session>();
  const file = (run: string) => join(sessionsDir, `${run.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`);
  const load = (run: string): Session | undefined => {
    if (sessions.has(run)) return sessions.get(run);
    if (existsSync(file(run))) {
      const s = JSON.parse(readFileSync(file(run), "utf8")) as Session;
      sessions.set(run, s);
      return s;
    }
    return undefined;
  };
  const save = (s: Session) => writeFileSync(file(s.run_id), JSON.stringify(s, null, 2));

  const describe = (): Obj => ({
    contract: CONTRACT.id,
    contract_version: "1",
    name: AGENT.name,
    version: AGENT.version,
    description: "Operator agent that sells the owner's registered products (first: the Week 2 delivery harness). Test mode only.",
  });

  const tools: Record<string, (args: Obj, item: Item) => Promise<Obj>> = {
    describe: async () => describe(),
    start_session: async (args, item) => {
      const run = String(args.run_id ?? item.run_id ?? args.session_id ?? `run-${Date.now()}`);
      let s = load(run);
      if (!s) {
        s = { run_id: run, started_at: new Date().toISOString(), stopped: false, events_seen: [], start: args };
        save(s);
        o.onSession?.(s);
      }
      await o.beforeAccept?.(s);
      return { accepted: true, session_id: run };
    },
    deliver: async (args, item) => {
      const run = String(args.run_id ?? item.run_id ?? args.session_id ?? "");
      const s = load(run);
      const event = obj(args.event) ?? args;
      const eventId = String(event.event_id ?? event.id ?? args.event_id ?? args.idempotency_key ?? item.message_id ?? "");
      if (!s) return { accepted: true, duplicate: false, event_id: eventId, acted: false };
      // A repeat is answered as one only once the first copy was handled (or is being handled now):
      // a copy received just before this machine restarted, and never handled, is handled again.
      const seen = s.events_seen.includes(eventId);
      if (seen && (o.isHandled?.(s, eventId) ?? true)) return { accepted: true, duplicate: true, event_id: eventId };
      if (!seen) {
        s.events_seen.push(eventId);
        save(s);
        appendFileSync(file(run).replace(/\.json$/, ".events.jsonl"), JSON.stringify({ at: new Date().toISOString(), event_id: eventId, args }) + "\n");
      }
      if (s.stopped) return { accepted: true, acted: false, reason: "stopped by the kill switch" };
      // The deliver deadline is 60 s: past 50 s the answer is "deferred" and the work goes on.
      const work = o.onEvent?.(s, event) ?? Promise.resolve({});
      const result = await Promise.race([work.then((r) => r ?? {}), new Promise<Obj>((r) => setTimeout(() => r({ acted: false, note: "still working" }), 50_000))]);
      return { accepted: true, duplicate: false, event_id: eventId, ...result };
    },
    status: async (args, item) => {
      const run = String(args.run_id ?? item.run_id ?? args.session_id ?? "");
      const s = run ? load(run) : undefined;
      return STATUS_SHAPE(s);
    },
    stop: async (args, item) => {
      const run = String(args.run_id ?? item.run_id ?? args.session_id ?? "");
      const s = run ? load(run) : undefined;
      if (s) { s.stopped = true; save(s); o.onStop?.(s, args); }
      return { stopped: true };
    },
  };

  const handle = async (item: Item): Promise<Reply> => {
    const shaped = (name: string | undefined, out: Obj) => (name === "deliver" ? DELIVER_SHAPE(out) : out);
    if (item.kind === "health") return { output: describe() };
    if (item.kind === "webhook") { o.onWebhook?.(item); return { output: { ok: true } }; }
    if (item.kind === "probe") return { output: { ok: true } };
    const name = toolOf(item);
    const tool = name ? tools[name] : undefined;
    if (!tool) return { error: { code: "unknown_tool", message: `no tool ${name ?? "(none named)"}` } };
    return { output: shaped(name, await tool(argsOf(item), item)) };
  };
  return { handle, describe, sessions };
}
