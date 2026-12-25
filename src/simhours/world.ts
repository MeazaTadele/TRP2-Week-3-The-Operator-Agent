// The world's MCP door: the services the agents work through in a Sim Hours run (mail, pipeline,
// calendar, approval queue, delivery). start_session gives its address and credentials; this file
// opens it and writes its tool list to the session folder, so the exact tools are on file.
// The credentials can be in the world block as headers, a token or named tokens; the raw block is
// kept in the session file (runtime/, never committed).
import { writeFileSync } from "node:fs";

import { McpClient, obj, type Obj } from "./relay.ts";

export function worldHeaders(world: Obj): Record<string, string> {
  const headers: Record<string, string> = {};
  const h = obj(world.headers) ?? obj(obj(world.mcp)?.headers);
  if (h) for (const [k, v] of Object.entries(h)) if (typeof v === "string") headers[k] = v;
  const token = world.token ?? world.run_token ?? world.operator_token ?? world.app_token ?? world.access_token;
  if (!headers.authorization && !headers.Authorization && typeof token === "string") headers.authorization = `Bearer ${token}`;
  return headers;
}

export function worldUrl(world: Obj): string | undefined {
  const url = world.mcp_url ?? obj(world.mcp)?.url;
  return typeof url === "string" && url.startsWith("https://") ? url : undefined;
}

export async function openWorld(world: Obj, toolsFile: string): Promise<McpClient | undefined> {
  const url = worldUrl(world);
  if (!url) return undefined; // Check contract sends a placeholder address
  const client = new McpClient(url, worldHeaders(world), "w3-operator-world");
  const tools = await client.listTools();
  writeFileSync(toolsFile, JSON.stringify({ url, at: new Date().toISOString(), tools }, null, 2));
  return client;
}
