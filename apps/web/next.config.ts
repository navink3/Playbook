import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { NextConfig } from 'next';

/**
 * Headers sent with every page and response (security review S-08): no other site may show the
 * Hub in a frame (so nobody can be tricked into clicking Approve inside someone else's page),
 * browsers must not guess content types, other sites see only the Hub's address in Referer, and,
 * when the Hub is served over HTTPS, browsers keep to HTTPS for a year. Screens also get the full
 * content security policy, with a new nonce each request, from proxy.ts
 * (content-security-policy.ts); the frame-ancestors policy here covers the API and MCP too.
 */
export function securityHeaders(appUrl: string | undefined): { key: string; value: string }[] {
  const headers = [
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  ];
  if (appUrl?.startsWith('https://'))
    headers.push({ key: 'Strict-Transport-Security', value: 'max-age=31536000' });
  return headers;
}

/**
 * Reads the nearest .env above a folder into the environment, without replacing anything already
 * set; returns the file it read. These headers are fixed when the app is built, and the build
 * reads settings files only from apps/web, not from the workspace's .env where the Hub keeps
 * them: without this a hosted copy would be built without the "always use HTTPS" header (review
 * after Wave 9, finding 10). The same rule as core's loadWorkspaceEnvironment.
 */
export function loadWorkspaceSettings(from: string = process.cwd()): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const file = join(dir, '.env');
    if (existsSync(file)) {
      process.loadEnvFile(file);
      return file;
    }
    if (dirname(dir) === dir) return undefined;
  }
}

const config: NextConfig = {
  // No "X-Powered-By: Next.js".
  poweredByHeader: false,
  async headers() {
    loadWorkspaceSettings();
    return [{ source: '/:path*', headers: securityHeaders(process.env.APP_URL) }];
  },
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
