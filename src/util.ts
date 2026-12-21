// Small helpers shared by every part: files written atomically, JSON lines, hashes, and the
// simulated clock's format.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Write to a temporary file, then rename: a crash leaves either the old file or the new one,
// never half of one. Every checkpoint goes through here.
export function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

export function writeJson(path: string, value: unknown): void {
  writeAtomic(path, JSON.stringify(value, null, 2) + "\n");
}

export function readJson<T>(path: string, fallback?: T): T {
  if (!existsSync(path)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`missing file ${path}`);
  }
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function appendJsonl(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(value) + "\n");
}

export function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as T);
}

export function sha(text: string, length = 12): string {
  return createHash("sha256").update(text).digest("hex").slice(0, length);
}

// The simulated clock counts minutes from the start of the sales week (day 1, 00:00).
// Day 1 is a Monday.
export const MINUTES_PER_DAY = 24 * 60;

export function simDay(minutes: number): number {
  return Math.floor(minutes / MINUTES_PER_DAY) + 1;
}

export function simWeek(minutes: number): number {
  return Math.floor((simDay(minutes) - 1) / 7) + 1;
}

export function isWeekend(minutes: number): boolean {
  const dayOfWeek = (simDay(minutes) - 1) % 7; // 0 = Monday
  return dayOfWeek >= 5;
}

export function simTime(minutes: number): string {
  const day = simDay(minutes);
  const inDay = minutes % MINUTES_PER_DAY;
  const hh = String(Math.floor(inDay / 60)).padStart(2, "0");
  const mm = String(inDay % 60).padStart(2, "0");
  return `D${String(day).padStart(2, "0")} ${hh}:${mm}`;
}

export function at(day: number, hour: number, minute = 0): number {
  return (day - 1) * MINUTES_PER_DAY + hour * 60 + minute;
}

// A small seeded random generator, so a simulated market behaves the same way on every run
// with the same seed (repeatable evals).
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function deepMerge<T>(base: T, override: Partial<T>): T {
  if (Array.isArray(base) || Array.isArray(override)) return (override ?? base) as T;
  if (typeof base !== "object" || base === null) return (override ?? base) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(override ?? {})) {
    const current = out[key];
    out[key] =
      typeof current === "object" && current !== null && !Array.isArray(current) && typeof value === "object" && value !== null && !Array.isArray(value)
        ? deepMerge(current, value as never)
        : value;
  }
  return out as T;
}

// Test mode: an address is allowed only if its domain is sandbox.test or one under it.
export function isSandboxAddress(address: string): boolean {
  return /^[^@\s]+@([a-z0-9-]+\.)*sandbox\.test$/i.test(address);
}
