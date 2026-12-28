import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Does not announce which software, for whoever looks for its known faults.
  poweredByHeader: false,
  // The usual protections, on every answer: a file is only what we say it is, no
  // other site can show ours inside its own, and forms are sent only to us.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
          },
        ],
      },
    ];
  },
  experimental: {
    serverActions: {
      // The only form is "Reportar um erro": a few short fields. Anything
      // larger is refused before it is read (default 1 MB; 4 November 2026).
      bodySizeLimit: "16kb",
    },
  },
};

export default nextConfig;
