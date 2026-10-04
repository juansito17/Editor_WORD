import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Agent SDK launches its bundled Claude Code binary from node_modules.
  serverExternalPackages: ["pdfjs-dist", "@anthropic-ai/claude-agent-sdk"],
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
};

export default nextConfig;
