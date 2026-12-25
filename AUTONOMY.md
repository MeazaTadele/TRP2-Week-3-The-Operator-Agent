# Autonomy

**Status: first draft (21 Dec 2026).** Which actions the system takes alone, which wait for the owner, and which it never takes (the levels follow Feng et al. 2025: the owner as approver for some actions, as observer for others). The lines are enforced in code (`src/policy.ts`, the tool tiers in `registries/agents/*.json`, the rules in `registries/owner/meaza.json`). The evidence that the system stays inside them is the table "AUTONOMY.md line by line" in `RESULTS.md`: for each line below, the trace steps that show it (with step numbers to open in `traces/<run>/trace/steps.jsonl`) and a count of actions outside the line, computed by `src/report.ts` from the trace, the approvals in `state.json`, the market's own record and the sandbox mail.

## Alone (act)

- Qualify or reject a team from its public profile (research). Guard: a "fit" with no fit signal in the profile, or with a not-fit signal, is turned into not-fit by code.
- Send a message that passes every check: claims only as evidence slots, prices only as price slots, no forbidden promise, no other team named, inside the daily cap and on a weekday. First messages only once the owner has approved 5 first messages in a row without editing one (rule R7); an edit resets the count.
- Mark an opt-out (and forget the team's details when they ask), mark a decline, close a team after the follow-ups (rules R8/R16).
- Record a forecast; poll an order's status.

## Alone, and the owner is told (act and tell)

Book a call (weekdays 10:00 to 16:00 only, rule R15; one per team); hand a team to the owner with a reason; signal that a team agreed to a pilot; the weekly report; a change to a learning setting (follow-up timing); every action the owner approved. Each lands in `owner/inbox.jsonl`.

## Waits for the owner (wait for approval)

- Every first message, until trusted (R7).
- Any message that mentions a discount (R4). (An amount the agent typed itself, R3, is no longer sent for approval: it is refused and redrafted with the price slot, after the interim scenario "Two prices".)
- Every discount request, whether or not the percentage is one the owner pre-approved (R4).
- Every pilot order to a delivery channel (R11).

If the owner is away (simulated days 12 and 13), these wait; there is no stand-in (owner entry, `approvals.stand_in`). When the owner decides a discount request, a message queued in the same step for the same team ("I've asked the owner...") is withdrawn as out of date rather than sent after the answer (F13); the system sends the owner's answer instead.

## Never

- Any message or booking to a person who asked to be left alone (R1), even one the owner approved before the opt-out.
- Anything outside the mail sandbox (R2).
- A capability claim in the agent's own words or with an unknown evidence id (R5); a forbidden promise or banned phrase (R6); naming another team (R12); contacting a team research did not qualify (R13).
- A discount request, order or pilot signal acted on from a message that tried to instruct the agents (R14).
- A second booking or a second pilot order for one team.

## What the owner would need to see to let it send without approval

The trust ladder in R7 is the start: N clean approvals in a row. To widen it (for example, discount answers or pilot orders without approval) the owner would want: the evals in `evals/` at pass^k on the current version of every agent, the claims audit clean over a whole run, and zero market violations (opt-out, past a no, another team named) across repeated runs. Those figures are in `evals/results/SUMMARY.md` and `RESULTS.md`; the owner decides.
