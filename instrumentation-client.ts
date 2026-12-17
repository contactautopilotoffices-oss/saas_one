// Sentry in the browser. Loaded by Next.js before the app's own code runs.
// Off when NEXT_PUBLIC_SENTRY_DSN is not set, so a machine without it sends nothing.
import * as Sentry from "@sentry/nextjs";

const isDev = process.env.NODE_ENV === "development";

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.NEXT_PUBLIC_VERCEL_ENV || process.env.NODE_ENV,

  // Events go to our own origin and the server forwards them to Sentry (app/api/monitoring/route.ts).
  // This keeps the Content-Security-Policy in proxy.ts unchanged and gets past ad blockers.
  tunnel: "/api/monitoring",

  // Tracing: every trace locally, 10% in production.
  tracesSampleRate: isDev ? 1.0 : 0.1,

  // Session Replay only for sessions that hit an error, and only 1 in 10 of those.
  // All text, inputs and media are masked: the app shows HR, candidate and payroll data.
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 0.1,

  integrations: [
    Sentry.replayIntegration({
      maskAllText: true,
      maskAllInputs: true,
      blockAllMedia: true,
    }),
    // Logs: console.warn and console.error go to Sentry Logs (console.log stays local).
    Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
  ],
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
