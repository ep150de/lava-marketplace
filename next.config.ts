import type { NextConfig } from "next";
import { execSync } from "child_process";

/**
 * Short commit hash shown in the UI so a deployment's freshness is visible.
 * Uses Vercel's commit SHA in deployments, the local git hash otherwise.
 */
function getBuildHash(): string {
  if (process.env.VERCEL_GIT_COMMIT_SHA) {
    return process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7);
  }
  try {
    return execSync("git rev-parse --short HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "dev";
  }
}

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_HASH: getBuildHash(),
  },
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
