import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";
import { VitePWA } from "vite-plugin-pwa";

const port = Number(process.env.PORT ?? "5173");
const basePath = process.env.BASE_PATH ?? "/";

export default defineConfig({
  base: basePath,
  plugins: [
    react(),
    tailwindcss({ optimize: false }),
    runtimeErrorOverlay(),
    VitePWA({
      registerType: "autoUpdate",
      base: basePath,
      includeAssets: ["kurspal-logo.png", "apple-touch-icon.png", "pwa-192.png", "kurspal-icon-512.png"],
      manifest: {
        name: "Kurspal — AI Study Companion",
        short_name: "Kurspal",
        description: "Break down assignments, write discussion posts in your own voice, and understand confusing topics faster.",
        theme_color: "#0d0e13",
        background_color: "#0d0e13",
        display: "standalone",
        scope: basePath,
        start_url: basePath,
        icons: [
          {
            src: "pwa-192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "kurspal-icon-512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "kurspal-icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        // The service worker may answer only for the app's own screens. Everything else must reach the server:
        // the Clerk Google callback (/api/__clerk/v1/oauth_callback) never completed when it got index.html
        // instead, and public pages and real 404s come from the server too.
        navigateFallbackAllowlist: [/^\/(?:courses|assignments|workspace|tone-profile|checkout|sign-in|sign-up)(?:\/|$)/],
        globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: "CacheFirst",
            options: {
              cacheName: "google-fonts-cache",
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
    ...(process.env.NODE_ENV !== "production" &&
    process.env.REPL_ID !== undefined
      ? [
          await import("@replit/vite-plugin-cartographer").then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, ".."),
            }),
          ),
          await import("@replit/vite-plugin-dev-banner").then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@assets": path.resolve(import.meta.dirname, "..", "..", "attached_assets"),
    },
    dedupe: ["react", "react-dom", "@clerk/react", "@clerk/shared"],
  },
  optimizeDeps: {
    include: ["@clerk/react", "@clerk/shared", "@clerk/themes"],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },
  server: {
    port,
    strictPort: true,
    host: "0.0.0.0",
    allowedHosts: true,
    fs: {
      strict: true,
    },
  },
  preview: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
