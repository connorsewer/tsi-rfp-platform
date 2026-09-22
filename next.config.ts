import type { NextConfig } from "next";

// Real packages run to tens of MB. src/proxy.ts matches every route, so its 10 MB cap applies too.
const nextConfig: NextConfig = {
  experimental: {
    serverActions: { bodySizeLimit: "50mb" },
    proxyClientMaxBodySize: "50mb",
  },
};

export default nextConfig;
