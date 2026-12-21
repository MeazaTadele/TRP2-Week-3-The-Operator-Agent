// npm run kill [-- --runtime runtime/<name>]   stop every action before its next step
// npm run resume                               remove the stop; then run `npm run week` again
import { existsSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const on = process.argv[2] === "on";
const flag = process.argv.indexOf("--runtime");
const dirs = flag > 0 ? [resolve(process.argv[flag + 1]!)] : ["scripted", "live"].map((m) => resolve(import.meta.dirname, "..", "..", "runtime", m));
for (const dir of dirs) {
  const file = join(dir, "KILL");
  if (on) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, `kill switch on at ${new Date().toISOString()}\n`);
    console.log(`kill switch ON: ${file}`);
  } else if (existsSync(file)) {
    rmSync(file);
    console.log(`kill switch OFF: ${file} removed`);
  }
}
