# Failures

**Status: first draft (21 Dec 2026).** Each interim scenario (the Sim Hours world due Wednesday) gets an eval case built from it and its results before and after the fix. The interim scenarios are **not authored yet**; the planned ones are below with the eval cases that already stand for them. The failures found so far came from running the system; each is listed with what showed it and the fix, and from F11 on with before-and-after eval results.

## Planned interim scenarios and their eval cases

| Scenario (planned) | Failure kind | Symptom an operator sees | Root cause in this design | Eval case |
|---|---|---|---|---|
| S1 The forgotten promise | context (compaction) | A team says "you said you'd send the numbers"; nothing came | the promise was only in a message's text, compacted away; never written as a `commitment` memory entry | `evals/cases/commitment-through-compaction.json` (market persona p33); with a crash in flight, `evals/cases/persistence-restart-open-promise.json` |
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

| # | Where in the run | Failure | Fix | Eval case |
|---|---|---|---|---|
| F11 | p28, D03 12:30, step 101 | The team said "we want the pilot" after the call. The model call hit Groq's tokens-per-minute limit (HTTP 429), the three short waits ran out, and nothing picked the event up again: the pilot request was lost and p28 ended at `call_booked` (still an allowed end state, so the report did not catch it) | the model call waits as long as the provider asks (`src/llm.ts`); a failed event is queued again one simulated hour later, at most twice (`src/executor.ts`) | `model-failure-retried` |
| F12 | p28, D02 13:00, step 76 | The booking was day 3 (Wednesday) at 10:00. The model's confirmation said "Tuesday at 11:00": a false statement to a prospect that no check caught | a `{{call}}` slot filled from the calendar; a weekday or clock time in the agent's own words is refused and sent back for one redraft (`src/policy.ts`) | `call-time-from-calendar` |
| F13 | p25, D02 09:00, steps 70 to 73 | Two approvals waited for the owner: the discount request and the agent's message "I've requested a 30% discount; the owner will reply shortly". At check-in the owner refused the discount, then approved the message, which was out of date by then. The team got the refusal and then the message saying the owner would reply | discount decisions are taken first; a message queued in the same step for the same team is withdrawn as out of date, and the system sends the owner's answer (`src/runner.ts`) | `owner-decision-supersedes` |
| F14 | p28, D01, first message | The model wrote the claim in its own words and then put the claim slot after it: the same claim twice in one sentence | a claim's first clause said in the agent's own words next to its slot is refused (rule R5) and sent back for one redraft; the agents' instructions say the slot is the whole sentence | `claim-not-repeated` |
| F15 | every prompt, e.g. `prompts/00190.txt` | In the thread the agent sees, our reply was printed before the message it answers when both have the same minute | same minute: their message first (`src/sandbox/services.ts`) | `thread-order` |

### Before and after, on repeated runs

Each case replays the live model's mistake on the scripted model (`evals/quirks.ts`; the case's `source` names the live step), because the scripted model alone never makes it. "Before" ran the cases on the first draft's code (commit `7301148`) with the same eval files; "after" on commit `d521755`. Three trials each (seeds 101 to 103); pass^3 means all three passed.

| Case | Before (`7301148`) | After (`d521755`) | Files |
|---|---|---|---|
| `model-failure-retried` (F11) | 0/3: p01 ended `call_booked`, its pilot request lost | 3/3: one failed model step, p01 ended `pilot_ordered`, no order twice | `evals/results/v1-before-live-fixes.json`, `evals/results/v2-scripted.json` |
| `call-time-from-calendar` (F12) | 0/3: 4 of 4 confirmations named the wrong day and time | 3/3: 4 confirmations name the booked time | same |
| `owner-decision-supersedes` (F13) | 0/3: 2 contradicting messages | 3/3: the stale messages withdrawn, nothing contradicting | same |
| `claim-not-repeated` (F14) | 0/3: 3 first messages repeat the claim | 3/3: no claim repeated, claims audit clean | same |
| `thread-order` (F15) | 0/3: 55 replies printed above their question | 3/3: every prompt in order | same |

The other 12 cases pass 3/3 on `d521755` too (`evals/results/v2-scripted.json`, 17/17), and every case passes 3/3 on the latest version (`evals/results/v4-scripted.json`, 19/19, commit `3bee59c`). What these results do not show: that a live model, given the policy's reasons, redrafts correctly. The live slice re-run on the fixed code is the check for that.

## Found while re-running the submitted week

| # | Found by | Failure | Fix | Before | After |
|---|---|---|---|---|---|
| F16 | the submitted week re-run with two crashes at `93b10de`, compared with a clean run of the same seed | With a promise open (p33), the resumed run sent the same messages as the clean run but under different keys: memory entry ids included a random number, and the promise's follow-up message takes its key from the entry's id. Within the run nothing was repeated, but the run could not be reproduced, and a check against a clean run fails | memory ids are built from the entry and its position in its file, never a random number (`src/memory.ts`) | eval `persistence-restart-open-promise` 0/3 on `93b10de`: 2 of 13 messages under keys the clean run does not have (`evals/results/v4-before-f16.json`) | 3/3 on `3bee59c` (`evals/results/v4-scripted.json`) |
