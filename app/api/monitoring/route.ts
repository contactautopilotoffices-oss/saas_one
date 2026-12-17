import * as Sentry from "@sentry/nextjs";

export const runtime = "nodejs";

// Sentry tunnel: the browser SDK posts its events here (instrumentation-client.ts), and this forwards them to
// Sentry. Only envelopes for this app's own DSN are accepted, and cookies and auth headers are not forwarded, so it
// cannot be used as an open proxy. It needs no session: errors on the login page must reach Sentry too.
export function POST(request: Request) {
  return Sentry.handleTunnelRequest(request);
}
