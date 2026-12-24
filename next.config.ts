
import type {NextConfig} from 'next';

// Host publik Cloudflare R2 (foto produk & QRIS toko retail) untuk
// next/image: subdomain r2.dev selalu diizinkan; domain sendiri diambil
// dari R2_PUBLIC_BASE_URL bila terpasang. URL Firebase lama tetap di
// remotePatterns di bawah.
const r2PublicHost = (() => {
  try {
    return process.env.R2_PUBLIC_BASE_URL
      ? new URL(process.env.R2_PUBLIC_BASE_URL).hostname
      : null;
  } catch {
    return null;
  }
})();

const nextConfig: NextConfig = {
  /* config options here */
  images: {
    // Tanpa Vercel Image Optimization: kuota transformasi tim terbatas
    // dan foto produk/QRIS di R2 menghasilkan banyak varian lebar.
    // Gambar disajikan langsung dari R2; ukurannya dibatasi saat
    // unggah (maks 800px, lihat src/lib/image-upload-spec.ts).
    // remotePatterns dipertahankan untuk validasi host next/image.
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'placehold.co',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'era5758.co.id',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'storage.googleapis.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'firebasestorage.googleapis.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '**.r2.dev',
        port: '',
        pathname: '/**',
      },
      ...(r2PublicHost
        ? [
            {
              protocol: 'https' as const,
              hostname: r2PublicHost,
              port: '',
              pathname: '/**',
            },
          ]
        : []),
    ],
  },
  // Core next settings
  output: 'standalone',

  // Ensure ALL server-only packages are treated as externals for server components
  serverExternalPackages: [
    'firebase-admin',
    'genkit',
    '@genkit-ai/core',
    'genkitx-openai',
    '@genkit-ai/firebase',
    '@genkit-ai/next',
    '@genkit-ai/google-genai',
    'zod',
  ],

  // Konfigurasi turbopack kosong untuk membungkam peringatan webpack (Next 16)
  turbopack: {},

  webpack: (config, { isServer }) => {
    if (!isServer) {
      // Prevent server-only packages from being bundled into client builds
      config.resolve.fallback = {
        ...config.resolve.fallback,
        'firebase-admin': false,
        'child_process': false,
        'fs': false,
        'net': false,
        'tls': false,
        'os': false,
        'path': false,
        'crypto': false,
        'http2': false,
        'dns': false,
        'async_hooks': false,
        'dgram': false,
      };
    }
    return config;
  },
};

export default nextConfig;
