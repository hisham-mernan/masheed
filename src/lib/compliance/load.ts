import type { createClient } from "@/lib/supabase/server";
import { evaluate, type ComplianceData, type Evidence } from "./evaluate";

type Db = Awaited<ReturnType<typeof createClient>>;

// Loads one waqf's records and evidence and evaluates the rules. Every query names the waqf,
// so a platform admin viewing another waqf gets that waqf's data only.
export async function loadCompliance(db: Db, waqfId: string, nowMs: number) {
  const since = (days: number) => new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
  const [waqf, nazirs, accounts, assets, bens, txs, dists, contracts, investments, decisions, evidence] = await Promise.all([
    db.from("waqfs").select("size_tier, type, deed_date, gaw_registered_at, gaw_certificate_expires, purposes").eq("id", waqfId).single(),
    db.from("waqf_nazirs").select("national_id, saudi_resident, appointment_ref, appointment_court").eq("waqf_id", waqfId).eq("status", "active"),
    db.from("waqf_bank_accounts").select("purpose").eq("waqf_id", waqfId).eq("status", "active"),
    db.from("assets").select("id, status, category, created_at, deed_number, gaw_asset_ref, valuation_date, asset_class, encumbrance, encumbrance_court_ref").eq("waqf_id", waqfId),
    db.from("beneficiaries").select("national_id, nationality, birth_date, address, iban, verified_at").eq("waqf_id", waqfId).eq("status", "active").gt("shares_owned", 0),
    // Three years covers the distribution deadline (R08) and the 2-year dormancy test (R30)
    db.from("transactions").select("type, is_yield, amount, transaction_date, bank_account_id, asset_id").eq("waqf_id", waqfId).gte("transaction_date", since(3 * 366)).limit(5000),
    db.from("distributions").select("distribution_date, status").eq("waqf_id", waqfId).gte("distribution_date", since(3 * 366)),
    db.from("contracts").select("related_party, disclosed_to_gaw_at").eq("waqf_id", waqfId).eq("status", "active"),
    db.from("investments").select("id", { count: "exact", head: true }).eq("waqf_id", waqfId).eq("status", "active"),
    db.from("decisions").select("reason, impact_analysis").eq("waqf_id", waqfId).gte("created_at", since(365)),
    db.from("compliance_evidence").select("id, rule_code, kind, title, reference, evidence_date, valid_until, document_id").eq("waqf_id", waqfId).eq("status", "active").order("evidence_date", { ascending: false }),
  ]);
  if (!waqf.data) return null;

  const data: ComplianceData = {
    waqf: waqf.data,
    nazirs: nazirs.data || [],
    accounts: accounts.data || [],
    assets: assets.data || [],
    beneficiaries: bens.data || [],
    transactions: (txs.data || []).map((x) => ({ ...x, amount: Number(x.amount || 0) })),
    distributions: dists.data || [],
    contracts: contracts.data || [],
    investments: investments.count || 0,
    decisions: decisions.data || [],
    evidence: (evidence.data || []) as Evidence[],
  };
  return evaluate(data, nowMs);
}
