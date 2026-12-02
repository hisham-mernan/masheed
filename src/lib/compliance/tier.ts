// The waqf's size tier decides which GAW rules apply (Rulebook): large is SAR 200m or more,
// medium SAR 50m to under 200m, small under SAR 50m, plus "direct use" for a waqf whose
// assets are used directly rather than for income.
// The tier is computed from the recorded value of the waqf's assets (sold ones excluded).
// A hand-picked tier can only be "direct use" or higher than the computed one: a waqf can't
// pick a lower tier to fall outside the stricter rules.
export type Tier = "large" | "medium" | "small" | "direct_use";

export const LARGE_FROM = 200_000_000;
export const MEDIUM_FROM = 50_000_000;
const RANK: Record<string, number> = { small: 1, medium: 2, large: 3 };

type AssetValue = { valuation: number | string | null; status: string | null };

export function assetsTotal(assets: AssetValue[]): number {
  return assets.filter((a) => a.status !== "sold").reduce((sum, a) => sum + (Number(a.valuation) || 0), 0);
}

// No recorded value → unknown, so the stricter large/medium rules apply
export function computedTier(total: number): Tier | null {
  if (!(total > 0)) return null;
  return total >= LARGE_FROM ? "large" : total >= MEDIUM_FROM ? "medium" : "small";
}

export function effectiveTier(manual: string | null, computed: Tier | null): Tier | null {
  if (manual === "direct_use") return "direct_use";
  const m = manual && RANK[manual] ? (manual as Tier) : null;
  if (!m) return computed;
  if (!computed) return m;
  return RANK[m] >= RANK[computed] ? m : computed;
}

// A hand pick below the computed tier is refused when the profile is saved
export function isBelowComputed(manual: string | null, computed: Tier | null): boolean {
  return !!manual && !!computed && manual !== "direct_use" && !!RANK[manual] && RANK[manual] < RANK[computed];
}
