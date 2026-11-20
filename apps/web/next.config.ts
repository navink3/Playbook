import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@hub/contracts', '@hub/core', '@hub/db'],
  typedRoutes: false,
};

export default config;
