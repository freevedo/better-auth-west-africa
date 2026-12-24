import type { NextConfig } from "next";

// Without this, Next sees the library's lockfile one folder up and may take that folder as the root.
const config: NextConfig = {
  turbopack: { root: import.meta.dirname },
  // Both stop `next dev` from writing AGENTS.md into the folder.
  experimental: { agentUpgrade: false },
  agentRules: false,
};

export default config;
