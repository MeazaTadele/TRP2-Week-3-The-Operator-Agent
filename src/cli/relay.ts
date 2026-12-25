// npm run relay: connects this operator agent to Sim Hours through the relay and answers the
// operator contract (describe, start_session, deliver, status, stop). See src/simhours/.
import { join } from "node:path";

import { startRelay } from "../simhours/relay.ts";
import { makeOperator } from "../simhours/operator.ts";

const key = process.env.SIMHOURS_RELAY_KEY;
if (!key) {
  console.error("SIMHOURS_RELAY_KEY is not set (put it in .env; never commit it)");
  process.exit(2);
}
const url = process.env.SIMHOURS_RELAY_URL ?? "https://simhours.10academy.org/api/mcp/relay";
const dir = process.env.SIMHOURS_DIR ?? join("runtime", "simhours");
const operator = makeOperator({ dir });
startRelay({ url, key, dir, handle: operator.handle, pollers: 2 });
console.log(`relay: connected loop started (${url}); data in ${dir}`);
