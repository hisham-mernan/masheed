import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { computeAccess, gate } from '@/lib/access';

export default async function proxy(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Reads the session token (refreshing it when it has expired). With asymmetric JWT signing
  // keys the signature is checked locally, so this adds no call to Supabase Auth per request.
  const { data: claims } = await supabase.auth.getClaims();
  const user = claims?.claims?.sub ? { id: claims.claims.sub } : null;

  // /services, /packages, /contact, /privacy and /terms belong to the System website: on the main
  // domain (masheedwaqf.com, www) send them to system.masheedwaqf.com
  const host = request.headers.get('host') || '';
  const path = request.nextUrl.pathname;
  const isSystemSitePage = path === '/packages' || path === '/contact' || path === '/privacy' || path === '/terms' || path === '/services' || path.startsWith('/services/');
  if (isSystemSitePage && host.endsWith('masheedwaqf.com') && !host.startsWith('system.')) {
    const url = new URL(path + request.nextUrl.search, process.env.NEXT_PUBLIC_SYSTEM_URL || 'https://system.masheedwaqf.com');
    return NextResponse.redirect(url, 308);
  }

  const isDashboardRoute = request.nextUrl.pathname.startsWith('/dashboard');
  // The beneficiary portal needs a login, except the page that creates one from an invite
  const isPortalRoute = (path === '/portal' || path.startsWith('/portal/')) && !path.startsWith('/portal/join');
  const isLoginRoute = request.nextUrl.pathname === '/login';
  const isRegisterRoute = request.nextUrl.pathname === '/register';

  // Redirect unauthenticated users away from dashboard
  if ((isDashboardRoute || isPortalRoute) && !user) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  // Redirect authenticated users away from auth pages
  if ((isLoginRoute || isRegisterRoute) && user) {
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard';
    return NextResponse.redirect(url);
  }

  // Onboarding, trial and package gate. Runs here because layouts don't re-render on navigation.
  // Link prefetches skip it (the sidebar prefetches dozens at once); the click itself is gated.
  const isPrefetch = request.headers.has('next-router-prefetch');
  if (isDashboardRoute && user && !isPrefetch) {
    const { data } = await supabase.rpc('my_access');
    const target = gate(path, computeAccess((Array.isArray(data) ? data[0] : data) ?? null));
    if (target) {
      const url = new URL(target, request.url);
      if (url.pathname !== path) {
        const res = NextResponse.redirect(url);
        supabaseResponse.cookies.getAll().forEach((c) => res.cookies.set(c));
        return res;
      }
    }
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
