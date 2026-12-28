import { NextRequest, NextResponse } from "next/server";

// Keep authenticated backend, referral lookup, webhooks, cron and mutation routes
// unavailable in the protected synthetic staging Preview. Production is unchanged.
export function proxy(request: NextRequest) {
  if (process.env.NEXT_PUBLIC_TIGERCORE_PREVIEW_SANITY === "true") {
    // This one endpoint only reads the deployment commit; all external service
    // routes are disabled before execution.
    if (request.nextUrl.pathname === "/api/app-version") return NextResponse.next();
    return NextResponse.json({ error: "Unavailable in isolated staging Preview" }, { status: 503 });
  }
  return NextResponse.next();
}
export const config = { matcher: ["/api/:path*", "/auth/:path*", "/join/:path*"] };
