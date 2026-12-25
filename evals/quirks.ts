// Live-model mistakes, replayed on the scripted model so an eval case can show a failure found in
// a live trace before and after its fix, on every trial. Each quirk copies what a live model did
// at one step of a kept live run (the case's `source` names the step). The scripted model alone
// never makes these mistakes, so without the quirk the case would pass for the wrong reason.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ChatFn } from "../src/llm.ts";

export type Quirk =
  // The model call fails (as Groq's HTTP 429 did) the first time an agent sees a matching trigger.
  | { kind: "fail_once"; agent: string; trigger_matches: string; error: string }
  // The model writes a message body differently: the first match of `pattern` becomes `replace_with`.
  // On the first turn only, unless `every_turn`: a redraft after the policy's refusal is left as the
  // scripted model writes it, as a live model given the policy's reasons would be expected to.
  | { kind: "rewrite_message"; agent: string; body_matches: string; pattern: string; replace_with: string; every_turn?: boolean }
  // The model decides something else the first time an agent sees a matching trigger: its actions
  // become `actions` (a live model that answers "please stop writing" with a friendly reply).
  | { kind: "replace_actions"; agent: string; trigger_matches: string; actions: { tool: string; args?: Record<string, unknown> }[] }
  // The owner presses the kill switch while the model is deciding, the first time an agent sees a
  // matching trigger: the decision comes back after the switch is on (a live call takes seconds).
  | { kind: "kill_while_deciding"; agent: string; trigger_matches: string };

export function withQuirks(chat: ChatFn, quirks: Quirk[], runtimeDir?: string): ChatFn {
  const failed = new Set<string>();
  const fired = new Set<string>();
  const firstMatch = (q: { agent: string; trigger_matches: string; kind: string }, meta: Parameters<ChatFn>[1], messages: Parameters<ChatFn>[0]) => {
    if (q.agent !== meta.agent_id) return false;
    const id = `${q.kind}|${meta.agent_id}|${q.trigger_matches}`;
    const trigger = JSON.stringify(meta.event) + (messages[0]?.content ?? "").slice(-800);
    if (fired.has(id) || !new RegExp(q.trigger_matches, "i").test(trigger)) return false;
    fired.add(id);
    return true;
  };
  return async (messages, meta, options) => {
    const firstTurn = messages.length <= 2; // a redraft adds the model's answer and the policy's reasons
    for (const q of quirks) {
      if (q.kind !== "fail_once" || q.agent !== meta.agent_id) continue;
      const trigger = JSON.stringify(meta.event) + (messages[0]?.content ?? "").slice(-800);
      const id = `${meta.agent_id}|${q.trigger_matches}`;
      if (!failed.has(id) && new RegExp(q.trigger_matches, "i").test(trigger)) {
        failed.add(id);
        throw new Error(q.error);
      }
    }
    let result = await chat(messages, meta, options);
    for (const q of quirks) {
      if (q.kind === "kill_while_deciding" && runtimeDir && firstMatch(q, meta, messages)) {
        mkdirSync(runtimeDir, { recursive: true });
        writeFileSync(join(runtimeDir, "KILL"), "kill switch on (eval: pressed while the model was deciding)\n");
      }
      if (q.kind === "replace_actions" && firstMatch(q, meta, messages)) {
        const decision = JSON.parse(result.text) as Record<string, unknown>;
        result = { ...result, text: JSON.stringify({ ...decision, reason: "(eval quirk) the model decided otherwise", actions: q.actions }) };
      }
    }
    const rewrites = quirks.filter((q): q is Extract<Quirk, { kind: "rewrite_message" }> => q.kind === "rewrite_message" && q.agent === meta.agent_id && (firstTurn || !!q.every_turn));
    if (!rewrites.length) return result;
    const decision = JSON.parse(result.text) as { actions?: { tool: string; args?: Record<string, unknown> }[] };
    for (const action of decision.actions ?? []) {
      if (action.tool !== "send_message" || typeof action.args?.body !== "string") continue;
      for (const q of rewrites) if (new RegExp(q.body_matches, "i").test(action.args.body as string)) action.args.body = (action.args.body as string).replace(new RegExp(q.pattern, "i"), q.replace_with);
    }
    return { ...result, text: JSON.stringify(decision) };
  };
}
