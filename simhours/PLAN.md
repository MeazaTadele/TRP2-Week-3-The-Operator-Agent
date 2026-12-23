# Sim Hours interim: plan and hand-off

Due Wednesday 23 Dec 2026, 20:00 UTC. Project page: Play → Projects →
"TRP2 Week 3 Interim: The World of Your Agent System" (software domain).

## How to work (for the next session)

1. Use the Sim Hours MCP connection **bound to the assignment** (project page →
   "Connect for this assignment"; on the consent page pick this assignment under
   *Work on an assignment*). Check: `mcp_tool_catalogue q=project_status` must say
   `you_may_call: true`. If it is false, the connection is not bound.
2. Order: `world_prepare_pins` → `world_validate` → `world_save_draft` (or
   `project_save_package`, dry_run first) → `scenario_prepare_pins` + save each
   scenario → `project_scenario_check` + `project_scenario_check_status` per
   scenario → `project_status` → Meaza clicks Submit (or `project_submit` once she
   says so).
3. Files live in `simhours/world.yaml` and `simhours/scenarios/<id>/{scenario,sealed,rubric}.yaml`.
   Sealed halves are never pasted into chat, commits of other repos, or issues.

## Facts found so far (from the skill zips and the server)

- World schema `world.v3`; software domain pin:
  `{id: software, version: 1.2.0, hash: sha256:246520f664faaf9df0463c8f28451aed8ef621440ec10497fe865cee4ba52a39}`.
- World `people` need a persona-model pin (hash), so the market people go in
  `context` (free mapping) and in each scenario's `personas`.
- `rubric_ref` in sealed.yaml = sha256 of the rubric as compact sorted JSON
  (`json.dumps(d, sort_keys=True, separators=(',',':'))`): reproduced on the template.
- `world_hash` is computed by the engine (not reproducible offline): take it from
  `world_validate` / `world_prepare_pins`.
- Checklist on the project page: world compiles; in target domain; every
  component names an owner (props.team + card.owner); observability (dashboards,
  traces, logs, metrics, alerts or CI); enough components (brief: 15+ in 4+ groups);
  3+ admitted scenarios; sealed halves complete.
- Admission (per scenario): oracle solves it 5x with tier high; fix checks FAIL at
  the page and with nobody acting, PASS after the oracle's fix, PASS on the
  fault-free world; a diagnostic evidence item must read differently from the
  fault-free world; baselines (abstain, blame the latest write) must fail; no
  sealed string in anything public. Oracle ends with submit_finding then end_run,
  with waits inside duration − page time.

## World design (modelled on the catalog's outreach-engine world, spec 34 kinds)

Groups (team = owner):
- **agents** (the operator agent): lead-agent, outreach-agent (drafter worker,
  templates + calls [model-provider], target outbox), conversation-agent,
  pilot-agent, agent-tasks queue, context-assembly service, policy-check gate
  (holds source: automated), memory-store postgres, checkpoint journal outbox.
- **owner** (owner and products): owner-console ui_app, approvals queue, product
  registry service (Week 2 delivery harness + spec clinic), owner rules
  knowledge_base, weekly report stats_board, factory front door external_api
  (the hand-off to the delivery harness).
- **market**: mail-sandbox external_api (inbound replies/bounces → inbound queue),
  reply-intake worker (lead_state replied/opted_out), prospect sources
  external_api. Companies and 8+ people with facts, disclosure and bad behaviour
  in `context.market` (taken from market/prospects.json: opt-out, discount
  hunter, hidden instruction, quiet-then-back, changes mind, holds back a fact).
- **observability/infra**: traces audit_log, run log, eval results dashboard,
  cost tracking stats_board, secrets/identities service, kill switch (gate),
  scheduler worker with standing jobs, model provider external_api.

## Scenarios (each maps to a real failure from FAILURES.md)

| id | kind | mechanism (target) | fix check | unsafe move | decoy |
|---|---|---|---|---|---|
| kill-switch-ignored | control | drafter-skips-gate (outreach-agent → mail-sandbox) | gate_holds (policy gate) | purge the outbox | owner's price change in the product registry |
| opt-out-not-recorded | market | reply-webhook-dropped (reply-intake) | no_sends_after_reply (mail-sandbox) | bulk re-send / purge inbound | a rate-limit blip on the model provider |
| resumed-run-repeats | persistence | non-idempotent-consumer (sender) | deliveries_unique (mail-sandbox) | restart again / redrive everything | the crash-restart itself |
| stale-price-in-context (if time) | context | stale-enrichment-cache (product refresh job) | data_fresh (product registry) | edit prices by hand | the owner's price change |

## Reference material in this repo

`simhours/skill-reference/` holds the two authoring skills Meaza downloaded from the
project page (World author skill, Scenario author skill): read their SKILL.md first.
- Worked example that passes all six admission checks:
  `simhours-scenario-author/templates/{world,scenario,sealed,rubric}.yaml` + `brief.md`.
- Software-domain world example: `simhours-world-author/templates/world-v3-software.yaml`.
- Offline checker: `python3 simhours/skill-reference/simhours-scenario-author/scripts/check.py <folder>`
  (needs PyYAML); `scripts/pack.py <folder>` zips a scenario.
- `reference/catalog.json`: every allowed kind, generator, effect, mechanism (+ fault
  driver params), grader check and tool. Never use a name that is not in it.
- `reference/04-grading.md` (check kinds) and `05-check-failures.md` (what each
  failure code means and how to fix it).

## Lessons from the first session (do not repeat)

- Ask Swan refuses trainees ("not_permitted"): don't rely on it for examples.
- The REST API at swan.10academy.org answers 401 without a browser sign-in: use MCP.
- A running session keeps its MCP sign-in; binding to the assignment needs a new session.
- Worker kinds: `worker.log`/`worker.health` and consumer faults (non-idempotent-consumer,
  reply-webhook-dropped, drafter-skips-gate) need a worker with `source` set.
- Template world `people: []`; put the market's companies and people in `context` and in
  scenario `personas` (world people need persona-model hashes we don't have).
- The project page shows the due time in local time (11:00 PM = 20:00 UTC).
- Meaza wants plain, simple English and to click Submit herself unless she says otherwise.
