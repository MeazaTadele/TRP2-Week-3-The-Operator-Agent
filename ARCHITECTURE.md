# Architecture

**Status: first draft (21 Dec 2026).** Every part below is built and runs; the numbers that show how well it works are only in `RESULTS.md`, `evals/results/` and `traces/`.

## The agents

Five agents, each one JSON entry in `registries/agents/`, all run by one executor (`src/executor.ts`). An agent is data: role, instructions template, model and budget, tools with their policy tier, context recipe, memory scopes, triggers, evals and lineage (Appendix A's schema, `registries/schemas/agent.schema.json`). Three of them inherit from the abstract base `prospect-facing`, which holds the rules every agent that writes to a person must follow.

| Agent | Woken by | Does | Tools (tier) |
|---|---|---|---|
| `lead` | week start, week end | Forecasts calls for the week, scores last week's forecast, reports to the owner, changes one learning setting when a forecast misses | record_forecast (act), report_to_owner (act and tell), set_learning (act and tell) |
| `research` | a new team found | Decides if a live product fits the team's public profile, and which | qualify (act) |
| `outreach` | a team qualified, a follow-up due | Writes the first message and the follow-ups | send_message (act; first messages wait for the owner by rule R7), close_no_reply (act) |
| `conversation` | a reply, a commitment due | Answers truthfully, asks discovery questions, books calls, handles opt-outs, discounts and no's | send_message, book_call (act and tell), mark_opt_out, mark_declined, request_discount (wait), hand_to_owner (act and tell), signal_pilot (act and tell) |
| `pilot` | a pilot signed, an order changed state | Places the order through the product's delivery channel, keeps the customer informed | submit_order (wait), send_message |

**Why several agents and not one.** The split follows what each step must *not* see (see `CONTEXT.md`): research needs the products' fit signals and one public profile, never prices or threads; outreach and conversation need one team's file and the offer, never the pipeline; the lead needs the pipeline's counts, never a message. One agent with everything in view would write to one team while seeing all others (the brief's "outreach agent that sees the whole pipeline writes differently"), and every step would pay for the whole context. **Where one agent is better:** outreach and conversation could be one agent (they read the same sources); they are split because their tools differ (outreach cannot book calls or mark opt-outs) and so their policy is simpler to read. The heartbeat, routing, follow-up timing and approvals are code, not agents: they need no judgment, and code cannot be talked out of a rule. *Not yet measured:* a one-agent baseline on the same evals (planned; see `CLAIMS.md` G7).

## How work moves

Everything is an event (`src/state.ts`): week start and end, a team found, a reply (from the mail sandbox), an owner decision, a follow-up or commitment due, a deferred action, a call held, an order update. `src/runner.ts` pops the earliest event, routes it to the agents whose entry lists its type in `triggers`, and checkpoints. The heartbeat (every 2 simulated hours, 08:00 to 18:00) is code: it starts work only when a follow-up, a commitment or an order needs it, and leaves one trace line either way.

```
market (simulated)  --mail sandbox-->  events --> runner --> executor(agent record)
                                                     |        |-- context assembly (recipe)
owner (simulated) <-- approvals queue, inbox --------+        |-- model (live or scripted)
                                                              |-- policy check per action
                                                              |-- services: mail, calendar, Factory contract v1
                                                              '-- journal, trace, memory
```

## How runs persist and resume

- **State** (`runtime/<run>/state.json`): clock, event queue, processed event ids, pipeline, approvals, forecasts, counters. Written after every event (write to a temporary file, then rename).
- **Journal**: `decisions.jsonl` holds each (event, agent) decision; on a restart the decision is replayed, never asked again. `actions.jsonl` marks each side effect `pending` before and `done` after. A `done` action is skipped and only its effect on the state is re-applied; a `pending` one is first looked up at the service by its idempotency key (did the message go out?).
- **Events** have stable ids (`reply:<message id>`, `follow_up:p01:1`), so a duplicate delivery is dropped.
- Tested: `test/run.test.ts` crashes a run twice in the middle of external calls and resumes it; the messages sent are the same as a run with no crash, none twice, no order twice. The eval `persistence-restart-exactly-once` does the same three times.

## Policy tiers

Before every action `src/policy.ts` gives a tier: **act**, **act and tell** (the owner's inbox gets a line), **wait for approval** (the owner's queue), **never**; or defers it (weekend, daily cap, capacity, loop guard). The tier is the strictest of the tool's tier in the agent's entry and every owner rule that applies (`RULES.md`; each rule names a check type, and a rule whose type the policy does not know stops the system at start). A floor holds whatever the entries say: no contact after an opt-out, nothing outside the sandbox, no second booking or order. Approval lifts *only* wait-for-approval: an approved message to someone who opted out meanwhile is still refused. Prices and claims are slots filled at send time from the product entry (`src/render.ts`), so a changed price applies from the moment the owner changes it. A refused message for a fixable reason (a claim in the agent's own words) goes back to the agent once with the reasons (turn 2 of `max_turns`).

The kill switch is a `KILL` file in the run folder (`npm run kill`); the executor checks it before every event and every action and stops; nothing happens until `npm run resume` and a new `npm run week`, which continues from the checkpoint.

## How something new enters

- **A product**: a new file in `registries/products/` that passes its schema. No code changes: `spec-clinic` was added this way and runs through the same agents (`test/run.test.ts`, "a second product..."). A product whose delivery channel is `owner_manual` has its pilot sent to the owner's inbox instead of the Factory front door.
- **An owner rule**: a line in the owner entry with a check type the policy knows. A new kind of rule needs one new check in `src/policy.ts`, and the system refuses to start until it exists.
- **An agent**: a file in `registries/agents/` (usually `extends` a base) and its event type in `triggers`. Its tools must be tools the executor implements.
- **A changed entry** is a new version with a lineage line; the owner's changes during the run are written the same way to the run's copy of the registries.
