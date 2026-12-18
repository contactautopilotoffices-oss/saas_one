import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

const nextConfig: NextConfig = {
  // Allow localtunnel domains in dev
  allowedDevOrigins: ['*.loca.lt', '192.168.0.224:3000', '192.168.0.224'],

  // Optimized standalone output for Vercel deployment
  // output: 'standalone',

  /**
   * The build skips the TypeScript check; GitHub runs it instead.
   *
   * .github/workflows/typecheck.yml runs the same check on every pull request into main, and branch protection
   * makes it required for everyone, admins included. So code with a type error cannot reach main, and checking it
   * again here only added about 3.5 minutes to every Vercel build.
   *
   * Only deploy main: a deploy from any other branch is not type-checked by either side. If the GitHub check or
   * its branch protection is ever removed, set this back to false.
   */
  typescript: { ignoreBuildErrors: true },

  // Disable x-powered-by header for security
  poweredByHeader: false,

  // React strict mode for catching potential problems
  reactStrictMode: true,

  // Silence Turbopack warning in dev (serwist adds a webpack config)
  turbopack: {},

  /**
   * NATIVE MODULES THE BUNDLER MUST NOT TOUCH.
   *
   * @napi-rs/canvas ships a compiled .node binary. Webpack tried to parse it as
   * JavaScript and the production build failed outright:
   *
   *     Module parse failed: Unexpected character '�' (1:0)
   *     ./node_modules/@napi-rs/canvas-darwin-arm64/skia.darwin-arm64.node
   *
   * Listing it here leaves it as a runtime require in the server bundle, which
   * is the only way a platform-specific binary can work — the right one is
   * resolved on the machine that runs it, not baked in at build time.
   *
   * pdfjs-dist is here for the same reason it is everywhere else: it reaches
   * for canvas and worker files that a bundler mangles.
   *
   * Reached from backend/lib/ocr/rasterize.ts, which turns a scanned PDF into
   * page images for OCR.
   */
  serverExternalPackages: ['@napi-rs/canvas', 'pdfjs-dist', 'ffmpeg-static'],

  /**
   * Chromium for routes that generate PDFs.
   *
   * @sparticuz/chromium finds its browser through a path it works out at runtime, so
   * Next's file tracing cannot see the bin folder and leaves it out of the deployment.
   * The route then fails on Vercel with: The input directory ".../bin" does not exist.
   *
   * Listed only for routes that print a PDF, because the folder is 66 MB and
   * must not be copied into every function.
   */
  outputFileTracingIncludes: {
    '/api/cron/meeting-assistant': ['./node_modules/ffmpeg-static/ffmpeg'],
    '/api/task-manager/meetings/*': ['./node_modules/ffmpeg-static/ffmpeg'],
    '/interview-brief/*/document': ['./node_modules/@sparticuz/chromium/bin/**/*'],
    '/api/public/interview/*/jd': ['./node_modules/@sparticuz/chromium/bin/**/*'],
    '/api/hr/onboarding': ['./node_modules/@sparticuz/chromium/bin/**/*'],
    '/api/hr/exits': ['./node_modules/@sparticuz/chromium/bin/**/*'],
    '/api/candidates/generated-offer': ['./node_modules/@sparticuz/chromium/bin/**/*', './backend/lib/candidates/offer-art/*.png'],
    '/api/reports/task-manager-usage/pdf': ['./node_modules/@sparticuz/chromium/bin/**/*'],
    '/api/cron/task-manager-report': ['./node_modules/@sparticuz/chromium/bin/**/*'],
  },

  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'xvucakstcmtfoanmgcql.supabase.co',
        port: '',
        pathname: '/storage/v1/object/public/**',
      },
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
        port: '',
        pathname: '/**',
      },
    ],
  },

  // Security headers (additional to middleware)
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'on'
          },
        ],
      },
    ];
  },
};

/**
 * Sentry build step. Adds Sentry's instrumentation and, when SENTRY_AUTH_TOKEN is set (Vercel and CI only, never
 * committed), uploads source maps so production stack traces show the real file and line. Without the token the
 * build still works; it just skips the upload. Client source maps are removed from the deployed output either way.
 */
export default withSentryConfig(nextConfig, {
  org: "sahil-gorde",
  project: "saas-one",
  authToken: process.env.SENTRY_AUTH_TOKEN,

  // Only print source map upload logs in CI.
  silent: !process.env.CI,

  // Upload a larger set of client source maps so more frames are readable.
  widenClientFileUpload: true,

  // Upload once after all webpack builds finish instead of once per build (faster).
  useRunAfterProductionCompileHook: true,
});
