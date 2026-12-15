import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

export async function createClient() {
  const cookieStore = await cookies()

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {
            // The `setAll` method was called from a Server Component.
            // This can be ignored if you have middleware refreshing
            // user sessions.
          }
        },
      },
    }
  )
}

// The signed-in user, read from the session token. When the project signs tokens with an
// asymmetric key the signature is checked locally, with no call to Supabase Auth on each page;
// otherwise auth-js falls back to asking Supabase Auth. Row-level security still guards the data.
// Same shape as auth.getUser(), with the fields the app reads.
export async function getUser(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data } = await supabase.auth.getClaims()
  const c = data?.claims
  const user = c?.sub
    ? {
        id: c.sub,
        email: c.email as string | undefined,
        user_metadata: (c.user_metadata ?? {}) as Record<string, unknown>,
        app_metadata: (c.app_metadata ?? {}) as Record<string, unknown>,
      }
    : null
  return { data: { user } }
}
