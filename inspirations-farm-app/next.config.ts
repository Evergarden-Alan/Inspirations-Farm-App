import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
];

const nextConfig: NextConfig = {
  distDir: process.env.FARM_NEXT_DIST_DIR || ".next",
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "**.biliimg.com" },
      { protocol: "https", hostname: "**.hdslb.com" },
    ],
  },
  async headers() {
    const noStoreHeaders = [{ key: "Cache-Control", value: "private, no-store" }, ...securityHeaders];
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/", headers: noStoreHeaders },
      { source: "/login", headers: noStoreHeaders },
      { source: "/inspirations", headers: noStoreHeaders },
      { source: "/inspirations/:path*", headers: noStoreHeaders },
      { source: "/jottings", headers: noStoreHeaders },
      { source: "/jottings/:path*", headers: noStoreHeaders },
      { source: "/api/:path*", headers: noStoreHeaders },
    ];
  },
};

export default nextConfig;
