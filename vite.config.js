import { defineConfig } from "vite";
export default defineConfig({
  resolve: { alias: { "react-native": "react-native-web" } },
  esbuild: { jsx: "automatic" },
  server: {
    host: "127.0.0.1",
    port: 5180,
    strictPort: true,
    watch: {
      ignored: ["**/docs/**", "**/data/**", "**/*.tmp", "**/~$*"],
    },
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${process.env.PORT || 3020}`,
        changeOrigin: false,
      },
    },
  },
});
