// Sentry on the Node.js server (API routes, cron jobs, server components).
// Loaded from instrumentation.ts. Off when NEXT_PUBLIC_SENTRY_DSN is not set.
import * as Sentry from "@sentry/nextjs";

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.VERCEL_ENV || process.env.NODE_ENV,

  // Tracing: every trace locally, 10% in production.
  tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.1,

  integrations: [
    // Logs: console.warn and console.error go to Sentry Logs (console.log stays local).
    Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
    // Browser events arrive at /api/monitoring; that route forwards them (see app/api/monitoring/route.ts).
    Sentry.serveTunnelIntegration({ intercept: false, path: "/api/monitoring" }),
  ],
});
