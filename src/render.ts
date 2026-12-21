// Renders a drafted message: the slots {{claim:E#}}, {{price:<product>}} and
// {{pilot_price:<product>}} are replaced from the product entry AT SEND TIME. So:
//   - a claim's words are always the evidence entry's words, and every message records which
//     evidence files back it;
//   - a price has one source of truth (the product entry); when the owner changes it, every
//     message sent after the change carries the new price, even one drafted before.
import type { Product } from "./registry.ts";

export type RenderedClaim = { product_id: string; product_version: number; evidence_id: string; file: string; commit: string };

export type Rendered = {
  body: string;
  claims: RenderedClaim[];
  prices: { product_id: string; product_version: number; kind: "price" | "pilot_price"; amount: number }[];
  unknown_slots: string[];
};

export function formatMoney(amount: number, currency: string): string {
  return `${currency === "USD" ? "$" : currency + " "}${amount.toLocaleString("en-US")}`;
}

export function render(text: string, products: Product[], defaultProductId?: string): Rendered {
  const claims: RenderedClaim[] = [];
  const prices: Rendered["prices"] = [];
  const unknown_slots: string[] = [];
  const body = text.replace(/\{\{\s*(claim|price|pilot_price)\s*:\s*([A-Za-z0-9-]+)\s*\}\}/g, (whole, kind: string, ref: string) => {
    if (kind === "claim") {
      // A claim slot names an evidence id; it belongs to the message's product (or, failing that,
      // the first product that has that id).
      const candidates = defaultProductId ? products.filter((p) => p.id === defaultProductId) : products;
      const product = candidates.find((p) => p.evidence.some((e) => e.id === ref));
      const evidence = product?.evidence.find((e) => e.id === ref);
      if (!product || !evidence) {
        unknown_slots.push(whole);
        return whole;
      }
      claims.push({ product_id: product.id, product_version: product.version, evidence_id: evidence.id, file: evidence.file, commit: evidence.commit });
      return evidence.claim;
    }
    const product = products.find((p) => p.id === ref);
    if (!product) {
      unknown_slots.push(whole);
      return whole;
    }
    const amount = kind === "price" ? product.offer.price.amount : product.offer.pilot.amount;
    prices.push({ product_id: product.id, product_version: product.version, kind: kind as "price" | "pilot_price", amount });
    return kind === "price"
      ? `${formatMoney(amount, product.offer.price.currency)} per ${product.offer.unit}`
      : `${formatMoney(amount, product.offer.price.currency)} for the pilot (${product.offer.pilot.units} ${product.offer.unit}s)`;
  });
  return { body, claims, prices, unknown_slots };
}

// The text an agent wrote itself, with every slot taken out: what the policy checks for
// amounts, discounts and capability claims in the agent's own words.
export function freeText(text: string): string {
  return text.replace(/\{\{[^}]*\}\}/g, " ");
}
