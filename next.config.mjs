/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@xterm/xterm', '@xterm/addon-fit'],
  // node-pty is a native addon: load it from node_modules at runtime instead of bundling it.
  serverExternalPackages: ['@lydell/node-pty'],
  experimental: {
    serverActions: { bodySizeLimit: '32mb' },
  },
  turbopack: {
    rules: {
      // DSL examples and fixtures are imported as strings.
      '*.txt': { type: 'raw' },
    },
  },
  // Same rule for webpack builds (`next build --webpack`).
  webpack(config) {
    config.module.rules.push({ test: /\.txt$/, type: 'asset/source' });
    return config;
  },
};

export default nextConfig;
