// Model calls. Two kinds of model answer the executor:
//   live      an OpenAI-compatible chat API (Groq by default, OpenRouter as a fallback),
//   scripted  deterministic rules in src/scripted.ts, used for tests, evals and offline runs.
// Which provider and model each agent uses is in its registry entry; RUN_MODE=scripted makes
// every agent scripted for a run.
//
// Cost: the price per token is read from the provider's own model list (Groq's /models answer
// carries it) and saved with its fetch time in runtime/prices.json, so every cost figure comes
// from a file, never from a number typed here.
import { join } from "node:path";

import { readJson, writeJson } from "./util.ts";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type Usage = { input_tokens: number; output_tokens: number };
export type ChatResult = { text: string; usage: Usage; model: string; provider: string; cost_usd: number | null; finish_reason?: string };
export type ChatMeta = { agent_id: string; event: unknown; data: Record<string, unknown> };
export type ChatFn = (messages: ChatMessage[], meta: ChatMeta, options: { max_tokens: number; model: string; provider: string }) => Promise<ChatResult>;

const PROVIDERS: Record<string, { base_url: string; key_env: string }> = {
  groq: { base_url: "https://api.groq.com/openai/v1", key_env: "GROQ_API_KEY" },
  openrouter: { base_url: "https://openrouter.ai/api/v1", key_env: "OPENROUTER_API_KEY" },
};

type PriceTable = { fetched_at: string; source: string; prices: Record<string, { input_per_token: number; output_per_token: number }> };

export async function loadPrices(runtimeDir: string, provider = "groq"): Promise<PriceTable | undefined> {
  const file = join(runtimeDir, `prices-${provider}.json`);
  const cached = readJson<PriceTable | null>(file, null as never);
  if (cached) return cached;
  const p = PROVIDERS[provider];
  if (!p) return undefined;
  try {
    const response = await fetch(`${p.base_url}/models`, { headers: { authorization: `Bearer ${process.env[p.key_env] ?? "proxy-injected"}` }, signal: AbortSignal.timeout(15_000) });
    const body = (await response.json()) as { data?: { id: string; pricing?: { prompt?: string; completion?: string } }[] };
    const prices: PriceTable["prices"] = {};
    for (const model of body.data ?? []) {
      if (model.pricing?.prompt && model.pricing.completion) prices[model.id] = { input_per_token: Number(model.pricing.prompt), output_per_token: Number(model.pricing.completion) };
    }
    const table = { fetched_at: new Date().toISOString(), source: `${p.base_url}/models`, prices };
    writeJson(file, table);
    return table;
  } catch {
    return undefined;
  }
}

export function liveChat(runtimeDir: string): ChatFn {
  const tables = new Map<string, PriceTable | undefined>();
  return async (messages, _meta, options) => {
    const p = PROVIDERS[options.provider];
    if (!p) throw new Error(`unknown provider ${options.provider}`);
    if (!tables.has(options.provider)) tables.set(options.provider, await loadPrices(runtimeDir, options.provider));
    let lastError = "";
    let jsonMode = true;
    for (let attempt = 1; attempt <= 7; attempt++) {
      const response = await fetch(`${p.base_url}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${process.env[p.key_env] ?? "proxy-injected"}` },
        body: JSON.stringify({ model: options.model, messages, max_tokens: options.max_tokens, temperature: 0.2, ...(jsonMode ? { response_format: { type: "json_object" } } : {}) }),
        signal: AbortSignal.timeout(90_000),
      }).catch((error: Error) => ({ ok: false, status: 0, json: async () => ({ error: { message: error.message } }) }) as unknown as Response);
      const body = (await response.json().catch(() => ({}))) as {
        choices?: { message?: { content?: string }; finish_reason?: string }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        error?: { message?: string };
      };
      // A cut-off answer comes back as a success; only finish_reason "length" (or no text) gives it
      // away (tutor's note, 26 Dec). Ask again with a higher output limit.
      if (response.ok && (body.choices?.[0]?.finish_reason === "length" || !body.choices?.[0]?.message?.content)) {
        lastError = `cut off (finish_reason ${body.choices?.[0]?.finish_reason ?? "none"}, ${options.max_tokens} tokens)`;
        options = { ...options, max_tokens: Math.min(6000, options.max_tokens * 2) };
        if (attempt >= 3) break;
        continue;
      }
      if (response.ok) {
        const usage = { input_tokens: body.usage?.prompt_tokens ?? 0, output_tokens: body.usage?.completion_tokens ?? 0 };
        const price = tables.get(options.provider)?.prices[options.model];
        return {
          text: body.choices?.[0]?.message?.content ?? "",
          usage,
          model: options.model,
          provider: options.provider,
          finish_reason: body.choices?.[0]?.finish_reason,
          cost_usd: price ? usage.input_tokens * price.input_per_token + usage.output_tokens * price.output_per_token : null,
        };
      }
      lastError = `HTTP ${response.status} ${body.error?.message ?? ""}`.slice(0, 300);
      // Groq's JSON mode refuses some answers (HTTP 400 "Failed to validate JSON"): ask again
      // without it; parseJsonObject copes with prose around the object.
      if (response.status === 400 && /json/i.test(lastError) && jsonMode) {
        jsonMode = false;
        continue;
      }
      // Rate limits and overloads: wait and try again. Anything else: give up now.
      if (![0, 429, 500, 502, 503].includes(response.status)) break;
      // A daily limit (graded run 4: Groq's free tier, "tokens per day", "try again in 20m") does not
      // pass in a few seconds: give up at once, so the caller can use the other provider.
      if (response.status === 429 && /per day|\bTPD\b|\bRPD\b|daily|try again in \d+m/i.test(lastError)) break;
      // Live slice v2 (21 Dec): a 429 outlasted three short waits and a prospect's pilot
      // request was dropped (F11). Wait as long as the provider says, plus a margin.
      const asked = Number(response.headers?.get?.("retry-after")) || Number(/try again in ([\d.]+)s/i.exec(lastError)?.[1]);
      const waitMs = asked > 0 ? Math.min(60_000, asked * 1000 + 1500) : 2000 * attempt * attempt;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    throw new Error(`${options.provider}/${options.model}: ${lastError}`);
  };
}

// Pull the first JSON object out of a model's answer (models sometimes wrap it in prose).
// Some models answer with an array of objects (live run, 21 Dec: research returned
// [{reason, actions}, {memory}]); the objects are merged, arrays concatenated.
function merge(value: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(value)) {
    const out: Record<string, unknown> = {};
    for (const part of value) {
      if (!part || typeof part !== "object" || Array.isArray(part)) continue;
      for (const [k, v] of Object.entries(part as Record<string, unknown>)) out[k] = Array.isArray(out[k]) && Array.isArray(v) ? [...(out[k] as unknown[]), ...v] : (out[k] ?? v);
    }
    return Object.keys(out).length ? out : undefined;
  }
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

export function parseJsonObject(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim().replace(/^```(json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return merge(JSON.parse(trimmed));
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return merge(JSON.parse(trimmed.slice(start, end + 1)));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}
