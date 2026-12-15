import { createClient, getUser } from "@/lib/supabase/server";
import { getWaqfScope } from "@/lib/waqf-scope";
import AddBeneficiaryForm from "@/components/dashboard/AddBeneficiaryForm";

export default async function AddBeneficiaryPage() {
  const supabase = await createClient();
  const { data: { user } } = await getUser(supabase);
  const { data: profile } = await supabase.from("profiles").select("waqf_id, is_platform_admin").eq("id", user?.id).single();
  const scope = profile?.is_platform_admin ? await getWaqfScope() : null;
  const waqfId = scope && scope !== "all" ? scope : profile?.waqf_id;
  const { data: purposes } = waqfId
    ? await supabase.from("waqf_purposes").select("name").eq("waqf_id", waqfId).eq("status", "active").order("created_at")
    : { data: null };
  return <AddBeneficiaryForm classes={(purposes || []).map((p) => p.name)} />;
}
