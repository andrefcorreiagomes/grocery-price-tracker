"use client";

import "./globals.css";
import PageError from "./error";

/** The same message when the frame around every page (layout.tsx) is what failed. */
export default function GlobalError(props: { error: unknown; retry: () => void }) {
  return (
    <html lang="pt-PT">
      <body>
        <PageError {...props} />
      </body>
    </html>
  );
}
