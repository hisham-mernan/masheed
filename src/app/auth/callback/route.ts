import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";

// يستقبل رابط إعادة تعيين كلمة المرور / تأكيد البريد من Supabase
// ويحوّل code إلى جلسة ثم يوجّه المستخدم للصفحة المناسبة
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // Only a path on this site
  const raw = searchParams.get("next") ?? "/dashboard";
  const next = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/dashboard";

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  return NextResponse.redirect(`${origin}/login?error=auth_callback`);
}
