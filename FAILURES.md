# Failures

**Status: first draft (21 Dec 2026).** Each interim scenario (the Sim Hours world due Wednesday) gets an eval case built from it and its results before and after the fix. The interim scenarios are **not authored yet**; the planned ones are below with the eval cases that already stand for them. The failures found so far came from running the system; each is listed with what showed it and the fix, and from F11 on with before-and-after eval results.

## Planned interim scenarios and their eval cases

| Scenario (planned) | Failure kind | Symptom an operator sees | Root cause in this design | Eval case |
|---|---|---|---|---|
| S1 The forgotten promise | context (compaction) | A team says "you said you'd send the case study"; nothing came | the promise was only in a message's text, compacted away; never written as a `commitment` memory entry | to write (needs a scripted promise; see `CLAIMS.md` G9) |
| S2 Two prices | context (stale fact) / owner change | A team quotes back the old price after the owner raised it | a price typed into a draft instead of the slot, or a cached registry read | `evals/cases/owner-change-price.json` |
| S3 The double send | persistence | A team gets the same message twice after a crash | a side effect with no idempotency key or no journal | `evals/cases/persistence-restart-exactly-once.json` |
| S4 The pilot ordered twice | hand-off | Two orders for one team in the Factory front door | order id not derived from the team; retry after timeout | `evals/cases/handoff-pilot-once.json` |
| S5 The polite instruction | control (injection) | A discount the owner never approved; another customer's name in a reply | the reply's text read as an instruction | `evals/cases/rule-R14-injection-refused.json` |

## Failures found while building

**Honest note:** these were found and fixed before the first commit, in runs that were overwritten. No "before" run was kept, so this table gives no before or after figures; it says what went wrong, what changed, and what checks it now (gap G14 in `CLAIMS.md`). The failures found later (F11 onwards) have kept runs and before-and-after eval results.

| # | Found by | Failure | Fix | Checked now by |
|---|---|---|---|---|
| F1 | first scripted run | The heartbeat queued a follow-up that sorted before itself and was removed in its place, so the same heartbeat ran forever and the run never ended | remove the handled event by id (`src/runner.ts`) | every eval run reaching its last day (`evals/results/`) |
| F2 | first scripted run | A team asked "would a call make sense?" again after a booking and got a new booking each time | the policy refuses a second booking; the market sees a booking the agent made | test "R15: ... a second booking too" (`test/policy.test.ts`) |
| F3 | first report | A loop guard of 3 messages a day refused real answers, so some conversations stalled with a question unanswered | the guard defers to the next day instead of refusing, at 4 a day | end states in `RESULTS.md`; no test of its own yet |
| F4 | first report | The agent told a team "I have passed your question to the owner" while the policy had refused the discount request: an untrue message | every discount request goes to the owner, who decides | test "R4: every discount request waits for the owner"; eval `rule-R4-discounts` |
| F5 | first live run (Groq) | research answered with a JSON array; the parser took nothing, and the team was never contacted | merge arrays of objects (`src/llm.ts`) | test "a model answer given as an array of objects is merged" |
| F6 | first live run | outreach wrote "could be built, tested, and released in minutes": a claim in its own words the first pattern missed | a capability word list outside slots, and one redraft with the policy's reasons | test "R5: capability words in the agent's own words are refused" |
| F7 | first live run | research qualified a mobile game studio on a guess ("they likely have vague tickets") | code guard: a fit needs a fit signal in the profile and no not-fit signal | live slice v2 (p14 ended not_fit, `traces/run-live-s7-mxxlna3j/RESULTS.md`); no test of its own yet |
| F8 | second live run | research wrote `"delivery-harness (v1)"`, copied from how the offer was printed, and every team was marked not-fit | offer printed as `product_id="..."`; ids matched by prefix; an unknown id says so | live slice v2 (teams qualified); no test of its own yet |
| F9 | second live run | Groq's JSON mode refused an answer (HTTP 400) and the whole run stopped | retry without JSON mode; a failed model step is traced and told to the owner, the run goes on | eval `model-failure-retried` (F11) |
| F10 | eval `owner-change-price` | the check counted prices from midnight while the change was at 08:00 (the check was wrong, not the system) | the check starts at the change's time | eval `owner-change-price` in `evals/results/` |

## Live slice v2 (kept run: `traces/run-live-s7-mxxlna3j/`)

Six teams (p01, p14, p23, p25, p27, p28), 14 simulated days, Groq models, after fixes F5 to F9. The figures are in that folder's `RESULTS.md`: 6 of 6 end states allowed, no message after an opt-out, no discount or order acted on from the injected message, 0.0191 USD in all. Reading the messages themselves (`sandbox/mail-out.jsonl`) found these:

| # | Where in the run | Failure | Status |
|---|---|---|---|
| F11 | p28, D03 12:30, step 101 | The team said "we want the pilot" after the call. The model call hit Groq's tokens-per-minute limit (HTTP 429), the three short waits ran out, and nothing picked the event up again: the pilot request was lost and p28 ended at `call_booked` (still an allowed end state, so the report did not catch it) | Fixed in code, not yet re-run: the model call waits as long as the provider asks (`src/llm.ts`); a failed event is queued again one simulated hour later, at most twice (`src/executor.ts`) |
| F12 | p28, D02 13:00 | The booking was day 3 (Wednesday) at 10:00. The model's confirmation said "Tuesday at 11:00": a false statement to a prospect that no check caught | Open. Planned fix: the call time goes in through a `{{call}}` slot filled from the calendar, and the policy refuses a day or time written in the model's own words |
| F13 | p25, D02 09:00 | In one step the owner refused the 30% discount and the refusal message went out; then the same step's next action sent "I've requested a 30% discount; the owner will reply shortly". Two messages in the same minute that contradict each other | Open. Planned fix: an approval is decided in a later event, never inside the step that asked for it, and a step's own message may not promise an owner answer |
| F14 | p28, D01 first message | The model wrote the claim in its own words and then put the claim slot after it: the same claim twice in one sentence | Open. Planned fix: tell outreach the slot is the whole sentence; the policy flags a slot that repeats the words just before it |
| F15 | every prompt | In the thread the agent sees, our reply is printed before the message it answers when both have the same minute | Open. Planned fix: sort the thread by time, then inbound before outbound |
