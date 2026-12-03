import { defineConfig } from "vite"
import { gui } from "@opencode/plugin/gui/vite"
import { join } from "node:path"

// The settings page shows this stamp so a screenshot proves which build the
// Desktop renderer actually loaded. Unset builds stay byte-reproducible; a
// release build passes VOICE_BUILD and records its bundle hash beside it.
const build = process.env.VOICE_BUILD ?? "dev"

export default defineConfig({
  define: { __VOICE_BUILD__: JSON.stringify(build) },
  plugins: [gui({
    outFile: process.env.TUI_VOICE_BUILD_DIR
      ? join(process.env.TUI_VOICE_BUILD_DIR, "gui-experimental.cjs")
      : undefined,
  })],
})
