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
};

export default nextConfig;
