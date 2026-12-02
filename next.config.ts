import type { NextConfig } from "next";

const staticExport = process.env.STATIC_EXPORT === "1";
const pagesBasePath = "/programming-adventure-viewer";

const nextConfig: NextConfig = {
  serverExternalPackages: ["better-sqlite3"],
  // The class-accounts end-to-end tests build into a folder of their own (NEXT_DIST_DIR=.next-cloud), so they never
  // replace the regular build.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  env: {
    NEXT_PUBLIC_STATIC_EXPORT: staticExport ? "1" : "",
    NEXT_PUBLIC_BASE_PATH: staticExport ? pagesBasePath : "",
    // Only the end-to-end tests set this: the site then talks to the local Firebase emulators. Always defined here,
    // so in every other build the emulator code is dropped (CI checks that it is).
    NEXT_PUBLIC_FIREBASE_EMULATORS: process.env.NEXT_PUBLIC_FIREBASE_EMULATORS === "1" ? "1" : "",
  },
};

if (staticExport) {
  nextConfig.output = "export";
  nextConfig.basePath = pagesBasePath;
  nextConfig.assetPrefix = pagesBasePath;
  nextConfig.trailingSlash = true;
  nextConfig.images = { unoptimized: true };
  nextConfig.pageExtensions = ["tsx", "jsx", "mdx"];
}

export default nextConfig;
