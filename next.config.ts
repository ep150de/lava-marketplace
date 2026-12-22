import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async redirects() {
    return [
      {
        // Time Locks section was renamed from "Trust Fund"
        source: "/trust-fund",
        destination: "/time-locks",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
