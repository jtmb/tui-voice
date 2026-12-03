/**
 * The plugin's `./gui-experimental` entry.
 *
 * The renderer half lives in `gui_renderer.tsx` (window code and no Node
 * imports); the main-process half lives in `gui_main.ts` (read-aloud and
 * keybind files). Keeping them in separate modules is what guarantees that the
 * window's setup can never reach `node:fs`, `node:os` or `node:path`, and why
 * a missing `process` global no longer prevents the Voice surface from loading.
 */
import { Plugin } from "@opencode/plugin/gui"
import { definition, setup } from "./gui_renderer"
import { main } from "./gui_main"

export { definition }

export default Plugin.define({ ...definition, setup, main })
