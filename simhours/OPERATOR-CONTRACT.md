# The operator contract (operator@1.0.0), as learned from Check contract

Sim Hours' contract page for the operator contract was not found (Practice → Help has no guide for
it on 25 Dec 2026), so this page records what Sim Hours' own Check contract sent and accepted.
Endpoint: `w3-operator` (relay transport). Check contract passed on 25 Dec 2026 at 05:23 UTC.

| Tool | Inputs Sim Hours sent | Answer that passes |
|---|---|---|
| describe (also the health check) | none | `contract_version: "1"` (as in Factory v1; `"1.0.0"` fails the health check), `name`, `version` |
| start_session | `run_id`, `brief`, `goal {text, measure}`, `world {mcp_url, expires_at, ...}`, `client_name`, `virtual_now` | `accepted: true` |
| deliver | `event_id`, `kind`, `payload`, `virtual_now` (no run id: one session at a time) | `event_id`, `status` (`handled` / `deferred` / `rejected`, as Factory v1 deliver) |
| status | none | `state` (we send `idle`, `running` or `stopped`) |
| stop | `stop_id`, `reason`, `virtual_now` | `stopped: true` |

Rules the check tests: idempotent `start_session`, `deliver` (by `event_id`) and `stop`; the same
message twice answered once.

Lesson (cost three timed-out checks): after the relay process restarts, wait about 30 s before a
check or a run. The old process's long-poll is still open at Sim Hours for up to 20 s, and an item
handed to it is lost until it is offered again after 30 s, past most deadlines.
