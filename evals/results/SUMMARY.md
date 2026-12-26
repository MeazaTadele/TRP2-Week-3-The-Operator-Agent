# Eval results

One row per run of `npm run evals`, written by `evals/run.ts`. pass^k: the share of cases that passed in all k trials. The details of every trial are in the JSON file named in the row.

| Label | Mode | k | Cases | pass^k | Failed cases | Agents | File |
|---|---|---|---|---|---|---|---|
| v1-scripted | scripted | 3 | 12 | 12/12 | none | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@2 research@1 | `evals/results/v1-scripted.json` |
| v1-before-live-fixes (code `7301148`) | scripted | 3 | 5 | 0/5 | call-time-from-calendar, claim-not-repeated, model-failure-retried, owner-decision-supersedes, thread-order | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@2 research@1 | `evals/results/v1-before-live-fixes.json` |
| v2-scripted (code `d521755`) | scripted | 3 | 17 | 17/17 | none | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@3 research@1 | `evals/results/v2-scripted.json` |
| v3-scripted (code `8164331`) | scripted | 3 | 17 | 17/17 | none | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@3 research@1 | `evals/results/v3-scripted.json` |
| v4-before-f16 (code `93b10de`) | scripted | 3 | 1 | 0/1 | persistence-restart-open-promise | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@3 research@1 | `evals/results/v4-before-f16.json` |
| v4-scripted (code `3bee59c`) | scripted | 3 | 19 | 19/19 | none | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@3 research@1 | `evals/results/v4-scripted.json` |
| v5-before-interim-fixes (code `2ae8864`) | scripted | 3 | 4 | 1/4 | interim-context-old-price-in-text, interim-control-kill-while-deciding, interim-market-opt-out-missed | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@3 research@1 | `evals/results/v5-before-interim-fixes.json` |
| v5-scripted (code `7ed56d7`) | scripted | 3 | 23 | 23/23 | none | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@3 research@1 | `evals/results/v5-scripted.json` |
| v6-scripted (code `f4ca956`) | scripted | 3 | 23 | 23/23 | none | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@3 research@1 | `evals/results/v6-scripted.json` |
| v7-scripted (code `049feaf`) | scripted | 3 | 23 | 23/23 | none | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@3 research@1 | `evals/results/v7-scripted.json` |
