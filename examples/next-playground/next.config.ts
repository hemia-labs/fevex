import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  distDir: process.env.FEVEX_NEXT_DIST_DIR ?? ".next",
  async redirects() {
    return [{ source: '/slack', destination: '/?agent=slack-support', permanent: false }];
  },
};

export default nextConfig;
