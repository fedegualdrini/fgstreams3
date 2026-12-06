/** @type {import('next').NextConfig} */
const isDev = process.env.NODE_ENV === 'development';

const nextConfig = {
  env: {
    // Netlify provides deploy context at build time, not in serverless runtimes.
    // Only these non-secret namespace fields are baked into the Next.js build.
    LPF_CACHE_CONTEXT: process.env.CONTEXT || 'dev',
    LPF_CACHE_BRANCH: process.env.BRANCH || '',
  },
  experimental: {
    // Keep impit's platform-specific native HTTP client out of webpack bundles.
    serverComponentsExternalPackages: ['impit'],
  },
  images: {
    // Serve provider thumbnails, team logos and channel artwork directly.
    // Avoid hosted image-transformation quotas for the changing catalog.
    unoptimized: true,
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          {
            key: 'Content-Security-Policy',
            // frame-src https: blocks javascript:, data:, and http: iframes while
            // allowing the wide range of third-party HTTPS streaming embeds used by the app.
            value: [
              "default-src 'self'",
              // 'unsafe-eval' is required by Next.js webpack HMR in dev mode only.
              // Production builds never use eval(), so we omit it there.
              `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
              "font-src 'self' https://fonts.gstatic.com",
              "img-src 'self' data: https:",
              // hls.js fetches HLS segments via XHR — must be in connect-src, not media-src.
              "connect-src 'self' https:",
              // https: covers all sports stream embeds + VidSrc (vidsrcme.ru)
              "frame-src https:",
              // blob: is required for HLS.js Media Source Extensions
              "media-src 'self' https: blob:",
            ].join('; '),
          },
        ],
      },
      {
        // Dynamic pages default to `no-store`, which keeps browsers from restoring them
        // on Back/Forward (the whole page and its data are fetched again). `no-cache`
        // still revalidates on every normal navigation, so freshness is unchanged.
        source: '/match/:path*',
        headers: [
          { key: 'Cache-Control', value: 'private, no-cache, max-age=0, must-revalidate' },
        ],
      },
      {
        // Same browser behaviour as the match pages above, plus an edge window.
        //
        // The listing is identical for every visitor and getCatalog already serves
        // it from a 60 s data cache, so rendering it per request never bought any
        // freshness — it only bought one function invocation per page view. The two
        // CDN windows below add up to that same 60 s, so the page a visitor sees is
        // no older than before; it just arrives from the edge.
        //
        // Netlify-CDN-Cache-Control is read and stripped by Netlify's CDN, so it
        // never reaches the browser, and it takes precedence there over the
        // Cache-Control above. `durable` lets every edge node reuse one render
        // instead of invoking the function once per region. The Next.js adapter
        // leaves both headers alone when this one is already set
        // (@netlify/plugin-nextjs/dist/run/headers.js, setCacheControlHeaders).
        source: '/',
        headers: [
          { key: 'Cache-Control', value: 'public, no-cache, max-age=0, must-revalidate' },
          {
            key: 'Netlify-CDN-Cache-Control',
            value: 'public, durable, s-maxage=30, stale-while-revalidate=30',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
