import type { NextConfig } from "next";
import { commercialRewrites } from "./src/lib/marketing/routes";

const nextConfig: NextConfig = {
  // The Agent SDK launches its bundled Claude Code binary from node_modules.
  serverExternalPackages: ["pdfjs-dist", "@anthropic-ai/claude-agent-sdk"],
  experimental: {
    // src/proxy.ts makes Next buffer every API body in memory, silently truncating it past
    // this size (default 10 MB). Equal to MAX_API_BODY_BYTES, which the proxy enforces.
    // /api/sessions (large session saves) is outside the proxy and streams its own body.
    proxyClientMaxBodySize: "30mb",
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        { key: "X-Frame-Options", value: "DENY" },
      ],
    }];
  },
  // Commercial edition: the landing page at /, the editor at /editor (see the module).
  async rewrites() {
    return commercialRewrites();
  },
};

export default nextConfig;
