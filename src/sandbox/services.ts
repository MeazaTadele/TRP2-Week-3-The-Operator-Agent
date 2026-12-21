// The services the agents act through, as a local sandbox: mail, calendar, and the delivery
// harness's front door (Factory contract v1: submit_order, order_status). Nothing here leaves
// this machine. Each write takes an idempotency key and a repeat of the key returns the first
// result, as a real service with idempotency keys would; the system does not rely on it (the
// journal in state.ts is its own guard), but it lets a test tell a repeat from a new action.
//
// For the Sim Hours market week these become adapters to the services Sim Hours provides,
// behind the same interface (Services below).
import { join } from "node:path";

import { appendJsonl, isSandboxAddress, readJsonl, sha } from "../util.ts";

export type MailMessage = {
  message_id: string;
  key?: string; // idempotency key of the action that sent it (outbound only)
  direction: "out" | "in";
  prospect_id: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  sim_at: number;
  in_reply_to?: string;
  meta?: Record<string, unknown>;
};

export type CallBooking = { key: string; prospect_id: string; day: number; hour: number; booked_at: number };

export type FactoryOrder = {
  order_id: string;
  run_id: string;
  kind: "new_product" | "change";
  product_id?: string;
  client_name: string;
  request_text: string;
  virtual_now: string;
  submitted_at: number;
};

export interface Services {
  sendMail(message: Omit<MailMessage, "message_id" | "direction">): MailMessage;
  findSent(key: string): MailMessage | undefined;
  inbox(since: number): MailMessage[]; // inbound messages after a cursor (index)
  thread(prospect_id: string): MailMessage[];
  bookCall(booking: CallBooking): CallBooking;
  findBooking(key: string): CallBooking | undefined;
  submitOrder(order: FactoryOrder): { accepted: boolean; product_id: string; message: string };
  orderStatus(order_id: string, now: number): { state: string; stage: string; note: string; release?: string } | undefined;
}

export class SandboxServices implements Services {
  readonly dir: string;
  private readonly orderScript: Record<string, { fail?: boolean }>;
  constructor(dir: string, orderScript: Record<string, { fail?: boolean }> = {}) {
    this.dir = dir;
    this.orderScript = orderScript;
  }

  private get outFile() {
    return join(this.dir, "mail-out.jsonl");
  }
  private get inFile() {
    return join(this.dir, "mail-in.jsonl");
  }

  sendMail(message: Omit<MailMessage, "message_id" | "direction">): MailMessage {
    if (!isSandboxAddress(message.to)) throw new Error(`sandbox refuses ${message.to}: not a sandbox address`);
    if (message.key) {
      const existing = this.findSent(message.key);
      if (existing) return existing;
    }
    const sent: MailMessage = { ...message, direction: "out", message_id: `out-${sha(`${message.key ?? ""}|${message.prospect_id}|${message.sim_at}|${message.body}`)}` };
    appendJsonl(this.outFile, sent);
    return sent;
  }

  findSent(key: string): MailMessage | undefined {
    return readJsonl<MailMessage>(this.outFile).find((m) => m.key === key);
  }

  outbox(): MailMessage[] {
    return readJsonl<MailMessage>(this.outFile);
  }

  // Called by the simulated market only.
  deliverInbound(message: MailMessage): void {
    appendJsonl(this.inFile, message);
  }

  inbox(since: number): MailMessage[] {
    return readJsonl<MailMessage>(this.inFile).slice(since);
  }

  thread(prospect_id: string): MailMessage[] {
    const all = [...readJsonl<MailMessage>(this.outFile), ...readJsonl<MailMessage>(this.inFile)].filter((m) => m.prospect_id === prospect_id);
    // A message delivered twice shows once in the thread.
    const seen = new Set<string>();
    return all
      .filter((m) => (seen.has(m.message_id) ? false : (seen.add(m.message_id), true)))
      // Same minute: their message first. A reply is handled the minute it arrives, so our answer
      // shares its time; listing our mail first put the answer above the question (F15).
      .sort((a, b) => a.sim_at - b.sim_at || (a.direction === b.direction ? 0 : a.direction === "in" ? -1 : 1));
  }

  bookCall(booking: CallBooking): CallBooking {
    const existing = this.findBooking(booking.key);
    if (existing) return existing;
    appendJsonl(join(this.dir, "calendar.jsonl"), booking);
    return booking;
  }

  findBooking(key: string): CallBooking | undefined {
    return readJsonl<CallBooking>(join(this.dir, "calendar.jsonl")).find((b) => b.key === key);
  }

  bookings(): CallBooking[] {
    return readJsonl<CallBooking>(join(this.dir, "calendar.jsonl"));
  }

  // Factory contract v1, as the Week 2 front door implements it: the same order_id twice is one order.
  submitOrder(order: FactoryOrder) {
    const existing = this.orders().find((o) => o.order_id === order.order_id && o.run_id === order.run_id);
    const product_id = order.product_id ?? `product-${order.order_id}`;
    if (!existing) appendJsonl(join(this.dir, "factory-orders.jsonl"), order);
    return { accepted: true, product_id, message: existing ? "Order already received." : "Order accepted." };
  }

  orders(): FactoryOrder[] {
    return readJsonl<FactoryOrder>(join(this.dir, "factory-orders.jsonl"));
  }

  // A simulated harness: queued, then building after half a day, then live after two days
  // (or failed, when the order script says so).
  orderStatus(order_id: string, now: number) {
    const order = this.orders().find((o) => o.order_id === order_id);
    if (!order) return undefined;
    const age = now - order.submitted_at;
    if (age < 12 * 60) return { state: "queued", stage: "received", note: "Order received." };
    if (age < 48 * 60) return { state: "building", stage: "implement", note: "The coding agent is building the first change." };
    if (this.orderScript[order_id]?.fail) return { state: "failed", stage: "gate", note: "The build did not pass the hidden checks." };
    return { state: "live", stage: "released", note: "The first change is live.", release: "1.0.0" };
  }
}
