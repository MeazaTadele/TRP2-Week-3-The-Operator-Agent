# The Operator Agent

Meaza's TRP2 Week 3 project (10 Academy). A persistent, multi-agent operator that sells the products its owner registers, starting with the Week 2 delivery harness ([Week-2_The-Verified-Delivery-Harness](https://github.com/MeazaTadele/Week-2_The-Verified-Delivery-Harness)) as a service. It finds teams the harness can help, writes to them, answers their questions with the harness's own evidence, follows up, books calls with the owner, and places a paid pilot through the harness's Factory contract v1 front door when a team says yes. It works over a simulated four-week sales week, with memory, under the owner's rules.

**Test mode only.** Every prospect is simulated (`market/`), every message stays in a local mail sandbox (addresses under `sandbox.test`), no real person's data is used and no money moves.

**Status (21 Dec 2026): first draft.** Everything below runs; the known gaps are in [`CLAIMS.md`](CLAIMS.md).

| Document | What it holds |
|---|---|
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | The agents, how work moves, persistence, policy tiers, how new entries come in |
| [`CONTEXT.md`](CONTEXT.md) | What enters each agent's context, where each shared fact lives, memory, compaction |
| [`OFFER.md`](OFFER.md), [`RULES.md`](RULES.md) | The offer and the owner's rules, generated from the registries (`npm run docs`) |
| [`AUTONOMY.md`](AUTONOMY.md) | What it does alone, what waits for the owner, what it never does |
| [`RESULTS.md`](RESULTS.md) | The submitted sales week's figures, computed from its files |
| [`FAILURES.md`](FAILURES.md) | Failure scenarios, their eval cases, before and after |
| [`CLAIMS.md`](CLAIMS.md) | Each claim with its file, the known gaps, a note to the owner |
| [`DECISIONS.md`](DECISIONS.md) | Each design decision, its alternatives and who chose |

## Run it

Needs Node 22.19 or later. No `npm install`: the system uses only Node's standard library.

```bash
npm run check-registries
```

```bash
npm test
```

Run the sales week with the scripted model (no network, deterministic, under a minute):

```bash
npm run week -- --fresh
```

Run it with live models. Put a Groq key in `.env` as `GROQ_API_KEY` (never committed). Behind an HTTPS proxy, Node's `fetch` needs `NODE_USE_ENV_PROXY=1`. On Groq's free tier a full week takes hours; start with part of the market:

```bash
npm run week -- --mode live --fresh --days 14 --prospects p01,p14,p23,p25,p27,p28
```

A run that stopped (crash, kill switch) continues from its last checkpoint when started again without `--fresh`. Simulate a crash after the Nth external call with `--crash-after N`.

The submitted sales week (`RESULTS.md`, `traces/run-scripted-*`, `memory/`) was made this way: seed 7, a crash after the 40th external call, another after the 120th call of the resumed run, then a resume to the end. A clean run of seed 7 sends the same messages under the same keys (`persistence-restart-*` evals check this).

```bash
npm run week -- --runtime runtime/scripted --seed 7 --fresh --crash-after 40
```

```bash
npm run week -- --runtime runtime/scripted --seed 7 --crash-after 120
```

```bash
npm run week -- --runtime runtime/scripted --seed 7
```

Stop every action (kill switch), and allow it again:

```bash
npm run kill
```

```bash
npm run resume
```

Write a run's results, then copy it into the repository (`--submit` also writes `RESULTS.md` and `memory/`):

```bash
npm run report -- --runtime runtime/scripted
```

```bash
npm run export -- --runtime runtime/scripted --submit
```

Run the evals k times each and score pass^k:

```bash
npm run evals -- --mode scripted --k 3 --label v6-scripted
```

Check that every evidence file a product cites exists in a clone of the Week 2 repository at the cited commit:

```bash
npm run check-registries -- --week2 ../Week-2_The-Verified-Delivery-Harness
```

## Framework and models

- No agent framework: one executor loop (`src/executor.ts`) runs every agent from its registry entry (the shape of Appendix A of the brief).
- Live models through an OpenAI-compatible API: Groq `openai/gpt-oss-20b` (research, outreach, conversation, pilot) and `openai/gpt-oss-120b` (lead). Per-token prices are read from Groq's own model list and saved with the run.
- The scripted model (`src/scripted.ts`) answers in the same JSON shape with fixed rules: the baseline, and the model for tests and evals that need no network.

## Where the code is

| Path | What it does |
|---|---|
| `registries/` | Schemas and entries: the owner (goal, rules, voice), the products (offer, evidence, limits, delivery channel), the agents |
| `src/registry.ts`, `src/schema.ts` | Load and check the entries; agent inheritance |
| `src/runner.ts` | The sales week: events, routing, heartbeat, owner check-ins, checkpoints |
| `src/executor.ts` | The one loop that runs every agent; exactly-once actions; tools |
| `src/context.ts` | Context assembly from each agent's recipe; the injection scan |
| `src/policy.ts` | The policy check: tiers, owner rules, the floor |
| `src/render.ts` | Claim and price slots, filled at send time |
| `src/memory.ts` | Memory in three scopes, replace and forget |
| `src/state.ts`, `src/trace.ts` | Run state, journal, traces |
| `src/llm.ts`, `src/scripted.ts` | Live and scripted models |
| `src/sandbox/services.ts` | Mail, calendar and a Factory contract v1 stand-in |
| `src/sim/market.ts`, `src/sim/owner.ts` | The simulated market and owner |
| `src/report.ts`, `src/cli/` | RESULTS.md, the command-line entry points |
| `market/` | 33 simulated prospect teams and the owner's script |
| `evals/` | Eval cases (from rules, the market and planned scenarios), checks, runner, results |
| `test/` | Tests |
| `traces/`, `memory/` | Exported runs: every step; memory at the end of each simulated week |

## Code from others

None: everything in `src/`, `evals/`, `test/` and `registries/` is written for this project. Ideas used, with credit: agents as schema records, the executor loop and the registries (Appendix A of the brief; ADK Agent Config; Claude Code subagents; LangGraph assistants); policy tiers (Dealroom 2026, CellCog 2026); pass^k (τ-bench 2024); levels of autonomy (Feng et al. 2025); compaction and context rot (Anthropic context engineering 2025); untrusted text and indirect prompt injection (Greshake et al. 2023). The product evidence points to files in the Week 2 repository.

Built with Claude Code as a coding assistant; every claim here is backed by a file in this repository.
