import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// cf uses this to build the Worker, for both `cf dev` and `cf deploy`.
export default defineConfig({ plugins: [cloudflare()] });
