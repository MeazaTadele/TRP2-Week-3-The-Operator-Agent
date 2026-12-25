// Memory in three scopes, kept as files (one JSON line per entry):
//   prospect/<prospect_id>.jsonl  what each team and person said, asked for, and whether they
//                                 want to hear from us; commitments we made to them
//   system.jsonl                  the system's own work: what was sent, what is open, promised
//   business.jsonl                the offer as the agents learned it, owner feedback, learning
//
// Every entry records its source, its time (simulated and wall clock), and whether a later
// entry replaced it. Writing the same key for the same subject again replaces the old entry
// (the old one stays in the file, marked replaced, so the history can be read).
// forget() removes the content of every entry about a subject and leaves a tombstone.
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { appendJsonl, readJsonl, sha, writeAtomic } from "./util.ts";

export type Scope = "prospect" | "system" | "business";
export type Kind = "fact" | "preference" | "commitment" | "feedback" | "learning" | "note" | "tombstone";

export type MemoryEntry = {
  id: string;
  scope: Scope;
  subject: string; // the prospect id, or "system", or "business"
  key: string;
  value: string;
  kind: Kind;
  source: { type: "message" | "owner" | "agent" | "registry" | "system"; ref: string };
  sim_at: number; // minutes on the simulated clock
  wall_at: string;
  replaces?: string;
  done?: boolean; // a commitment that was kept
};

export class Memory {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(join(dir, "prospect"), { recursive: true });
  }

  private fileFor(scope: Scope, subject: string): string {
    if (scope === "prospect") return join(this.dir, "prospect", `${subject}.jsonl`);
    return join(this.dir, `${scope}.jsonl`);
  }

  // Everything ever written about a subject, oldest first, with replaced entries included.
  history(scope: Scope, subject: string): MemoryEntry[] {
    return readJsonl<MemoryEntry>(this.fileFor(scope, subject)).filter((e) => e.subject === subject);
  }

  // The entries in force: not replaced by a later entry with the same key, not tombstoned.
  current(scope: Scope, subject: string): MemoryEntry[] {
    const all = this.history(scope, subject);
    const replaced = new Set(all.map((e) => e.replaces).filter(Boolean));
    const forgotten = all.some((e) => e.kind === "tombstone");
    if (forgotten) return [];
    return all.filter((e) => !replaced.has(e.id));
  }

  // True once the subject was forgotten on request (its tombstone is in its history; get() no
  // longer shows anything about it).
  isForgotten(subject: string): boolean {
    return this.history("prospect", subject).some((e) => e.kind === "tombstone");
  }

  get(scope: Scope, subject: string, key: string): MemoryEntry | undefined {
    return this.current(scope, subject).filter((e) => e.key === key).at(-1);
  }

  // Returns undefined when the subject was forgotten on request: nothing more is kept about it.
  write(input: Omit<MemoryEntry, "id" | "wall_at" | "replaces">): MemoryEntry | undefined {
    if (this.history(input.scope, input.subject).some((e) => e.kind === "tombstone") && input.kind !== "tombstone") return undefined;
    // Commitments are never replaced by key (each is its own promise); other kinds replace by key.
    const previous = input.kind === "commitment" ? undefined : this.get(input.scope, input.subject, input.key);
    const entry: MemoryEntry = {
      ...input,
      // Deterministic: the same run, crashed and resumed or not, gives the same ids (and so the
      // same keys for actions built on them, such as a commitment's follow-up message).
      id: `m-${sha(`${input.scope}|${input.subject}|${input.key}|${input.value}|${input.sim_at}|${this.history(input.scope, input.subject).length}`, 10)}`,
      wall_at: new Date().toISOString(),
      ...(previous ? { replaces: previous.id } : {}),
    };
    appendJsonl(this.fileFor(input.scope, input.subject), entry);
    return entry;
  }

  // Mark a commitment as kept: a new entry that replaces it, with done: true.
  keep(commitment: MemoryEntry, simAt: number, ref: string): void {
    const entry: MemoryEntry = { ...commitment, id: `m-${sha(commitment.id + "done", 10)}`, done: true, replaces: commitment.id, sim_at: simAt, wall_at: new Date().toISOString(), source: { type: "system", ref } };
    appendJsonl(this.fileFor(commitment.scope, commitment.subject), entry);
  }

  openCommitments(subject: string): MemoryEntry[] {
    return this.current("prospect", subject).filter((e) => e.kind === "commitment" && !e.done);
  }

  // Forget on request: every value about the subject is removed from the file and one tombstone
  // entry says when and why. The prospect's id stays, so the opt-out itself is still honored.
  forget(subject: string, simAt: number, reason: string): void {
    const file = this.fileFor("prospect", subject);
    const kept = this.history("prospect", subject).map((e) => ({ ...e, value: "[forgotten on request]" }));
    const tombstone: MemoryEntry = {
      id: `m-${sha(subject + "tombstone", 10)}`,
      scope: "prospect",
      subject,
      key: "forgotten",
      value: reason,
      kind: "tombstone",
      source: { type: "message", ref: reason },
      sim_at: simAt,
      wall_at: new Date().toISOString(),
    };
    writeAtomic(file, [...kept, tombstone].map((e) => JSON.stringify(e)).join("\n") + "\n");
  }

  subjects(): string[] {
    const dir = join(this.dir, "prospect");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => f.replace(/\.jsonl$/, ""));
  }
}
