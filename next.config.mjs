/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The build checks the types of what it ships. Tests and scripts are checked by `npm run typecheck`, which CI runs first; checking
  // them here as well took over 2 GB of memory, more than Node allows itself on a machine with 8 GB.
  typescript: { tsconfigPath: 'tsconfig.build.json' },
  // The idle Next.js dev badge sat over the autonomy chip at 390 px (QA pass 3 QA-10). Errors and Insights still show.
  devIndicators: false,
  transpilePackages: ['@xterm/xterm', '@xterm/addon-fit'],
  // node-pty is a native addon, and the tree-sitter package ships WASM files it reads by path: load both from
  // node_modules at runtime instead of bundling them. unzipper names an optional AWS package that is not installed, which stops a bundler.
  serverExternalPackages: ['@resvg/resvg-js', '@lydell/node-pty', '@vscode/tree-sitter-wasm', 'unpdf', 'quickjs-emscripten-core', '@jitl/quickjs-wasmfile-release-asyncify', 'nodemailer', 'imapflow', 'ws', 'baileys', 'exceljs', 'unzipper'],
  experimental: {
    serverActions: { bodySizeLimit: '32mb' },
  },
  // The bundled fonts (Inter, Source Serif 4, JetBrains Mono) are read by path from node_modules when a design is drawn, exported or
  // shown, so the build must ship those files with the routes that read them.
  outputFileTracingIncludes: {
    '/api/codesign/**': ['./node_modules/@fontsource/inter/files/*.woff2', './node_modules/@fontsource-variable/source-serif-4/files/*.woff2', './node_modules/@fontsource-variable/jetbrains-mono/files/*.woff2'],
    '/api/tic/**': ['./node_modules/@fontsource/inter/files/*.woff2', './node_modules/@fontsource-variable/source-serif-4/files/*.woff2', './node_modules/@fontsource-variable/jetbrains-mono/files/*.woff2'],
  },
  // No other site may show Codoptic inside its own page: approvals are given here, and a hidden frame could catch a click.
  // frame-src limits what the page itself may frame to its own origin and blob: files (the PDF preview, the graph view); a card's
  // view cannot use this, it has its own policy, but a navigation inside a card must not reach another address either.
  async headers() {
    return [{ source: '/:path*', headers: [{ key: 'Content-Security-Policy', value: "frame-ancestors 'self'; frame-src 'self' blob:" }, { key: 'X-Frame-Options', value: 'SAMEORIGIN' }] }];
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
