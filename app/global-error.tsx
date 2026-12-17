"use client";

// Last-resort error page for the App Router: shown when the root layout itself fails.
// Reports the error to Sentry, then shows Next.js's default error screen.
import * as Sentry from "@sentry/nextjs";
import NextError from "next/error";
import { useEffect } from "react";

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html>
      <body>
        {/* The App Router gives no status code here, so 0 shows the generic message. */}
        <NextError statusCode={0} />
      </body>
    </html>
  );
}
