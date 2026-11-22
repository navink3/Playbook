import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@hub/contracts', '@hub/core', '@hub/db'],
  typedRoutes: false,
  // Document and spreadsheet readers used by @hub/core run as plain Node packages, not bundled.
  serverExternalPackages: ['unpdf', 'mammoth', 'read-excel-file'],
  experimental: {
    // Uploads go through forms (server actions) and the request filter (proxy.ts), which cap
    // bodies at 1 MB and 10 MB by default. Allow just over the largest upload core accepts
    // (documents, 25 MB); core/files refuses anything larger with a clear error.
    serverActions: { bodySizeLimit: '26mb' },
    proxyClientMaxBodySize: '26mb',
  },
  // Workspace packages import their own files with .js specifiers (NodeNext). Webpack maps them to
  // the .ts sources; Turbopack in this Next.js version cannot, so dev and build use webpack.
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js'],
      '.mjs': ['.mts', '.mjs'],
    };
    return webpackConfig;
  },
};

export default config;
