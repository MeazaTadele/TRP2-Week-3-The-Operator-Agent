# Decisions

The first draft was built fast, on purpose: decisions were taken as defaults so the system could run and be tested, then improved from what the runs showed. Each is listed with the alternatives and what it trades off, so Meaza can keep it or change it. "Default" marks one Claude chose for the draft; "Meaza" marks one she chose.

| # | Decision | Alternatives | Trade-off | Who |
|---|---|---|---|---|
| D1 | Build fast, then improve by running and testing | design each part first | faster to a working system; some early figures were not kept (G14) | Meaza |
| D2 | TypeScript on Node 22, no build step, no npm dependencies, `node --test` | Python; LangGraph | same stack as Week 2 (its relay and Factory front door can be reused for Sim Hours); every line is ours to explain; no framework checkpointer, so persistence is hand-written (`src/state.ts`) | Default |
| D3 | Own executor loop, agents as JSON records (Appendix A) | LangGraph graph per agent; one agent with several prompts | adding an agent is an entry, not code; one place enforces the floor rules | Default |
| D4 | Registries as files in the repository are the source of truth; a run works on its own copy | a database | reviewable diffs and lineage in git; the owner's changes during a run do not touch the repository | Default |
| D5 | Prices and claims never enter an agent's context as numbers or free text: slots filled at send time | prices in the prompt | one source of truth and the owner's change applies at once; agents must learn to write slots (live models sometimes do not: F6) | Default |
| D6 | Policy as code checks named by the owner's rules, strictest tier wins | rules in the prompt only | rules hold on the fortieth message; a new kind of rule needs code (the system refuses to start without it) | Default |
| D7 | Exactly-once through a journal (decision replay, pending/done actions) plus idempotency keys | retry and hope; framework checkpointer | a crash repeats nothing (tested); more code | Default |
| D8 | Models: Groq free tier, `openai/gpt-oss-20b` for specialists, `openai/gpt-oss-120b` for the lead; a deterministic scripted model for tests and evals | Gemini, NVIDIA, OpenRouter; one model for all | free, fast per call; the free tier's tokens-per-minute limit makes a full live week slow (G15) | Default |
| D9 | The heartbeat, routing, follow-up timing and approvals are code, not agents | an LLM lead agent that routes every event | cheaper and cannot be talked out of a rule; less flexible | Default |
| D10 | A refused message for a fixable reason goes back to the agent once (max_turns 2) | refuse only | fewer dropped conversations (F6); one more model call per refusal | Default |
| D11 | First messages wait for the owner until 5 in a row are approved without an edit (R7) | always wait; never wait | a trust ladder the owner can see; slower start | Default |
| D12 | Draft business values: $400 per accepted change, $1,000 pilot of 3, 10% pre-approved discount, goal 6 qualified calls in 28 days, 15 rules | — | needed to run; **Meaza to confirm or change** (G13) | Default |
| D13 | A second product, `spec-clinic`, delivered by the owner by hand | another harness | shows a product with no software delivery needs no new code | Default |
| D14 | Product evidence moved to Week 2 commit `2ac75aa` after Meaza's harness fix; new evidence E8 (the two graded final runs, 59 and 82 composite, outcome marks lost to misread data) added to the "does it work" answer, and a limit added for it | keep citing `524ebf0`; leave the grades out | a prospect who asks about the track record hears the weak point too; the claims point at the latest code | Default: **Meaza to confirm** E8's wording |
| D15 | The owner's price change moves from day 15 to day 8 (08:00) | keep day 15 | on day 15 no conversation mentions a price any more, so the submitted week could not show the change being applied; on day 8 new teams are still asking | Default: **Meaza to confirm** |
| D16 | A queued message is withdrawn when the owner decides the request it talks about (F13) | let the owner sort it out; hold every message until the discount is decided | no message contradicts the owner's answer; one message less in that thread | Default |
| D17 | A call's time only through the `{{call}}` slot; typed weekdays and times refused (F12) | check typed times against the calendar | the model cannot propose times in text, only book; simpler and the same rule as prices | Default |
| D18 | The scripted conversation keeps a `stance` entry per team, the lead a learned `booking_rate` | no rolling summary | memory that is replaced as the conversation moves, and a forecast that learns from outcomes | Default |
| D19 | Memory ids are deterministic (F16) | random ids | a resumed run can be compared with a clean run, message by message | Default |
