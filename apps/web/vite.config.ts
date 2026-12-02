import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// UI SDK parts and ECharts are discovered lazily (page chunks, dynamic imports); on a cold dev cache that
// re-optimises mid-session and reloads modules ("Invalid hook call"). Pre-bundling them up front keeps
// `cf dev` / the e2e runs deterministic.
const PREBUNDLE = [
  "@ui-sdk/react/button",
  "@ui-sdk/react/collapsible",
  "@ui-sdk/react/dialog",
  "@ui-sdk/react/field",
  "@ui-sdk/react/input",
  "@ui-sdk/react/meter",
  "@ui-sdk/react/number-input",
  "@ui-sdk/react/pagination",
  "@ui-sdk/react/progress",
  "@ui-sdk/react/segmented-control",
  "@ui-sdk/react/select",
  "@ui-sdk/react/slider",
  "@ui-sdk/react/switch",
  "@ui-sdk/react/tabs",
  "@ui-sdk/react/toast",
  "@ui-sdk/react/tooltip",
  "echarts/core",
  "echarts/charts",
  "echarts/components",
  "echarts/renderers",
];

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
  optimizeDeps: { include: PREBUNDLE },
});
