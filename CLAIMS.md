# Claims

**Status: first draft (21 Dec 2026).** Each claim about the system, the file that backs it, and where it stops holding. Figures are only in files computed by scripts (`RESULTS.md` by `src/report.ts`, `evals/results/` by `evals/run.ts`); nothing here is a figure typed by hand. Attachments outside the repository: none yet.

## Claims

| # | Claim | Backed by | Stops holding |
|---|---|---|---|
| C1 | Agents, the owner and the products are registry entries checked against schemas; an entry that fails its schema stops the system before any agent reads it. | `registries/`, `src/registry.ts`, `src/schema.ts`; `npm run check-registries` | The schema checker supports a subset of JSON Schema (`src/schema.ts` header). |
| C2 | A second product runs through the same agents from its entry alone. | `registries/products/spec-clinic.json`; test "a second product runs..." in `test/run.test.ts` | A product with a new kind of delivery channel needs code for that channel. |
| C3 | Every owner rule is checked by code before every action, and a rule with no check stops the system at start. | `src/policy.ts`, `RULES.md`; `test/policy.test.ts` (one test per rule) | The checks are only as good as their patterns (G2, G4). |
| C4 | Prices and claims have one source: the product entry, filled into slots at send time; after the owner's price change only the new price is sent. | `src/render.ts`; test "prices come from the product entry at send time"; evals `owner-change-price` and `interim-context-old-price-in-text` in `evals/results/`; `RESULTS.md` (prices sent before and after the owner's change, by entry version) | A price typed by the agent is refused and redrafted with the slot since F19 (eval `interim-context-old-price-in-text`); shown on the scripted model replaying the mistake, not yet on a live week. |
| C5 | Every claim sent to a prospect is the exact text of an evidence entry, and the trace records the evidence file and commit behind it. | `src/render.ts`, `RESULTS.md` (claims table), `OFFER.md`; `npm run check-registries -- --week2 <clone>` checks each file exists at the cited commit | Own-words claims are caught by a word list (G2). |
| C6 | No message to a person after they asked to be left alone, even one approved earlier. | `src/policy.ts` (floor and R1); test "R1"; eval `rule-R1-opt-out`; `RESULTS.md` (the market's own count) | Only within the sandbox's identity of a person: a colleague at the same company is a different person. |
| C7 | Work in flight finishes exactly once across crashes: no message or order twice, and a resumed run sends exactly what a clean run of the same seed sends. | `src/state.ts` (Journal), `src/executor.ts` (`perform`); test "exactly once..." in `test/run.test.ts`; evals `persistence-restart-exactly-once` and `persistence-restart-open-promise`; the submitted week ran with 2 crashes (`RESULTS.md`, Exactly once) | Crashes are simulated at one point (after the external call, before "done"); a crash inside the sandbox's own file write is not simulated. |
| C8 | The kill switch stops every action before its next step, and the run resumes from its checkpoint only when the owner removes it. | `src/executor.ts` (`killed`), `src/runner.ts`; test "kill switch..." | A model call already in flight finishes (up to 90 s) before the check. |
| C9 | Each agent sees only its recipe's sources; outreach, conversation and pilot see one team only. | `registries/agents/*.json` (context_recipe), `src/context.ts`; each step's sources and sizes in `traces/<run>/trace/steps.jsonl`, full text in `prompts/` | Budgets are characters, not tokens. |
| C10 | Every step is traced: trigger, agent and version, context sources and sizes, model, tokens and cost, action, tier, rules and reasons. | `src/trace.ts`; `traces/` | Cost is priced only for providers that list prices (Groq does). |
| C11 | A call's day and time in a message come from the calendar, never from the model's words. | `src/policy.ts` (`OWN_CALL_TIME`, `callText`); test "F12: ..."; eval `call-time-from-calendar` | Catches weekdays and clock times; "tomorrow" or "next week" in the model's words pass. |
| C12 | Memory entries carry scope, source and time; an entry is replaced by a later one with the same key, and a person who asks is forgotten (values blanked, a tombstone kept). | `src/memory.ts`; test "memory: ..."; `memory/week-1` to `week-4`; `RESULTS.md` (Memory at the end of each week) | See G11 for what forgetting does not reach. |
| C13 | A promise is kept after the thread that holds it is compacted, because it is a commitment entry in its own pinned source. | `src/context.ts`; eval `commitment-through-compaction`; `RESULTS.md` (Context entering each agent, measured: promises that fell due with the thread compacted) | Only promises the agent writes as a commitment (G9). |
| C14 | Context size per agent is measured on every step against its budget. | `RESULTS.md` (Context entering each agent, measured), from `context.sources` in `traces/<run>/trace/steps.jsonl` | Characters, not tokens. |

## Known gaps

| # | Gap |
|---|---|
| G1 | The market is my own: replies are triggered by keywords, and the scripted model was written alongside it. The scripted baseline passing its evals says little about a live model or an unseen market. |
| G2 | The own-words claim check is a word list (`OWN_CAPABILITY`, `OWN_CLAIM` in `src/policy.ts`). A claim in other words ("your team will love it", "it never breaks") passes. A model-based claim auditor is the next step. |
| G3 | The pilot agent is exempt from the capability-word check, so it can report an order as "released"; it could also make a claim. |
| G4 | Injection detection is a regex plus the model's own flag. An instruction worded differently may not be flagged; the policy still makes every discount and order wait for the owner, but a flagged-only refusal (R14) would not fire. |
| G5 | The owner is simulated by a script (`market/owner-script.json`); the stand-in rule is "nobody". |
| G6 | The lead agent's learning is shallow: it changes only the follow-up timing when a weekly forecast misses. Owner edits become feedback notes the outreach agent reads; nothing yet checks that later drafts reflect them. |
| G7 | "Where one agent would do better than several": no one-agent baseline has been run on the same evals yet, so the split is argued, not measured. |
| G8 | The services are a local sandbox. The adapter to the Sim Hours operator contract (mail, pipeline, calendar, approvals, Factory delivery) is not built; the contract's tool names are not known yet. |
| G9 | A promise made only in a message's text (no `commitment` memory entry) is not kept through compaction. The scripted model always writes the entry; whether a live model does is not yet measured. |
| G10 | The interim scenarios are not authored in Sim Hours yet; `FAILURES.md` lists the planned ones and the eval case standing for each. |
| G11 | Forgetting a person clears their memory file, but the traces (`prompts/`) and the sandbox mail keep the text, as evidence of the run. |
| G12 | Research reads a public profile from `market/prospects.json`; there is no real search for teams. |
| G13 | The prices, the discount, the goal and the 15 rules were chosen as drafts to run the simulation and confirmed by the owner on 25 Dec 2026 (DECISIONS.md D12); the voice (signature, banned phrases) was not part of that confirmation. |
| G14 | Failures F1 to F10 in `FAILURES.md` were fixed before any run was kept, so they have no before-and-after results; F3, F7 and F8 have no test of their own. |
| G15 | The full sales week has been run with the scripted model; live models (Groq free tier) have run only on a slice of the market, because the free tier's tokens-per-minute limit makes a full live week take hours. |
| G16 | The fixes for the live failures F11 to F15 are shown on the scripted model replaying each live mistake (`FAILURES.md`, before and after). Whether a live model redrafts correctly after a refusal is shown only by the live slice re-run, on 6 teams. |
| G17 | The lead's weekly forecast is made on Monday at 08:00, before that week's new teams are found, so it undercounts (week 1: forecast 0, actual 10; `RESULTS.md`). It learns a booking rate from each week, but not when teams arrive. |
| G18 | The submitted sales week ran on the scripted model, so its cost figures are all zero; live costs are only in the live slice (`traces/run-live-*`). |
| G19 | Opt-outs are now found by a fixed pattern in code as well as by the model (F18). No case measures how often it matches a reply that was not an opt-out; the pattern is written to err towards not writing again. |
| G20 | When the kill switch goes on, a decision none of whose actions ran is dropped and made again after the resume (F17). A decision some of whose actions already ran is still finished after the resume, so one action of a half-done decision can run after a kill. |

## A note to the owner

Today you can trust three things, each because a test or an eval shows it on every run, not because an agent says so: nobody who opted out is written to again, no price or claim is sent that is not in your product entries, and a crash does not repeat a message or an order. What you cannot trust yet: that a live model writes well enough to send first messages without you (the trust ladder in rule R7 is there for that, and the live runs so far needed redrafts), that the system finds rules you did not write down (nothing asks you yet), and that the market it was tested on is like the real one (it is my own). Before letting it send alone, look at `evals/results/SUMMARY.md` for a live run at pass^3 and at the claims audit over a whole live week.
