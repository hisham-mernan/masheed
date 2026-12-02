"use server";

import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "./supabase-server";

export async function signOut() {
  await (await createServerSupabaseClient()).auth.signOut();
  redirect("/");
}
