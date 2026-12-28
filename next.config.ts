// Staging Preview is a no-DB, no-outbound-service build. Production stays unchanged.
const stagingPreview = process.env.VERCEL_ENV === "preview" &&
  process.env.VERCEL_GIT_COMMIT_REF === "staging-branch";
const sanity = process.env.NEXT_PUBLIC_TIGERCORE_PREVIEW_SANITY === "true";
if (stagingPreview) {
  const expected: Record<string, string> = {
    NEXT_PUBLIC_TIGERCORE_PREVIEW_SANITY: "true",
    NEXT_PUBLIC_SUPABASE_URL: "https://supabase-preview.invalid",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "preview-disabled",
    SUPABASE_SERVICE_ROLE_KEY: "preview-disabled",
    GOOGLE_TTS_API_KEY: "preview-disabled",
    GOOGLE_GEMINI_API_KEY: "preview-disabled",
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: "preview-disabled",
    VAPID_PRIVATE_KEY: "preview-disabled",
    CRON_SECRET: "preview-disabled-not-a-production-secret",
    VAPID_SUBJECT: "mailto:preview@example.invalid",
    NEXT_PUBLIC_SITE_URL: "https://preview.invalid",
  };
  const missing = Object.keys(expected).filter(key => process.env[key] !== expected[key]);
  if (missing.length) throw new Error("Unsafe staging Preview configuration: " + missing.join(", "));
}
/** @type {import('next').NextConfig} */
const nextConfig = {
  async headers() {
    if (!(stagingPreview && sanity)) return [];
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; frame-src 'none'; form-action 'self'; object-src 'none';" },
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
      ],
    }];
  },
  // If you are using images from external sources
  images: {
    unoptimized: true, 
  },
  // This helps Vercel optimize the build
  output: 'standalone',
  // kuromoji reads its dictionary files from disk at runtime — keep it out of the
  // bundle and make sure the dict ships with the route that uses it.
  serverExternalPackages: ['kuromoji'],
  outputFileTracingIncludes: {
    '/api/reader/words': ['./node_modules/kuromoji/dict/**'],
    '/api/reader/forms': ['./node_modules/kuromoji/dict/**'],
  },
}

module.exports = nextConfig