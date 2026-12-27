// Cart and refill-plan rules, kept free of React so they can be tested on their own (tests/sim/round4.mjs).
import type { CreateInput, Item, Req } from './backend';

export const MAX_QTY = 20;
export const clampQty = (n: number) => (Number.isFinite(n) ? Math.max(1, Math.min(MAX_QTY, Math.floor(n))) : 1);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

export function customId(clean: string) {
  return 'custom-' + [...clean.toLowerCase()].reduce((h, c) => (h * 31 + c.codePointAt(0)!) >>> 0, 7).toString(36);
}

// One row per medicine: rows with the same id, or a typed-in name that equals another row's name, are merged (quantities add up, capped at 20).
// A catalogue row wins over a typed-in one, and a prescription flag is never lost in the merge.
export function mergeItems(list: Item[]): Item[] {
  const out: Item[] = [];
  for (const raw of list) {
    if (!raw || typeof raw.id !== 'string' || typeof raw.name !== 'string') continue;
    const it: Item = { ...raw, qty: clampQty(Number(raw.qty)) };
    const at = out.findIndex((o) => o.id === it.id || norm(o.name) === norm(it.name));
    if (at < 0) { out.push(it); continue; }
    const keep = out[at].custom && !it.custom ? { ...it } : { ...out[at] };
    keep.qty = clampQty(out[at].qty + it.qty);
    if (out[at].rx || it.rx) keep.rx = true;
    out[at] = keep;
  }
  return out;
}

export const addCatalogItem = (list: Item[], row: Item): Item[] => mergeItems([...list, { ...row, qty: 1 }]);

export function addCustomItem(list: Item[], name: string): Item[] {
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!clean) return list;
  if (list.some((i) => norm(i.name) === norm(clean))) return list;     // asking twice for the same thing does not add a second row
  return [...list, { id: customId(clean), name: clean, pack: 'Pharmacy to confirm', unit: 'item', mrp: 0, qty: 1, custom: true }];
}

export const setItemQty = (list: Item[], id: string, qty: number): Item[] => list.map((i) => (i.id === id ? { ...i, qty: clampQty(qty) } : i));

// Same set of medicines as an existing monthly plan (quantities ignored)? Then it is the same plan: a double tap on
// "Repeat every month" must not leave two reminders for the same medicines.
export const sameMedicines = (a: Pick<Item, 'id'>[], b: Pick<Item, 'id'>[]) => a.length === b.length && [...a].map((i) => i.id).sort().join('|') === [...b].map((i) => i.id).sort().join('|');
export function withRefill<P extends { items: Item[] }>(plans: P[], plan: P): P[] {
  return plans.some((p) => sameMedicines(p.items, plan.items)) ? plans : [...plans, plan];
}

// ---- duplicate / repeat requests (the database enforces the same rules: 20261229_round4_duplicates.sql) ----
export const MAX_LIVE_REQUESTS = 3;
export const TOO_MANY_MSG = 'You already have 3 requests waiting for pharmacies. Cancel one or wait for it to finish.';
// Same signed-in customer, same medicines and quantities, still waiting for pharmacies: that is the same request.
export const itemsKey = (items: Item[]) => [...items].sort((a, b) => (a.id < b.id ? -1 : 1)).map((i) => `${i.id}:${i.qty}`).join(',');
export const liveCount = (all: Req[], ref: string) => all.filter((r) => r.customerRef === ref && r.status === 'open').length;
export function findLiveDuplicate(all: Req[], input: CreateInput): Req | undefined {
  if (!input.customerRef) return undefined;
  const k = itemsKey(mergeItems(input.items));
  return all.find((r) => r.customerRef === input.customerRef && r.status === 'open' && itemsKey(r.items) === k);
}
export function friendlyCreateError(m: string) {
  if (/3 requests/.test(m)) return TOO_MANY_MSG;
  if (/no medicines/.test(m)) return 'Add at least one medicine first.';
  if (/quantity/.test(m)) return 'Quantities must be between 1 and 20.';
  if (/prescription photo/.test(m)) return 'A prescription photo is needed for the prescription-only medicines in this request.';
  return m;
}
