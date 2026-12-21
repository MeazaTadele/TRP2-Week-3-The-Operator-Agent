// Live-model mistakes, replayed on the scripted model so an eval case can show a failure found in
// a live trace before and after its fix, on every trial. Each quirk copies what a live model did
// at one step of a kept live run (the case's `source` names the step). The scripted model alone
// never makes these mistakes, so without the quirk the case would pass for the wrong reason.
import type { ChatFn } from "../src/llm.ts";

export type Quirk =
  // The model call fails (as Groq's HTTP 429 did) the first time an agent sees a matching trigger.
  | { kind: "fail_once"; agent: string; trigger_matches: string; error: string }
  // The model writes a message body differently: the first match of `pattern` becomes `replace_with`.
  // On the first turn only, unless `every_turn`: a redraft after the policy's refusal is left as the
  // scripted model writes it, as a live model given the policy's reasons would be expected to.
  | { kind: "rewrite_message"; agent: string; body_matches: string; pattern: string; replace_with: string; every_turn?: boolean };

export function withQuirks(chat: ChatFn, quirks: Quirk[]): ChatFn {
  const failed = new Set<string>();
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
    const result = await chat(messages, meta, options);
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
