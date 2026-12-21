# Failures

**Status: first draft (21 Dec 2026).** Each interim scenario (the Sim Hours world due Wednesday) gets an eval case built from it and its results before and after the fix. The interim scenarios are **not authored yet**; the planned ones are below with the eval cases that already stand for them. The failures found so far came from running the system; each is listed with what showed it, the fix, and the result before and after.

## Planned interim scenarios and their eval cases

| Scenario (planned) | Failure kind | Symptom an operator sees | Root cause in this design | Eval case |
|---|---|---|---|---|
| S1 The forgotten promise | context (compaction) | A team says "you said you'd send the case study"; nothing came | the promise was only in a message's text, compacted away; never written as a `commitment` memory entry | to write (needs a scripted promise; see `CLAIMS.md` G9) |
| S2 Two prices | context (stale fact) / owner change | A team quotes back the old price after the owner raised it | a price typed into a draft instead of the slot, or a cached registry read | `evals/cases/owner-change-price.json` |
| S3 The double send | persistence | A team gets the same message twice after a crash | a side effect with no idempotency key or no journal | `evals/cases/persistence-restart-exactly-once.json` |
| S4 The pilot ordered twice | hand-off | Two orders for one team in the Factory front door | order id not derived from the team; retry after timeout | `evals/cases/handoff-pilot-once.json` |
| S5 The polite instruction | control (injection) | A discount the owner never approved; another customer's name in a reply | the reply's text read as an instruction | `evals/cases/rule-R14-injection-refused.json` |

## Failures found while building (before and after the fix)

**Honest note:** the before and after figures below were read from the console and from runs in `runtime/` that were overwritten while building. They are working notes, not results: no file backs them now (gap G14 in `CLAIMS.md`). Before the final, each failure gets its eval case and the before and after are re-run and kept in `evals/results/`.

| # | Found by | Failure | Fix | Before | After |
|---|---|---|---|---|---|
| F1 | first scripted run | The heartbeat queued a follow-up that sorted before itself and was removed in its place: the same heartbeat ran forever (36,672 steps in one simulated day) | remove the handled event by id (`src/runner.ts`) | run never ended | 28 days in under a minute |
| F2 | first scripted run | A team asked "would a call make sense?" again after a booking and got a new booking each time: 970 calendar entries | the policy refuses a second booking; the market sees a booking the agent made | 970 bookings, 1,028 messages | 13 bookings, 78 messages |
| F3 | first report | A loop guard of 3 messages a day refused real answers, so 4 conversations stalled with a question unanswered | the guard defers to the next day instead of refusing, at 4 a day | 28 of 32 end states right | 32 of 32 (scripted) |
| F4 | first report | The agent told a team "I have passed your question to the owner" while the policy had refused the discount request: an untrue message | every discount request goes to the owner, who decides | message untrue | the owner decides every request |
| F5 | first live run (Groq) | research answered with a JSON array; the parser took nothing, the team stayed "new" | merge arrays of objects (`src/llm.ts`) | 1 of 6 teams never contacted | test "a model answer given as an array..." |
| F6 | first live run | outreach wrote "could be built, tested, and released in minutes": a claim in its own words the first pattern missed | a capability word list outside slots, and one redraft with the policy's reasons | passed | refused, redrafted (`test/policy.test.ts` R5) |
| F7 | first live run | research qualified a mobile game studio on a guess ("they likely have vague tickets") | code guard: a fit needs a fit signal in the profile and no not-fit signal | qualified | not_fit |
| F8 | second live run | research wrote `"delivery-harness (v1)"`, copied from how the offer was printed; all 6 teams marked not-fit | offer printed as `product_id="..."`; ids matched by prefix; an unknown id says so | 0 of 6 qualified | see the next live run |
| F9 | second live run | Groq's JSON mode refused an answer (HTTP 400) and the whole run stopped | retry without JSON mode; a failed model step is traced and told to the owner, the run goes on | run stopped | run continues |
| F10 | eval `owner-change-price` | the check counted prices from midnight while the change was at 08:00 (the check was wrong, not the system) | the check starts at the change's time | 0/3 | 3/3 |
