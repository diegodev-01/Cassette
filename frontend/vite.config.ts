/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg"],
      manifest: {
        name: "Cassette",
        short_name: "Cassette",
        description: "Build, customize and share retro cassette mixtapes.",
        display: "standalone",
        start_url: "/",
        background_color: "#121315",
        theme_color: "#121315",
        icons: [
          { src: "pwa-192x192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512x512.png", sizes: "512x512", type: "image/png" },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        // Precache the app shell (JS, CSS, HTML, icons) and the self-hosted label fonts
        // (woff2 only: that is the only font format the build emits, see src/fonts.css).
        globPatterns: ["**/*.{js,css,html,svg,png,ico,webmanifest,woff2}"],
        navigateFallback: "index.html",
      },
    }),
  ],
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    globals: true,
    // The App tests render the whole console and take 2 to 3 s alone. When every test file runs
    // in parallel they cross the 5 s default, so the limit is raised. A real hang still fails.
    testTimeout: 15_000,
  },
});
