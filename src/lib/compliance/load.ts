import type { createClient } from "@/lib/supabase/server";
import { evaluate, type ComplianceData, type Deadline, type Evidence, type Filing } from "./evaluate";
import { assetsTotal, computedTier, effectiveTier } from "./tier";

type Db = Awaited<ReturnType<typeof createClient>>;

// Loads one waqf's records and evidence and evaluates the rules. Every query names the waqf,
// so a platform admin viewing another waqf gets that waqf's data only.
export async function loadCompliance(db: Db, waqfId: string, nowMs: number) {
  const since = (days: number) => new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
  const [waqf, nazirs, accounts, assets, bens, txs, dists, contracts, investments, decisions, evidence, purposes, conditions, amendments, conditionLog, deadlines, unpaid, benRequests, links, statements, board, meetings, followUps, declarations, revival, holidays, splits, filings] = await Promise.all([
    db.from("waqfs").select("size_tier, type, deed_date, gaw_registered_at, gaw_certificate_expires, total_shares, fiscal_year_end_month, distribution_months, board_meetings_per_year").eq("id", waqfId).single(),
    db.from("waqf_nazirs").select("national_id, saudi_resident, appointment_ref, appointment_court").eq("waqf_id", waqfId).eq("status", "active"),
    db.from("waqf_bank_accounts").select("purpose").eq("waqf_id", waqfId).eq("status", "active"),
    db.from("assets").select("id, status, valuation, category, created_at, deed_number, gaw_asset_ref, valuation_date, asset_class, encumbrance, encumbrance_court_ref").eq("waqf_id", waqfId),
    db.from("beneficiaries").select("id, national_id, nationality, birth_date, address, iban, verified_at, beneficiary_class, shares_owned").eq("waqf_id", waqfId).eq("status", "active").gt("shares_owned", 0),
    // Three years covers the distribution deadline (R08) and the 2-year dormancy test (R30)
    db.from("transactions").select("type, is_yield, amount, transaction_date, bank_account_id, asset_id").eq("waqf_id", waqfId).gte("transaction_date", since(3 * 366)).limit(5000),
    db.from("distributions").select("distribution_date, status").eq("waqf_id", waqfId).gte("distribution_date", since(3 * 366)),
    db.from("contracts").select("related_party, disclosed_to_gaw_at").eq("waqf_id", waqfId).eq("status", "active"),
    db.from("investments").select("id", { count: "exact", head: true }).eq("waqf_id", waqfId).eq("status", "active"),
    db.from("decisions").select("reason, impact_analysis").eq("waqf_id", waqfId).gte("created_at", since(365)),
    db.from("compliance_evidence").select("id, rule_code, kind, title, reference, evidence_date, valid_until, document_id").eq("waqf_id", waqfId).eq("status", "active").order("evidence_date", { ascending: false }),
    db.from("waqf_purposes").select("name, share_pct").eq("waqf_id", waqfId).eq("status", "active"),
    db.from("waqf_conditions").select("id, clause_no").eq("waqf_id", waqfId).eq("status", "active"),
    db.from("waqf_deed_amendments").select("id, decided_by, court_ref").eq("waqf_id", waqfId),
    db.from("waqf_condition_log").select("condition_id, fiscal_year, applied, reason, amendment_id").eq("waqf_id", waqfId),
    db.from("gaw_deadlines").select("kind, status, opened_on, due_date, filed_on, source_id").eq("waqf_id", waqfId).or(`status.eq.open,opened_on.gte.${since(730)}`),
    db.from("distribution_payouts").select("beneficiary_id, created_at, distributions!inner(waqf_id)").eq("status", "unpaid").eq("distributions.waqf_id", waqfId).limit(5000),
    db.from("beneficiary_requests").select("status, due_date, responded_at, created_at").eq("waqf_id", waqfId).or(`status.eq.open,created_at.gte.${since(400)}`),
    db.rpc("beneficiary_portal_links", { p_waqf: waqfId }),
    db.from("beneficiary_statements").select("published_at").eq("waqf_id", waqfId).eq("status", "published").order("published_at", { ascending: false }).limit(5),
    db.from("board_members").select("id, is_board, independent").eq("waqf_id", waqfId).eq("status", "active"),
    db.from("meetings").select("meeting_date, status, meeting_attendance(member_id)").eq("waqf_id", waqfId).gte("meeting_date", since(400)),
    db.from("decisions").select("decided_at, due_date, implemented_on, reviewed_on").eq("waqf_id", waqfId).eq("status", "approved").not("due_date", "is", null),
    db.from("conflict_declarations").select("member_id, declared_on").eq("waqf_id", waqfId).gte("declared_on", since(500)),
    db.from("asset_revival_plans").select("asset_id, target_date").eq("waqf_id", waqfId).eq("status", "active"),
    db.from("official_holidays").select("day"),
    // R06: what each completed distribution of the last 12 months paid to each purpose
    db.from("distributions").select("distribution_date, total_amount, distribution_payouts(amount, purpose_at_time)").eq("waqf_id", waqfId).eq("status", "completed").gte("distribution_date", since(370)).limit(200),
    // R18–R21: the report filing register (migration 40)
    db.from("report_filings").select("kind, fiscal_year, approved_on, approved_by, auditor_license, filed_on, gaw_reference").eq("waqf_id", waqfId).eq("status", "active").gte("fiscal_year", new Date(nowMs).getUTCFullYear() - 3),
  ]);
  if (!waqf.data) return null;

  const data: ComplianceData = {
    // The tier the rules use: computed from asset values unless the waqf picked direct use or a higher one
    waqf: { ...waqf.data, size_tier: effectiveTier(waqf.data.size_tier, computedTier(assetsTotal(assets.data || []))) },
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
    purposes: (purposes.data || []).map((p) => ({ ...p, share_pct: p.share_pct === null ? null : Number(p.share_pct) })),
    conditions: conditions.data || [],
    amendments: amendments.data || [],
    conditionLog: conditionLog.data || [],
    // Before migration 23 runs the table is missing; the rules then fall back as before
    deadlines: (deadlines.data || []) as Deadline[],
    unpaidPayouts: (unpaid.data || []).map((p) => ({ beneficiary_id: p.beneficiary_id, created_at: p.created_at })),
    benRequests: benRequests.data || [],
    portalUsers: ((links.data || []) as { linked: boolean }[]).filter((l) => l.linked).length,
    statements: statements.data || [],
    board: board.data || [],
    meetings: (meetings.data || []).map((m) => ({ meeting_date: m.meeting_date, status: m.status, attended: Array.isArray(m.meeting_attendance) && m.meeting_attendance.length > 0 })),
    followUps: followUps.data || [],
    declarations: declarations.data || [],
    revivalPlans: revival.data || [],
    holidays: (holidays.data || []).map((h: { day: string }) => h.day),
    filings: (filings.data || []) as Filing[],
    payoutSplits: ((splits.data || []) as { distribution_date: string | null; total_amount: number; distribution_payouts: { amount: number; purpose_at_time: string | null }[] }[])
      .filter((x) => x.distribution_date)
      .map((x) => ({
        date: x.distribution_date as string,
        total: Number(x.total_amount || 0),
        byPurpose: (x.distribution_payouts || []).reduce((acc: Record<string, number>, p) => {
          const k = p.purpose_at_time || "—";
          acc[k] = (acc[k] || 0) + Number(p.amount || 0);
          return acc;
        }, {}),
      })),
  };
  return evaluate(data, nowMs);
}
