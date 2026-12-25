import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

test("Desktop transparent background matches the web root selector's specificity", () => {
  const css = readFileSync(new URL("../gui/orb.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
  for (const selector of [":root", "body"]) {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    assert.ok(rules.some(([, list, declarations]) =>
      list.split(",").map(s => s.trim()).includes(selector) &&
      /background:\s*transparent\s*;/.test(declarations)), selector)
  }
  const build = readFileSync(new URL("../tools/build_voice.py", import.meta.url), "utf8")
  assert.match(build, /<style>\{css\} [^\n]*gui\/orb\.css/, "Desktop override must follow web CSS")
})
