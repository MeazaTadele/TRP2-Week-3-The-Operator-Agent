// The Sim Hours relay (transport: relay). Our process connects OUT to Sim Hours, so no public
// address is needed (the same choice as the Week 2 harness, its decision D15).
//
// Loop, from the relay server's own instructions:
//   endpoint_inbox_next (long-poll, wait_s <= 25) -> endpoint_inbox_ack -> do the work
//   -> endpoint_reply {message_id, output | error {code}} before the item's deadline.
// An item not answered or acknowledged comes again after 30 s with the same message_id: we answer
// each message_id once (first answer wins on the server too).
//
// No dependencies: the relay is a stateless JSON MCP server, so plain JSON-RPC over fetch works.
// Every raw item is written to runtime/<dir>/relay-items.jsonl so the exact shapes are on file.
// That file can hold the world's door tokens: runtime/ is never committed.
//
// Settings (.env, never committed): SIMHOURS_RELAY_KEY (required), SIMHOURS_RELAY_URL.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export type Obj = Record<string, unknown>;
export type Item = Obj & { message_id?: string; kind?: string; tool?: string; run_id?: string };
export type Reply = { output: Obj } | { error: { code: string; message?: string } };
export type ItemHandler = (item: Item) => Promise<Reply>;

const obj = (v: unknown): Obj | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined);

// A minimal MCP client for one server: initialize once, then tools/call. Accepts JSON or SSE.
export class McpClient {
  private id = 0;
  private session: string | undefined;
  private ready = false;
  private url: string;
  private headers: Record<string, string>;
  private name: string;
  constructor(url: string, headers: Record<string, string>, name = "w3-operator") {
    this.url = url;
    this.headers = headers;
    this.name = name;
  }

  private async rpc(method: string, params: Obj | undefined, timeoutMs: number): Promise<unknown> {
    const body: Obj = { jsonrpc: "2.0", method, ...(params ? { params } : {}) };
    const isNotification = method.startsWith("notifications/");
    if (!isNotification) body.id = ++this.id;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...this.headers,
      ...(this.session ? { "mcp-session-id": this.session } : {}),
      ...(this.ready ? { "mcp-protocol-version": "2025-03-26" } : {}),
    };
    const response = await fetch(this.url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const sid = response.headers.get("mcp-session-id");
    if (sid) this.session = sid;
    if (isNotification) return undefined;
    const text = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
    const parsed = parseRpc(text);
    if (parsed.error) throw new Error(`rpc ${method}: ${JSON.stringify(parsed.error).slice(0, 300)}`);
    return parsed.result;
  }

  async init(): Promise<void> {
    if (this.ready) return;
    await this.rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: this.name, version: "0.1.0" } }, 30_000);
    this.ready = true;
    await this.rpc("notifications/initialized", undefined, 10_000).catch(() => undefined);
  }

  async listTools(): Promise<Obj[]> {
    await this.init();
    const r = obj(await this.rpc("tools/list", {}, 30_000));
    return (r?.tools as Obj[]) ?? [];
  }

  // Calls a tool. Returns the structured content when given, else the first text block parsed as
  // JSON when it is JSON, else {text}. An isError answer throws with its text.
  async call(name: string, args: Obj, timeoutMs = 60_000): Promise<Obj> {
    await this.init();
    const r = obj(await this.rpc("tools/call", { name, arguments: args }, timeoutMs)) ?? {};
    const content = (r.content as Obj[] | undefined) ?? [];
    const text = content.filter((c) => c.type === "text").map((c) => String(c.text)).join("\n");
    if (r.isError) throw new Error(`${name}: ${text.slice(0, 500)}`);
    const structured = obj(r.structuredContent);
    if (structured) return structured;
    try {
      const j = JSON.parse(text);
      return obj(j) ?? { value: j };
    } catch {
      return { text };
    }
  }
}

function parseRpc(text: string): { result?: unknown; error?: unknown } {
  const t = text.trim();
  if (t.startsWith("{")) return JSON.parse(t);
  // SSE: take the last "data:" line that holds a JSON-RPC answer.
  const lines = t.split("\n").filter((l) => l.startsWith("data:"));
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const j = JSON.parse(lines[i].slice(5).trim());
      if (j && (j.result !== undefined || j.error !== undefined)) return j;
    } catch { /* not JSON */ }
  }
  throw new Error(`unreadable answer: ${t.slice(0, 200)}`);
}

export type RelayOptions = { url: string; key: string; dir: string; handle: ItemHandler; pollers?: number; log?: (s: string) => void };

// Runs the loop until stop(). Each message_id is handled once; a repeat while in flight waits for
// the first answer, a repeat after it gets the same answer again.
export function startRelay(o: RelayOptions): { stop: () => void } {
  mkdirSync(o.dir, { recursive: true });
  const log = o.log ?? ((s: string) => console.log(`[relay ${new Date().toISOString()}] ${s}`));
  const client = new McpClient(o.url, { authorization: `Bearer ${o.key}` });
  const answers = new Map<string, Promise<Reply>>();
  let stopped = false;
  const record = (file: string, row: Obj) => appendFileSync(join(o.dir, file), JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n");

  const handleOne = async (item: Item) => {
    const id = String(item.message_id ?? "");
    record("relay-items.jsonl", { item });
    if (!id) return;
    await client.call("endpoint_inbox_ack", { message_id: id }).catch((e) => log(`ack ${id} failed: ${String(e).slice(0, 200)}`));
    let p = answers.get(id);
    const repeat = Boolean(p);
    if (!p) {
      p = o.handle(item).catch((e): Reply => ({ error: { code: "internal_error", message: String(e?.message ?? e).slice(0, 500) } }));
      answers.set(id, p);
    }
    const reply = await p;
    const sent = await client.call("endpoint_reply", { message_id: id, ...reply }).catch((e) => ({ failed: String(e).slice(0, 300) }));
    record("relay-replies.jsonl", { message_id: id, kind: item.kind, tool: item.tool, repeat, reply, server: sent });
    log(`${item.kind}${item.tool ? ` ${item.tool}` : ""} ${id.slice(0, 8)} -> ${"error" in reply ? `error ${reply.error.code}` : "ok"}${repeat ? " (repeat)" : ""}`);
  };

  const poller = async (n: number) => {
    let failures = 0;
    while (!stopped) {
      try {
        const r = await client.call("endpoint_inbox_next", { wait_s: 20 }, 40_000);
        failures = 0;
        const items = (Array.isArray(r.items) ? r.items : r.item ? [r.item] : r.message_id ? [r] : []) as Item[];
        for (const item of items) void handleOne(item);
      } catch (e) {
        failures++;
        const wait = Math.min(30_000, 1000 * 2 ** Math.min(failures, 5));
        log(`poller ${n}: ${String(e).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").slice(0, 160)}; retry in ${wait / 1000}s`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  };
  void client.listTools().then((t) => record("relay-tools.jsonl", { tools: t })).catch(() => undefined);
  for (let i = 0; i < (o.pollers ?? 2); i++) void poller(i);
  return { stop: () => { stopped = true; } };
}

export { obj };
