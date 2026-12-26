import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@evidencebudget/shared"],
};

export default nextConfig;
