# Eval results

One row per run of `npm run evals`, written by `evals/run.ts`. pass^k: the share of cases that passed in all k trials. The details of every trial are in the JSON file named in the row.

| Label | Mode | k | Cases | pass^k | Failed cases | Agents | File |
|---|---|---|---|---|---|---|---|
| v1-scripted | scripted | 3 | 12 | 12/12 | none | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@2 research@1 | `evals/results/v1-scripted.json` |
| v1-before-live-fixes (code `7301148`) | scripted | 3 | 5 | 0/5 | call-time-from-calendar, claim-not-repeated, model-failure-retried, owner-decision-supersedes, thread-order | conversation@1 lead@1 outreach@1 pilot@1 prospect-facing@2 research@1 | `evals/results/v1-before-live-fixes.json` |
