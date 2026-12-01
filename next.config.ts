import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // Document uploads go through a server action; the app allows files up to 2 MB
    serverActions: { bodySizeLimit: "3mb" },
  },
};

export default nextConfig;
