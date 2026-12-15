import { headers } from "next/headers";

// The origin this request came in on (https://system.masheedwaqf.com in production,
// http://localhost:3000 in development), for links sent by email. Supabase only follows
// redirect URLs on its allow list, so a forged Host header can't send users elsewhere.
export async function siteOrigin() {
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "system.masheedwaqf.com";
  const proto = h.get("x-forwarded-proto") || (/^(localhost|127\.|[^.]+\.localhost)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}
