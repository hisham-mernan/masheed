// Maintenance reserve (G06): 10% of yield income is kept for maintenance and not distributed.
// The database applies the same rule when a distribution runs (migration 39).
export const MAINTENANCE_RESERVE = 0.1;

type Tx = { type: string; is_yield?: boolean | null; amount: number | string | null };

// Yield income, the reserve kept from it, what has been distributed, and what is left to distribute
export function yieldPosition(tx: Tx[]) {
  const income = tx.filter((t) => t.type === "income" && t.is_yield).reduce((s, t) => s + Number(t.amount || 0), 0);
  const distributed = tx.filter((t) => t.type === "distribution").reduce((s, t) => s + Number(t.amount || 0), 0);
  const reserve = Math.round(income * MAINTENANCE_RESERVE * 100) / 100;
  return { income, reserve, distributed, available: Math.max(0, income - reserve - distributed) };
}
