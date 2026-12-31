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
      // Kurspal needs the internet anyway, and the offline copy kept showing the old site after an update
      // (after the sign-in fix of 2026-12-31, returning visitors still got the broken page). This version
      // removes that copy from browsers that have it and reloads them. Keep it: they pick it up on their next visit.
      selfDestroying: true,
      injectRegister: false,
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
