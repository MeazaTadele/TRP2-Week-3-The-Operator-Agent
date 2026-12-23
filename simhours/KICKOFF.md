# Prompt to start the new session

Copy everything between the lines into the first message of the new session.

---

I'm Meaza, a 10 Academy TRP2 trainee. My Week 3 Sim Hours interim, "TRP2 Week 3 Interim: The World of Your Agent System" (software domain), is due TODAY, Wednesday 23 Dec 2026, at 20:00 UTC. Nothing is in Sim Hours yet. The checklist is all red.

This repo is my Week 3 operator agent: a sales agent system for my Week 2 delivery harness. It has a lead agent and specialists (research, outreach, conversation, pilot), a policy check before every action, memory, crash-safe resume, and a simulated market. The interim must model THIS system and its market as a Sim Hours world, plus at least 3 failure scenarios that pass admission.

Before you do anything else:
1. Read `simhours/PLAN.md` in full. It has the design, the scenario table, the hashes found so far, and the lessons from the last session.
2. Read `simhours/skill-reference/simhours-world-author/SKILL.md` and `simhours/skill-reference/simhours-scenario-author/SKILL.md`, then the worked example in `simhours/skill-reference/simhours-scenario-author/templates/`.
3. Read the assignment brief: the "INTERIM" section of the PDF I attached. If I didn't attach it, use the summary in PLAN.md.
4. Check that the Sim Hours MCP connection is bound to my assignment: call `project_status`. If it is not callable, stop and tell me in one line. Don't work around it.

How to work:
- Build over the MCP connection: `world_prepare_pins` → `world_validate` → save the world → `scenario_prepare_pins` → save each scenario → `project_scenario_check` + `project_scenario_check_status` → `project_status`. Use `dry_run` before every real save.
- Also keep every file in the repo under `simhours/` (`world.yaml`, `scenarios/<id>/...`), and run the offline `check.py` before each check you send.
- Base the world on what the repo really does: the agents in `registries/agents/`, the stores in `src/`, the policy tiers in RULES.md and AUTONOMY.md, the market in `market/prospects.json`. Base each scenario on a real failure in FAILURES.md, and say which one.
- Get the 3 required scenarios admitted FIRST: control, market and persistence. Only then try a 4th (context).
- Use only names from `catalog.json`. Never invent a mechanism, generator, check or tool.
- The sealed halves never go into chat, commit messages, or anything public. In the repo they're fine (my private repo).
- After each check, read the failure advice, fix the first failing check only, and check again. If one scenario fails 3 times on the same code, move on to the next and come back to it.
- Commit and push to branch `claude/trusting-edison-oy0alj` after each scenario is admitted. Author: Meaza Tadele Alemayehu <150291513+MeazaTadele@users.noreply.github.com>.
- Do NOT submit. When the checklist is all green, tell me and I'll click "Submit the project" myself.

How to talk to me:
- Plain, simple English, short messages. Tell me what you're doing every so often, because the deadline is today.
- Tell me straight away if something will put the deadline at risk.
- At the end, give me: what's admitted, the checklist state, and a short "how to explain each scenario in the interview" note (root cause, which design decision caused it, what would prevent it and what that prevention costs).

---
