// vite.config.js — iNaturaQuizz (PWA : règles séparées pour quiz vs meta-API)
// Basé sur ton fichier : manifeste conservé, SW en generateSW, proxy dev.
// Changements clés PWA :
//  - /api/quiz-question => NetworkOnly (toujours frais, anti-répétitions)
//  - /api/taxa/autocomplete & /api/observations/species_counts => StaleWhileRevalidate
//  - images iNaturalist => CacheFirst (TTL 7 jours)

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import path from "path";
import { spaNavigationAllowlist } from "./config/spa-routes.mjs";

export default defineConfig({
  // Prevent stale optimized-deps chunk references in dev after dependency graph changes.
  optimizeDeps: {
    force: true,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@components": path.resolve(__dirname, "./src/components"),
      "@pages": path.resolve(__dirname, "./src/pages"),
      "@services": path.resolve(__dirname, "./src/services"),
      "@contexts": path.resolve(__dirname, "./src/context"),
      "@hooks": path.resolve(__dirname, "./src/hooks"),
      "@utils": path.resolve(__dirname, "./src/utils"),
      "@features": path.resolve(__dirname, "./src/features"),
      "@shared": path.resolve(__dirname, "./src/shared"),
      "@styles": path.resolve(__dirname, "./src/styles"),
      "@locales": path.resolve(__dirname, "./src/locales"),
    },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: [
        'fonts/*.woff2', // Include fonts for caching
      ],
      manifest: {
        name: "iNaturaQuizz",
        short_name: "iNatura",
        start_url: "/",
        display: "standalone",
        background_color: "#263321",
        theme_color: "#283618",
        icons: [
          { src: "/android-chrome-192x192.png", sizes: "192x192", type: "image/png" },
          { src: "/android-chrome-512x512.png", sizes: "512x512", type: "image/png" },
          { src: "/android-chrome-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        mode: "production",
        sourcemap: false,
        disableDevLogs: true,
        cleanupOutdatedCaches: true,
        // Même liste de routes que l'hébergement : aucun faux 200 sur les scans.
        navigateFallbackAllowlist: spaNavigationAllowlist,
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          // 0) Fonts: CacheFirst for performance
          {
            urlPattern: /\.woff2$/,
            handler: "CacheFirst",
            options: {
              cacheName: "fonts-cache",
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 }, // 1 year
              cacheableResponse: { statuses: [200] },
            },
          },
          // 1) META-API en SWR (autocomplete + species_counts)
          {
            urlPattern: ({ url }) =>
              /^\/api\/(taxa\/autocomplete|observations\/species_counts)/.test(url.pathname),
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "api-meta-swr",
              expiration: { maxEntries: 300, maxAgeSeconds: 60 * 60 }, // 1h
              cacheableResponse: { statuses: [200] },
            },
          },
          // 2) QUIZ en NetworkOnly (évite de resservir la même question)
          {
            urlPattern: ({ url }) => url.pathname === "/api/quiz-question",
            handler: "NetworkOnly",
            options: {
              cacheName: "api-quiz-no-cache",
            },
          },
          // 3) Catch-all API : NetworkOnly (sécurité)
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/api/"),
            handler: "NetworkOnly",
            options: {
              cacheName: "api-no-cache",
            },
          },
          // 3b) Supabase Auth & PostgREST : NetworkOnly (jamais en cache SW)
          {
            urlPattern: /^https:\/\/[a-z0-9-]+\.supabase\.co\//,
            handler: "NetworkOnly",
            options: {
              cacheName: "supabase-no-cache",
            },
          },
          // 4) Médias CC miroités sur Cloudflare R2 : CacheFirst CORS (non-opaque 200)
          {
            urlPattern: /^https:\/\/media\.inaturaquizz\.com\/media\/photos\//,
            handler: "CacheFirst",
            options: {
              cacheName: "r2-photos",
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 600, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            urlPattern: /^https:\/\/media\.inaturaquizz\.com\/media\/sounds\//,
            handler: "CacheFirst",
            options: {
              cacheName: "r2-sounds",
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          // 5) Images iNaturalist (fallback custom / live drip) : CacheFirst avec TTL
          {
            urlPattern: /^https:\/\/static\.inaturalist\.org\/photos\//,
            handler: "CacheFirst",
            options: {
              cacheName: "inat-photos",
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 400, maxAgeSeconds: 60 * 60 * 24 * 7 },
            },
          },
          {
            urlPattern: /^https:\/\/inaturalist-open-data\.s3\.amazonaws\.com\//,
            handler: "CacheFirst",
            options: {
              cacheName: "inat-photos-legacy",
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 7 },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  server: {
    port: 5173,
    open: false,
    // Proxy utile en dev : le front appelle /api => redirigé vers localhost:3001
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
    },
  },
  build: {
    sourcemap: false,
    target: "esnext",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          const normalizedId = id.split(path.sep).join("/");
          if (normalizedId.includes("/node_modules/react-router")) return "router";
          if (normalizedId.includes("/node_modules/@supabase/")) {
            return "zz_supabase";
          }
          if (
            normalizedId.includes("/node_modules/leaflet/") ||
            normalizedId.includes("/node_modules/react-leaflet/") ||
            normalizedId.includes("/node_modules/@react-leaflet/")
          ) {
            return "zz_leaflet";
          }
          return "vendor";
        },
      },
    },
  },
});
