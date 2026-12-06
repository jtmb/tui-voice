import assert from "node:assert/strict"
import { existsSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import {
  buttonByText,
  clickTab,
  createHarness,
  evidenceDirectory,
  keybindRow,
  keybindRows,
  tabKey,
  tabLabels,
} from "./gui_harness.mjs"

// W4/W5: the shipped Desktop bundle in a headless happy-dom window. No app, no
// browser, no UI automation. Run with:
//   node --conditions=browser --test tests/gui_harness.test.mjs
const EVIDENCE = evidenceDirectory()
console.log(`gui harness evidence: ${EVIDENCE}`)

const TAB_LABELS = ["Voices", "Dictation", "Read-aloud", "Live", "Keybinds"]
const PANEL_MARKERS = {
  Voices: "Browse voices",
  Dictation: "Each turn is transcribed locally and inserted at the caret.",
  "Read-aloud": "Speak each completed reply once with the selected local voice.",
  // Desktop Live (2026-12-04): the tab now holds the real Live settings.
  Live: "OpenCode accepts the finished message",
  Keybinds: "Voice setting:",
}

function newSessionEditor(h, text) {
  const form = h.document.createElement("form")
  form.dataset.slot = "new-session-composer"
  const editor = h.document.createElement("div")
  editor.setAttribute("data-component", "composer-editor")
  editor.setAttribute("role", "textbox")
  editor.setAttribute("contenteditable", "true")
  editor.setAttribute("dir", "auto")
  editor.style.visibility = "visible"
  editor.getClientRects = () => [{}]
  editor.textContent = text
  form.append(editor)
  h.body.append(form)
  form.addEventListener("submit", () => assert.fail("manual dictation must not submit"))
  const operations = []
  editor.addEventListener("input", () => operations.push(editor.textContent))
  h.document.execCommand = (command, _ui, value) => {
    assert.equal(h.document.activeElement, editor)
    assert.ok(command === "insertText" || command === "delete")
    const selection = h.document.getSelection()
    const range = selection.getRangeAt(0)
    assert.ok(editor.contains(range.commonAncestorContainer))
    range.deleteContents()
    if (command === "insertText") range.insertNode(h.document.createTextNode(value))
    editor.dispatchEvent(new h.window.Event("input", {bubbles: true}))
    return true
  }
  return {form, editor, operations}
}

test("New Session: bottom dictation control and shortcut edit only the draft before the first send", async () => {
  const h = createHarness()
  const {editor, operations} = newSessionEditor(h, "Typed prefix:")
  const footer = h.document.createElement("div")
  h.body.append(footer)
      let unmount
  try {
    unmount = h.mountSlot("window.bottom", footer)
    assert.equal(footer.querySelector("button")?.textContent, "Start dictation")
    assert.equal(h.commands.dictate.editable, true)
    footer.querySelector("button").click()
    await h.settle()
    const calls = () => h.calls.filter(call => call.method === "dictation").map(call => call.input)
    assert.equal(calls().length, 1, JSON.stringify({
      notices: h.toasts, notifications: h.notifications, signalAborted: h.ctx.signal.aborted,
      button: footer.querySelector("button")?.textContent, documentOwner: editor.ownerDocument === h.document,
    }))
    const [{turnID, sessionID}] = calls()
    assert.ok(turnID)
    assert.equal(sessionID, undefined)
    const emit = (phase, text) => h.events.voice.dictation.forEach(listener => listener({turnID, phase, text}))
    emit("listening")
    emit("partial", "(gunshots) [typing sounds] (dra")
    assert.equal(editor.textContent, "Typed prefix:")
    assert.deepEqual(operations, [])
    emit("partial", "(dramatic music) open the (keyboard clicking) folder (whooshing sounds)")
    assert.equal(editor.textContent, "Typed prefix: open the folder")
    emit("partial", "open the file")
    assert.equal(editor.textContent, "Typed prefix: open the file")
    h.commands.dictate.run()
    await h.settle()
    assert.deepEqual(calls(), [{action: "start", turnID}, {action: "stop", turnID}])
    emit("ready", "(tense music) open the file [MUSIC PLAYING] now (the music)")
    emit("ready", "duplicate")
    assert.equal(editor.textContent, "Typed prefix: open the file now (the music)")
    assert.deepEqual(operations, ["Typed prefix: open the folder", "Typed prefix: open the file", "Typed prefix: open the file now (the music)"])
    assert.deepEqual(h.tabs, [])
  } finally {
    unmount?.()
    h.dispose()
  }
})

test("New Session: marker-only ready IPC retracts owned preview but not the owner's edit", async () => {
  const h = createHarness()
  const {editor, operations} = newSessionEditor(h, "Typed:  ")
  const footer = h.document.createElement("div")
  h.body.append(footer)
  let unmount
  try {
    unmount = h.mountSlot("window.bottom", footer)
    const start = async () => {
      h.commands.dictate.run()
      await h.settle()
      const {turnID} = h.calls.filter(call => call.method === "dictation").at(-1).input
      return (phase, text) => h.events.voice.dictation.forEach(listener => listener({turnID, phase, text}))
    }
    const first = await start()
    first("partial", "gunshots")
    assert.equal(editor.textContent, "Typed:  gunshots")
    first("ready", "(gunshots)")
    first("ready", "late duplicate")
    assert.equal(editor.textContent, "Typed:  ")
    assert.deepEqual(operations, ["Typed:  gunshots", "Typed:  "])

    const second = await start()
    second("partial", "gunshots")
    editor.textContent = "Typed:  user corrected this"
    const selection = h.document.getSelection()
    const range = h.document.createRange()
    range.setStart(editor.firstChild, 2)
    range.setEnd(editor.firstChild, 4)
    selection.removeAllRanges()
    selection.addRange(range)
    const focus = h.document.activeElement
    second("ready", "(gunshots)")
    assert.equal(editor.textContent, "Typed:  user corrected this")
    assert.equal(selection.toString(), "pe")
    assert.equal(h.document.activeElement, focus)
    assert.deepEqual(operations, ["Typed:  gunshots", "Typed:  ", "Typed:  gunshots"])
    assert.deepEqual(h.tabs, [])
  } finally {
    unmount?.()
    h.dispose()
  }
})

test("New Session: marker-only ready does not remove a word inside a manual edit", async () => {
  const h = createHarness()
  const {editor, operations} = newSessionEditor(h, "")
  const footer = h.document.createElement("div")
  h.body.append(footer)
  let unmount
  try {
    unmount = h.mountSlot("window.bottom", footer)
    h.commands.dictate.run()
    await h.settle()
    const {turnID} = h.calls.filter(call => call.method === "dictation").at(-1).input
    const emit = (phase, text) => h.events.voice.dictation.forEach(listener => listener({turnID, phase, text}))
    emit("partial", "gunshots")
    assert.equal(editor.textContent, "gunshots")
    editor.textContent = "notgunshots"
    emit("ready", "(gunshots)")
    emit("ready", "late duplicate")
    assert.equal(editor.textContent, "notgunshots")
    assert.deepEqual(operations, ["gunshots"])
    assert.deepEqual(h.tabs, [])
  } finally {
    unmount?.()
    h.dispose()
  }
})

test("the model-loading notice clears on ready-model and the pill shows a real ellipsis", async () => {
  const h = createHarness()
  newSessionEditor(h, "")
  const footer = h.document.createElement("div")
  h.body.append(footer)
  let unmount
  try {
    unmount = h.mountSlot("window.bottom", footer)
    footer.querySelector("button").click()
    await h.settle()
    const [{turnID}] = h.calls.filter(call => call.method === "dictation").map(call => call.input)
    const emit = (phase, text) => h.events.voice.dictation.forEach(listener => listener({turnID, phase, text}))
    emit("model")
    emit("listening")
    assert.equal(h.pill.label, "Listening · loading model…")
    emit("ready-model")
    assert.equal(h.pill.label, "Listening…")
    assert.doesNotMatch(h.pill.label, /â/, "no double-encoded ellipsis")
    // A model notice that arrives after listening must not demote the pill to "starting".
    emit("model")
    assert.equal(h.pill.label, "Listening · loading model…")
    emit("idle")
    assert.equal(h.pill.label, "Voice")
  } finally {
    unmount?.()
    h.dispose()
  }
})

test("a late ready-model cannot wake a turn the user already stopped", async () => {
  const h = createHarness()
  h.setCurrentSession({id: "ses_existing", server: {data: {on: () => () => {}}}})
  try {
    h.commands.dictate.run()
    await h.settle()
    const {turnID} = h.calls.find(call => call.method === "dictation").input
    const emit = (phase, text) => h.events.voice.dictation.forEach(listener => listener({turnID, sessionID: "ses_existing", phase, text}))
    emit("model")
    emit("listening")
    assert.equal(h.pill.label, "Listening · loading model…")
    // Stop: the phase moves to transcribing until the helper confirms.
    h.commands.dictate.run()
    await h.settle()
    emit("ready-model")
    assert.equal(h.pill.label, "Transcribing…")
    emit("ready", "done")
    assert.equal(h.pill.label, "Voice")
  } finally {
    h.dispose()
  }
})

test("the Voice settings page names the build it was loaded from", async () => {
  const h = createHarness()
  try {
    const [registered] = h.registrations.settingsPages
    h.navigateSettings(registered.id)
    const page = h.settingsPage
    assert.ok(page, "settings page renders")
    const stamp = page.textContent ?? ""
    assert.match(stamp, /Desktop build \S+/, "a build stamp is visible for screenshot identity")
  } finally {
    h.dispose()
  }
})

test("a stuck transcription can always be cancelled from the pill", async () => {
  const h = createHarness()
  h.setCurrentSession({id: "ses_existing", server: {data: {on: () => () => {}}}})
  try {
    h.commands.dictate.run()
    await h.settle()
    const {turnID} = h.calls.find(call => call.method === "dictation").input
    const emit = (phase, text) => h.events.voice.dictation.forEach(listener => listener({turnID, sessionID: "ses_existing", phase, text}))
    emit("listening")
    h.commands.dictate.run()
    await h.settle()
    emit("transcribing")
    assert.equal(h.pill.label, "Transcribing…")
    assert.equal(h.pill.rows.find(row => row.id === "dictate").label, "Cancel transcription")
    // The escape hatch: the same control must leave the running state.
    h.pill.rows.find(row => row.id === "dictate").run()
    await h.settle()
    assert.equal(h.pill.label, "Voice")
    assert.ok(h.toasts.some(toast => toast.title === "Voice cancelled"), "cancellation is reported")
    assert.ok(h.calls.some(call => call.method === "dictation" && call.input.action === "abandon" && call.input.turnID === turnID),
      "cancel targets the abandoned turn even after the surface resets")
    // A late final from the abandoned turn must not be inserted.
    emit("ready", "stale words")
    assert.equal(h.pill.label, "Voice")
  } finally {
    h.dispose()
  }
})

test("waiting chat and New Session controls abandon only the captured turn before the start reply", async () => {
  for (const newSession of [false, true]) {
    const releases = []
    const h = createHarness({dictation: input => input.action === "start"
      ? new Promise(resolve => releases.push(resolve))
      : {ok: true, phase: input.action === "stop" ? "transcribing" : "idle"}})
    const draft = newSession ? newSessionEditor(h, "Typed:") : undefined
    const footer = h.document.createElement("div")
    h.body.append(footer)
    let unmount
    if (!newSession) h.setCurrentSession({id: "same-chat", visit: {}, server: {data: {on: () => () => {}}}})
    try {
      if (newSession) unmount = h.mountSlot("window.bottom", footer)
      const action = () => newSession
        ? footer.querySelector("button").click()
        : h.pill.rows.find(row => row.id === "dictate").run()
      const calls = () => h.calls.filter(call => call.method === "dictation").map(call => call.input)
      action()
      await h.settle()
      const [first] = calls()
      assert.ok(first.turnID)
      assert.equal(first.sessionID, newSession ? undefined : "same-chat")
      h.commands.dictate.run()
      assert.deepEqual(calls().at(-1), {action: "stop", turnID: first.turnID})
      await h.settle()
      if (newSession) assert.equal(footer.querySelector("button").textContent, "Cancel transcription")
      action()
      await h.settle()
      assert.deepEqual(calls().at(-1), {action: "abandon", turnID: first.turnID})
      action()
      await h.settle()
      const second = calls().at(-1)
      assert.equal(second.action, "start")
      assert.notEqual(second.turnID, first.turnID)
      releases[0]({ok: false, error: "stale start failure"})
      await h.settle()
      const emit = (turn, phase, text) => h.events.voice.dictation.forEach(listener =>
        listener({turnID: turn.turnID, sessionID: turn.sessionID, phase, text}))
      emit(first, "listening")
      emit(first, "ready", "stale transcript")
      assert.equal(calls().length, 4)
      if (draft) assert.equal(draft.editor.textContent, "Typed:")
      else assert.notEqual(h.pill.label, "Voice")
      assert.ok(!h.toasts.some(toast => /stale start failure/.test(toast.description ?? "")))
      releases[1]({ok: true, phase: "starting"})
      emit(second, "listening")
      emit(second, "ready", "current final")
      emit(second, "ready", "duplicate")
      if (draft) assert.equal(draft.editor.textContent, "Typed: current final")
    } finally {
      for (const resolve of releases) resolve({ok: true, phase: "starting"})
      unmount?.()
      h.dispose()
    }
  }
})

test("New Session: navigation stops a draft turn and never sends its final to another editor", async () => {
  const h = createHarness()
  const first = newSessionEditor(h, "First:")
  const footer = h.document.createElement("div")
  h.body.append(footer)
  let unmount
  try {
    unmount = h.mountSlot("window.bottom", footer)
    h.commands.dictate.run()
    await h.settle()
    const firstCall = h.calls.find(call => call.method === "dictation")
    assert.ok(firstCall, "draft command started capture")
    const {turnID} = firstCall.input
    first.form.remove()
    const second = newSessionEditor(h, "Second:")
    await h.settle()
    assert.ok(h.calls.some(call => call.method === "dictation" && call.input.action === "stop" && call.input.turnID === turnID))
    h.events.voice.dictation.forEach(listener => listener({turnID, phase: "ready", text: "only for the first draft"}))
    assert.equal(second.editor.textContent, "Second:")
    assert.equal(second.operations.length, 0)
    assert.ok(h.toasts.some(toast => String(toast.description).includes("original draft")))
    h.setCurrentSession({id: "ses_existing", server: {data: {on: () => () => {}}}})
    assert.equal(footer.querySelector("button"), null)
  } finally {
    unmount?.()
    h.dispose()
  }
})

test("New Session: shell mode and ambiguous editors cannot start dictation", async () => {
  const h = createHarness()
  const first = newSessionEditor(h, "Shell command")
  first.editor.dir = "ltr"
  const footer = h.document.createElement("div")
  h.body.append(footer)
  let unmount
  try {
    unmount = h.mountSlot("window.bottom", footer)
    assert.equal(footer.querySelector("button"), null)
    h.commands.dictate.run()
    first.editor.dir = "auto"
    const second = newSessionEditor(h, "Another editor")
    await h.settle()
    assert.equal(footer.querySelector("button"), null)
    h.commands.dictate.run()
    await h.settle()
    assert.equal(h.calls.some(call => call.method === "dictation"), false)
    assert.equal(first.editor.textContent, "Shell command")
    assert.equal(second.editor.textContent, "Another editor")
  } finally {
    unmount?.()
    h.dispose()
  }
})

function panelCount(harness, label) {
  const text = harness.settingsPage?.textContent ?? ""
  return text.includes(PANEL_MARKERS[label]) ? 1 : 0
}

function assertFiveTabs(harness) {
  assert.deepEqual(tabLabels(harness), TAB_LABELS)
}

function openSettings(options) {
  const harness = createHarness(options)
  harness.navigateSettings("tui-voice")
  return harness
}

test("Voice Settings is a native page reachable from Settings, the pill and /voices", async () => {
  const h = createHarness()
  try {
    const [page] = h.registrations.settingsPages
    assert.equal(h.registrations.settingsPages.length, 1)
    assert.equal(page.id, "tui-voice")
    assert.equal(page.title, "Voice")
    assert.equal(page.page, undefined, "dedicated Settings sidebar page")
    assert.equal(page.entries[0].id, page.id)
    h.navigateSettings(page.id)
    assert.equal(h.settingsPage.querySelector("h1").textContent, "Voice")
    assert.equal(h.settingsPage.hasAttribute("data-settings-layout"), true, "modern host provides the page layout")
    await h.settle()
    const refreshes = h.calls.filter(call => call.method === "clones").length

    h.closeSettings()
    const row = h.pill.rows.find(item => item.id === "settings")
    assert.equal(row.label, "Voice settings")
    row.run()
    assert.ok(h.settingsPage)
    await h.settle()
    assert.equal(h.calls.filter(call => call.method === "clones").length, refreshes + 1)
    const mounted = h.settingsPage
    row.run()
    assert.equal(h.settingsPage, mounted, "navigating to the current page does not remount it")

    h.closeSettings()
    assert.equal(h.commands.voices.slash.name, "voices")
    h.commands.voices.run()
    assert.ok(h.settingsPage)
    assert.deepEqual(h.settingsRequests, [page.id, page.id, page.id])
    assert.equal(h.dialogs.length, 0, "no Voice settings overlay")
    assert.equal(buttonByText(h, "Done"), null, "Settings owns navigation")
  } finally {
    h.dispose()
  }
})

test("Desktop without the newer framing components still uses the native Settings route", async () => {
  const h = openSettings({ legacySettings: true })
  try {
    assert.equal(h.settingsPage.querySelector("h1").textContent, "Voice")
    assert.equal(h.settingsPage.hasAttribute("data-settings-layout"), false)
    assertFiveTabs(h)
    clickTab(h, "Read-aloud")
    assert.ok(h.settingsPage.querySelector('[role="switch"][aria-label="Read replies aloud"]'))
    assert.equal(h.dialogs.length, 0)
  } finally {
    h.dispose()
  }
})

test("W4: the native Voice page renders the tablist with exactly the five tabs", async () => {
  const h = openSettings()
  try {
    await h.settle()
    assert.ok(h.settingsPage, "the shipped Voice settings page mounted")
    assertFiveTabs(h)
    assert.equal(h.document.querySelectorAll('[role="tablist"][aria-label="Voice settings sections"]').length, 1)
    assert.equal(h.document.querySelectorAll('[role="tablist"] button').length, 5)
    const tab = h.document.querySelector('[role="tab"][aria-selected="true"]')
    const panel = h.document.getElementById(tab.getAttribute("aria-controls"))
    assert.equal(tab.tabIndex, 0)
    assert.equal(panel.getAttribute("aria-labelledby"), tab.id)
  } finally {
    h.dispose()
  }
})

test("W4: ArrowRight x5 wraps, ArrowLeft wraps to Keybinds, Home/End jump", async () => {
  const h = openSettings()
  try {
    await h.settle()
    assert.equal(panelCount(h, "Voices"), 1)
    for (let step = 0; step < 5; step++) tabKey(h, "ArrowRight")
    assert.deepEqual(tabLabels(h), TAB_LABELS)
    assert.equal(panelCount(h, "Voices"), 1, "five ArrowRight presses wrap to Voices")
    tabKey(h, "ArrowLeft")
    assert.equal(panelCount(h, "Keybinds"), 1, "ArrowLeft from Voices lands on Keybinds")
    tabKey(h, "Home")
    assert.equal(panelCount(h, "Voices"), 1, "Home goes to the first tab")
    tabKey(h, "End")
    assert.equal(panelCount(h, "Keybinds"), 1, "End goes to the last tab")
  } finally {
    h.dispose()
  }
})

test("W4: each tab shows only its own panel", async () => {
  const h = openSettings()
  try {
    await h.settle()
    for (const label of TAB_LABELS) {
      clickTab(h, label)
      await h.settle(0)
      const visible = TAB_LABELS.filter(other => panelCount(h, other) === 1)
      assert.deepEqual(visible, [label], `${label} shows only its panel`)
    }
  } finally {
    h.dispose()
  }
})

test("W4: opening, switching tabs and leaving Settings cause zero store writes", async () => {
  const h = createHarness()
  try {
    await h.settle()
    const before = h.writes.length
    h.navigateSettings("tui-voice")
    await h.settle()
    for (const label of ["Dictation", "Read-aloud", "Live", "Keybinds", "Voices"]) {
      clickTab(h, label)
      await h.settle(0)
    }
    h.navigateSettings("general")
    await h.settle(0)
    assert.equal(h.settingsPage, null, "the host unmounted Voice on navigation")
    assert.equal(h.document.querySelectorAll('[role="dialog"]').length, 0)
    assert.equal(h.writes.length, before, `no prefs write from page navigation: ${JSON.stringify(h.writes.slice(before))}`)
  } finally {
    h.dispose()
  }
})

test("Leaving Voice settings stops the preview and clone recording", async () => {
  const h = openSettings()
  try {
    await h.settle()
    const voice = [...h.settingsPage.querySelectorAll('[aria-label="Matching voices"] button')]
      .find(node => node.textContent.trim().startsWith("Velvet"))
    voice.click()
    assert.ok(h.calls.some(call => call.method === "speak"))
    buttonByText(h, "Cloned voices").click()
    const name = h.settingsPage.querySelector('input[aria-label="Voice name"]')
    name.value = "Harness clone"
    name.dispatchEvent(new h.window.Event("input"))
    buttonByText(h, "Record").click()
    assert.ok(h.calls.some(call => call.method === "recordClone"))

    h.navigateSettings("general")
    assert.equal(h.calls.filter(call => call.method === "stopClone").length, 1)
    assert.ok(h.calls.some(call => call.method === "stopSpeech"))
  } finally {
    h.dispose()
  }
})

test("Escape cancels shortcut capture; leaving Voice also releases it", async () => {
  const h = openSettings()
  try {
    await h.settle()
    clickTab(h, "Keybinds")
    buttonByText(h, "Set shortcut").click()
    assert.equal(h.commands.voices.run(), false, "armed capture suppresses Voice commands")
    h.escape()
    assert.match(h.settingsPage.textContent, /Capture cancelled/)
    assert.equal(h.settingsRequests.length, 0)

    buttonByText(h, "Set shortcut").click()
    h.navigateSettings("general")
    const event = h.keydown(h.body, { key: "F12" })
    assert.equal(event.defaultPrevented, false)
    assert.equal(h.calls.some(call => call.method === "set"), false)
    h.commands.voices.run()
    assert.deepEqual(h.settingsRequests, ["tui-voice"], "commands work again after unmount")
  } finally {
    h.dispose()
  }
})

test("W4: selecting a voice writes prefs.voice", async () => {
  const h = openSettings()
  try {
    await h.settle()
    const group = h.settingsPage.querySelector('[role="group"][aria-label="Matching voices"]')
    assert.ok(group, "voice list rendered")
    const velvet = [...group.querySelectorAll("button")].find(node => node.textContent.trim().startsWith("Velvet"))
    assert.ok(velvet, "Velvet is listed")
    velvet.click()
    await h.settle()
    assert.equal(h.ctx.stores.prefs.value.voice, "velvet")
    assert.ok(
      h.writes.some(write => write.store === "prefs" && write.value.voice === "velvet"),
      `prefs.voice write recorded: ${JSON.stringify(h.writes)}`,
    )
  } finally {
    h.dispose()
  }
})

test("W4: the Read-aloud switch writes through ReadAloudSync and the pill follows", async () => {
  const h = openSettings()
  try {
    await h.settle()
    clickTab(h, "Read-aloud")
    await h.settle(0)
    const switchButton = h.settingsPage.querySelector('[role="switch"][aria-label="Read replies aloud"]')
    assert.ok(switchButton, "Read-aloud switch rendered")
    assert.equal(switchButton.getAttribute("aria-checked"), "false")
    switchButton.click()
    await h.settle(40)
    const writes = h.calls.filter(call => call.client === "read-aloud" && call.method === "write")
    assert.equal(writes.length, 1, "one ReadAloudSync write")
    assert.equal(writes[0].input.readAloud, true)
    assert.equal(h.ctx.stores.prefs.value.readAloud, true)
    assert.equal(switchButton.getAttribute("aria-checked"), "true", "switch follows the store")
    const auto = h.pill?.rows?.find(row => row.id === "auto")
    assert.equal(auto?.label, "Read replies aloud: On", "the pill row follows the same setting")
  } finally {
    h.dispose()
  }
})

test("W4: light and dark host tokens reach the Settings page; snapshot every tab in both", async () => {
  const written = []
  for (const theme of ["light", "dark"]) {
    const h = createHarness({ theme })
    try {
      await h.settle()
      h.navigateSettings("tui-voice")
      await h.settle()
      assert.ok(h.settingsPage, `${theme} page mounted`)
      assert.equal(h.document.documentElement.getAttribute("data-theme"), theme)
      assert.equal(
        h.document.documentElement.style.getPropertyValue("--v2-text-text-base"),
        theme === "dark" ? "#e8e8e8" : "#161616",
      )
      for (const label of TAB_LABELS) {
        clickTab(h, label)
        await h.settle(0)
        const file = join(EVIDENCE, `${label.toLowerCase().replaceAll(" ", "-")}-${theme}.html`)
        const root = h.document.documentElement
        writeFileSync(file, `<!doctype html>\n<html data-theme="${theme}" style="${root.style.cssText}">\n<meta charset="utf-8">\n<title>${label} ${theme}</title>\n${h.settingsPage.outerHTML}\n</html>\n`, "utf8")
        written.push(file)
      }
    } finally {
      h.dispose()
    }
  }
  assert.equal(written.length, 10)
  for (const file of written) {
    assert.ok(existsSync(file), `snapshot exists: ${file}`)
    assert.ok(statSync(file).size > 2000, `snapshot contains the shipped page: ${file}`)
  }
  assert.equal(new Set(written.map(file => file.split("\\").at(-1))).size, 10)
  console.log(`gui harness snapshots: ${EVIDENCE} (${written.length} files)`)
})

// ---------------------------------------------------------------------------
// W5 - Keybinds
// ---------------------------------------------------------------------------

function labelsOf(harness) {
  return keybindRows(harness).map(({ label, row }) => [label, Boolean(row)])
}

test("W5: the Keybinds tab lists every voice action with the effective host bind", async () => {
  const h = openSettings({effective: {"tui-voice.read-last": ["Ctrl", "Alt", "Shift", "U"]}})
  try {
    await h.settle()
    clickTab(h, "Keybinds")
    await h.settle(0)
    assert.deepEqual(labelsOf(h), [
      ["Start or stop dictation", true],
      ["Read the last reply aloud", true],
      ["Read replies aloud", true],
      ["Open the voice library", true],
    ])
    for (const [label, expected] of [
      ["Start or stop dictation", "Ctrl+Shift+V"],
      ["Read the last reply aloud", "Ctrl+Alt+Shift+U"],
      ["Read replies aloud", "Ctrl+Shift+M"],
    ]) {
      const row = keybindRow(h, label)
      assert.match(row.textContent, new RegExp(`OpenCode shortcut \\(effective\\): ${expected.replaceAll("+", "\\+")}`))
    }
    assert.match(keybindRow(h, "Open the voice library").textContent, /OpenCode shortcut \(effective\): Not set/)
    assert.equal(h.commands["tui-voice.read-last"].bind, "mod+alt+shift+u")
    assert.match(keybindRow(h, "Read the last reply aloud").textContent, /Voice setting: Default Ctrl\+Alt\+Shift\+U/)
  } finally {
    h.dispose()
  }
})

test("W5: capturing a free chord saves through KeybindSync and updates Command.bind", async () => {
  const h = openSettings()
  try {
    await h.settle()
    clickTab(h, "Keybinds")
    await h.settle(0)
    const row = keybindRow(h, "Read the last reply aloud")
    const set = [...row.querySelectorAll("button")].find(node => node.textContent.trim() === "Set shortcut")
    assert.ok(set, "Set shortcut rendered")
    set.click()
    await h.settle(0)
    const event = h.keydown(h.window, { key: "9", ctrlKey: true, shiftKey: true })
    assert.equal(event.defaultPrevented, true, "the capture consumes the chord")
    await h.settle(60)
    const saved = h.calls.filter(call => call.client === "keybinds" && call.method === "set")
    assert.equal(saved.length, 1)
    assert.deepEqual(saved[0].input, { action: "read-last", value: "mod+shift+9" })
    assert.equal(h.commands["tui-voice.read-last"].bind, "mod+shift+9", "registered Command.bind follows")
    assert.equal(h.commands["tui-voice.dictate"].bind, "mod+shift+v", "other commands keep their bind")
    assert.match(keybindRow(h, "Read the last reply aloud").textContent, /Voice setting: Ctrl\+Shift\+9/)
  } finally {
    h.dispose()
  }
})

test("W5: an OpenCode default collision names the action and waits for confirmation", async () => {
  const h = openSettings()
  try {
    await h.settle()
    clickTab(h, "Keybinds")
    await h.settle(0)
    const row = keybindRow(h, "Read the last reply aloud")
    ;[...row.querySelectorAll("button")].find(node => node.textContent.trim() === "Set shortcut").click()
    await h.settle(0)
    h.keydown(h.window, { key: "p", ctrlKey: true })
    await h.settle(60)
    assert.equal(h.confirmations.length, 1, "a conflict asks once")
    assert.match(h.confirmations[0].description, /OpenCode default for Open the command palette/)
    assert.match(h.confirmations[0].description, /command\.palette\.show/)
    assert.equal(h.confirmations[0].confirm, "Use anyway", "recorded: a collision needs confirmation, not a hard block")
    const status = [...h.settingsPage.querySelectorAll('[role="status"]')].map(node => node.textContent).join("\n")
    assert.match(status, /Shortcut not changed/, "the declined confirmation is reported")
    const saved = h.calls.filter(call => call.client === "keybinds" && call.method === "set")
    assert.equal(saved.length, 0, "not confirmed: the write is withheld")
    assert.equal(h.commands["tui-voice.read-last"].bind, "mod+alt+shift+u", "binding unchanged")
  } finally {
    h.dispose()
  }
})

test("W5: a duplicate voice chord warns naming the other action", async () => {
  const h = openSettings({ keybindBinds: { dictate: "mod+shift+9" } })
  try {
    await h.settle()
    clickTab(h, "Keybinds")
    await h.settle(0)
    assert.match(keybindRow(h, "Start or stop dictation").textContent, /Voice setting: Ctrl\+Shift\+9/)
    const row = keybindRow(h, "Read the last reply aloud")
    ;[...row.querySelectorAll("button")].find(node => node.textContent.trim() === "Set shortcut").click()
    await h.settle(0)
    h.keydown(h.window, { key: "9", ctrlKey: true, shiftKey: true })
    await h.settle(60)
    assert.equal(h.confirmations.length, 1)
    assert.match(h.confirmations[0].description, /already used by Start or stop dictation/)
    assert.match(h.confirmations[0].description, /tui-voice\.dictate/)
    assert.equal(h.calls.filter(call => call.client === "keybinds" && call.method === "set").length, 0)
  } finally {
    h.dispose()
  }
})

test("W5: Reset restores the default chord", async () => {
  const h = openSettings({ keybindBinds: { dictate: "mod+shift+9" } })
  try {
    await h.settle()
    clickTab(h, "Keybinds")
    await h.settle(0)
    assert.equal(h.commands["tui-voice.dictate"].bind, "mod+shift+9", "custom bind loaded")
    const row = keybindRow(h, "Start or stop dictation")
    const reset = [...row.querySelectorAll("button")].find(node => node.textContent.trim() === "Reset")
    assert.ok(reset, "Reset renders for a custom bind")
    reset.click()
    await h.settle(60)
    const cleared = h.calls.filter(call => call.client === "keybinds" && call.method === "clear")
    assert.equal(cleared.length, 1)
    assert.deepEqual(cleared[0].input, { action: "dictate" })
    assert.equal(h.commands["tui-voice.dictate"].bind, "mod+shift+v", "default restored reactively")
    assert.match(keybindRow(h, "Start or stop dictation").textContent, /Voice setting: Default Ctrl\+Shift\+V/)
  } finally {
    h.dispose()
  }
})

test("W5: read-last Reset replaces a saved Voice chord but not the native override", async () => {
  const h = openSettings({
    keybindBinds: {"read-last": "mod+shift+u"},
    effective: {"tui-voice.read-last": ["Ctrl", "Shift", "U"]},
  })
  try {
    await h.settle()
    clickTab(h, "Keybinds")
    await h.settle(0)
    assert.equal(h.commands["tui-voice.read-last"].bind, "mod+shift+u")
    const row = keybindRow(h, "Read the last reply aloud")
    const reset = [...row.querySelectorAll("button")].find(node => node.textContent.trim() === "Reset")
    assert.ok(reset)
    reset.click()
    await h.settle(60)
    assert.deepEqual(h.calls.filter(call => call.client === "keybinds" && call.method === "clear")
      .map(call => call.input), [{action: "read-last"}])
    assert.equal(h.commands["tui-voice.read-last"].bind, "mod+alt+shift+u")
    const readout = keybindRow(h, "Read the last reply aloud").textContent
    assert.match(readout, /Voice setting: Default Ctrl\+Alt\+Shift\+U/)
    assert.match(readout, /OpenCode shortcut \(effective\): Ctrl\+Shift\+U/)
  } finally {
    h.dispose()
  }
})

// ---------------------------------------------------------------------------
// Negative checks: the assertions above must fail for a real reason.
// ---------------------------------------------------------------------------

test("negative W4: a mutated tab label fails the five-tab assertion", async () => {
  const h = openSettings({
    mutateBundle: source => source.replace('"Live"', '"Living"'),
  })
  try {
    await h.settle()
    assert.deepEqual(tabLabels(h), ["Voices", "Dictation", "Read-aloud", "Living", "Keybinds"])
    assert.throws(() => assertFiveTabs(h), /Living|Keybinds/)
  } finally {
    h.dispose()
  }
})

test("negative W5: a colliding save reaches the IPC set, shows the refusal and leaves state unchanged", async () => {
  let attempts = 0
  const h = openSettings({
    confirm: true,
    keybindSet: input => {
      attempts += 1
      // The host answers a confirmed collision with a refusal. It names the
      // colliding action so the page text can be checked end to end.
      return { ok: false, status: "error", error: "Ctrl+P is already used by Open the command palette; the test host refused the save." }
    },
  })
  try {
    await h.settle()
    clickTab(h, "Keybinds")
    await h.settle(0)
    const row = keybindRow(h, "Read the last reply aloud")
    ;[...row.querySelectorAll("button")].find(node => node.textContent.trim() === "Set shortcut").click()
    await h.settle(0)
    h.keydown(h.window, { key: "p", ctrlKey: true })
    await h.settle(60)

    assert.equal(h.confirmations.length, 1, "the collision warns before saving")
    assert.match(h.confirmations[0].description, /Open the command palette/)
    assert.match(h.confirmations[0].description, /command\.palette\.show/)

    const saved = h.calls.filter(call => call.client === "keybinds" && call.method === "set")
    assert.equal(attempts, 1, "the confirmed colliding save reached the IPC set")
    assert.equal(saved.length, 1, "the IPC set was called exactly once")
    assert.deepEqual(saved[0].input, { action: "read-last", value: "mod+p" })

    const status = [...h.settingsPage.querySelectorAll('[role="status"]')].map(node => node.textContent).join("\n")
    assert.match(status, /the test host refused the save/, "the refusal is displayed")
    assert.match(status, /Open the command palette/, "the displayed refusal names the colliding action")

    assert.equal(h.commands["tui-voice.read-last"].bind, "mod+alt+shift+u", "Command.bind unchanged")
    assert.equal(h.commands["tui-voice.dictate"].bind, "mod+shift+v", "other Command.bind unchanged")
    assert.equal(h.commands["tui-voice.read-aloud"].bind, "mod+shift+m", "third Command.bind unchanged")
    assert.match(
      keybindRow(h, "Read the last reply aloud").textContent,
      /Voice setting: Default Ctrl\+Alt\+Shift\+U/,
      "the in-memory keybind store still renders the default",
    )
    assert.throws(
      () => assert.equal(h.commands["tui-voice.read-last"].bind, "mod+p"),
      /mod\+p/,
      "the real save assertion fails when the host refuses the write",
    )
  } finally {
    h.dispose()
  }
})

test("negative W5: a reserved collision is blocked before IPC and names the host action", async () => {
  const h = openSettings()
  try {
    await h.settle()
    clickTab(h, "Keybinds")
    await h.settle(0)
    const row = keybindRow(h, "Read the last reply aloud")
    ;[...row.querySelectorAll("button")].find(node => node.textContent.trim() === "Set shortcut").click()
    await h.settle(0)
    h.keydown(h.window, { key: "Tab", ctrlKey: true })
    await h.settle(60)
    assert.equal(h.confirmations.length, 0, "a reserved chord is a hard block, not a confirmation")
    assert.equal(
      h.calls.filter(call => call.client === "keybinds" && call.method === "set").length,
      0,
      "nothing reaches the IPC set",
    )
    const status = [...h.settingsPage.querySelectorAll('[role="status"]')].map(node => node.textContent).join("\n")
    assert.match(status, /reserved by OpenCode: Switch to the next session tab/)
    assert.equal(h.commands["tui-voice.read-last"].bind, "mod+alt+shift+u", "Command.bind unchanged")
    assert.match(keybindRow(h, "Read the last reply aloud").textContent, /Voice setting: Default Ctrl\+Alt\+Shift\+U/)
  } finally {
    h.dispose()
  }
})

export { EVIDENCE }

// ---- Desktop Live in the shipped bundle (2026-12-04 review: behaviour, not source text) ----
function liveServer({ id = "sidecar", local = true, title = "Fixture chat" } = {}) {
  const listeners = new Map()
  const prompts = []
  const interrupts = []
  const cancels = []
  const pending = new Map()
  const history = []
  let running = false
  const sessionInfo = sessionID => ({ id: sessionID, title, location: { directory: "/repo" }, model: { id: "chat", providerID: "fixture" } })
  const fire = (type, data, extra = {}) => { for (const h of [...(listeners.get(type) ?? [])]) h({ type, data, ...extra }) }
  function deliver(id, seq = 0) {
    const item = pending.get(id)
    if (!item) return
    pending.delete(id)
    history.push(item)
    fire("session.inbox.delivered", { sessionID: item.sessionID, inboxID: id }, { durable: { seq } })
  }
  const server = {
    id, local, connected: true, compatible: true,
    client: {
      session: {
        get: async ({ sessionID }) => sessionInfo(sessionID),
        switchModel: async () => {},
        prompt: async input => {
          prompts.push(input)
          const { sessionID, text } = input
          const id = input.id ?? `user-${prompts.length}`
          pending.set(id, { id, sessionID, text })
          // Admission during an older reply leaves the item pending until the
          // test drives delivery separately at the reply boundary.
          if (input.id && !running && input.resume !== false) queueMicrotask(() => {
            fire("session.execution.started", {sessionID}, {durable: {seq: 0}})
            deliver(id, 1)
          })
          return { id, sessionID }
        },
        interrupt: async input => { interrupts.push(input); return { interrupted: running } },
        inbox: {
          list: async ({ sessionID }) => [...pending.values()].filter(item => item.sessionID === sessionID),
          cancel: async input => {
            cancels.push(input)
            const { sessionID, inboxID } = input
            if (pending.get(inboxID)?.sessionID !== sessionID) throw new Error("not pending")
            pending.delete(inboxID)
            fire("session.inbox.cancelled", { sessionID, inboxID })
            return { id: inboxID, sessionID }
          },
        },
      },
      provider: { get: async () => ({ data: { id: "fixture", settings: { baseURL: "http://127.0.0.1:9/v1" } } }) },
      model: { list: async () => ({ data: [{ id: "chat", providerID: "fixture", enabled: true }] }) },
    },
    data: {
      session: { get: sessionInfo, status: () => running ? "running" : "idle", message: { list: () => history } },
      on(type, handler) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type).add(handler)
        return () => listeners.get(type).delete(handler)
      },
    },
  }
  return {
    server, prompts, interrupts, cancels, pending, history,
    running: value => { running = value },
    deliver,
    emit: fire,
  }
}

function liveHarness(options = {}) {
  const starts = []
  const h = createHarness({
    readAloud: { found: true, readAloud: true, updatedAt: 5, origin: "desktop-tab", surface: "desktop" },
    dictation: input => {
      if (input.action === "start") starts.push(input)
      return { ok: true, phase: input.action === "start" ? "starting" : input.action === "stop" ? "transcribing" : "idle" }
    },
    ...options,
  })
  let draft = ""
  const composer = {
    text: () => draft, insert: text => { draft += text }, setText: text => { draft = text }, focus() {},
    model: () => ({ providerID: "fixture", modelID: "chat" }),
  }
  h.ctx.screen.current = () => h.ctx.sessions.current() ? { composer } : undefined
  const emitVoice = (name, payload) => { for (const listener of h.events.voice[name] ?? []) listener(payload) }
  return { h, starts, composer, draft: () => draft, emitVoice }
}

for (const [caseName, main] of [
  ["before Live", {outdatedMain: true}],
  ["with the old Live playback protocol", {oldLiveSpeech: true}],
]) test(`Desktop Live (bundle): a main loaded ${caseName} is refused before capture`, async () => {
  // Owner report 2026-12-05: new window code, old main code (no Live): main ran
  // plain dictation, the pill said "Live · listening" and nothing was ever sent.
  const actions = []
  const { h } = liveHarness({
    ...main,
    dictation: input => { actions.push(input); return { ok: true, phase: "starting" } },
  })
  const s = liveServer()
  try {
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: s.server })
    await h.settle()
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    assert.deepEqual(actions, [], "no microphone turn was ever requested")
    assert.notEqual(h.pill.label, "Live · listening")
    assert.equal(h.pill.rows.find(row => row.id === "live").label, "Start Live conversation")
    assert.ok(h.toasts.some(toast => /different versions/.test(toast.description ?? "") && /Quit and reopen OpenCode/.test(toast.description ?? "")),
      "the toast names the version mismatch and the restart")
    assert.equal(s.prompts.length, 0, "nothing is sent")
  } finally {
    h.dispose()
  }
})

test("Desktop Live (bundle): starts Off, the pill turns it on in the open chat, a turn is sent and the pill follows", async () => {
  const { h, starts, emitVoice } = liveHarness()
  const s = liveServer()
  try {
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: s.server })
    await h.settle()
    assert.equal(starts.length, 0, "Live never starts by itself")
    assert.equal(h.pill.rows.find(row => row.id === "live").label, "Start Live conversation")
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    assert.equal(starts.length, 1)
    assert.equal(starts[0].conversation, true)
    assert.equal(starts[0].sessionID, "ses-a")
    const turnID = starts[0].turnID
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "listening", detail: "Fixture mic" })
    await h.settle()
    assert.equal(h.pill.label, "Live · listening")
    assert.ok(h.pill.rows.some(row => row.id === "live-mute"))
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "What changed?" })
    await h.settle()
    assert.deepEqual(s.prompts.map(p => p.text), ["What changed?"])
    // Read Last is refused while Live owns the speaker.
    await h.commands["read-last"].run()
    assert.ok(h.toasts.some(t => /Turn Live off to read the last reply/.test(t.description ?? "")))
  } finally { h.dispose() }
})

test("Desktop Live (bundle): ordinary read-aloud never speaks a Live reply; Live speaks its summary; after OFF read-aloud resumes", async () => {
  const { h, starts, emitVoice } = liveHarness()
  const s = liveServer()
  try {
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: s.server })
    await h.settle(60)
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    const turnID = starts[0].turnID
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "listening" })
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "Show me" })
    await h.settle()
    s.running(true)
    s.emit("session.step.started", { sessionID: "ses-a", assistantMessageID: "live-reply" }, { id: "e2", durable: { seq: 2 } })
    const text = "Here it is.\n```js\nsecretCode()\n```\nDone."
    s.emit("session.text.delta", { sessionID: "ses-a", assistantMessageID: "live-reply", ordinal: 0, delta: text }, { id: "e3", durable: { seq: 3 } })
    s.emit("session.text.ended", { sessionID: "ses-a", assistantMessageID: "live-reply", ordinal: 0, text }, { id: "e4", durable: { seq: 4 } })
    await h.settle()
    const speaks = () => h.calls.filter(c => c.client === "voice" && c.method === "speak").map(c => c.input)
    assert.deepEqual(speaks().map(input => input.text), ["Here it is."], "Live speaks phrase by phrase; read-aloud did not speak the whole reply")
    assert.ok(!speaks().some(input => /secretCode/.test(input.text)))
    // Finish Live's phrases as main would, then turn Live off. What was waiting
    // meanwhile goes in the next call together (one helper process per call).
    for (let i = 0; i < 3; i++) {
      for (const input of speaks()) emitVoice("speech", { requestID: input.requestID, sessionID: "ses-a", phase: "ready" })
      await h.settle()
    }
    assert.deepEqual(speaks().map(input => input.text), ["Here it is.", "Code skipped. Done."])
    s.running(false)
    s.emit("session.execution.succeeded", { sessionID: "ses-a" }, { id: "e5", durable: { seq: 5 } })
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    const stop = h.calls.find(c => c.client === "voice" && c.method === "dictation" && c.input.action === "stop")
    assert.ok(stop, "OFF asks main for a graceful stop")
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    await h.settle()
    assert.equal(h.pill.label, "Voice")
    // A late text.ended for Live's reply is still not read aloud after OFF.
    s.emit("session.text.ended", { sessionID: "ses-a", assistantMessageID: "live-reply", ordinal: 0, text }, { id: "e6", durable: { seq: 6 } })
    await h.settle()
    assert.equal(speaks().length, 2)
    // An ordinary reply is read aloud again once Live is off.
    s.emit("session.text.ended", { sessionID: "ses-a", assistantMessageID: "typed-reply", ordinal: 0, text: "Ordinary reply." }, { id: "e7" })
    await h.settle()
    assert.equal(speaks().at(-1).text, "Ordinary reply.")
  } finally { h.dispose() }
})

test("Desktop Live (bundle): OFF puts the last recognized words into the open chat's draft and never sends them", async () => {
  const { h, starts, emitVoice, draft } = liveHarness()
  const s = liveServer()
  try {
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: s.server })
    await h.settle()
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    const turnID = starts[0].turnID
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "listening" })
    await h.settle()
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "keep these words" })
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    await h.settle()
    assert.equal(draft(), "keep these words")
    assert.equal(s.prompts.length, 0)
  } finally { h.dispose() }
})

test("Desktop Live (bundle): switching to the same session ID on another server stops Live; words wait for the original chat", async () => {
  const { h, starts, emitVoice, draft } = liveHarness()
  const a = liveServer({ id: "sidecar" })
  const b = liveServer({ id: "http://remote:4096", local: false })
  try {
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: a.server })
    await h.settle()
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    const turnID = starts[0].turnID
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "listening" })
    await h.settle()
    h.setCurrentSession({ id: "ses-a", key: "http://remote:4096\nses-a", visit: {}, server: b.server })
    await h.settle()
    assert.ok(h.calls.some(c => c.client === "voice" && c.method === "dictation" && c.input.action === "stop"), "the chat change stopped Live")
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "for chat A only" })
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    await h.settle()
    assert.equal(draft(), "", "never written into the other server's chat")
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: a.server })
    await h.settle()
    assert.equal(draft(), "for chat A only")
    assert.equal(a.prompts.length + b.prompts.length, 0)
  } finally { h.dispose() }
})

test("Desktop Live (bundle): closing the window while Live is on releases the microphone", async () => {
  const { h, starts, emitVoice } = liveHarness()
  const s = liveServer()
  h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: s.server })
  await h.settle()
  h.pill.rows.find(row => row.id === "live").run()
  await h.settle()
  emitVoice("dictation", { turnID: starts[0].turnID, sessionID: "ses-a", phase: "listening" })
  await h.settle()
  h.dispose()
  await new Promise(done => setTimeout(done, 25))
  assert.ok(h.calls.some(c => c.client === "voice" && c.method === "dictation" && c.input.turnID === starts[0].turnID &&
    (c.input.action === "stop" || c.input.action === "abandon")), "teardown stops the Live capture")
})

test("Desktop Live (bundle): after a refused restart, a late text.ended for an earlier Live reply is still not read aloud", async () => {
  const { h, starts, emitVoice } = liveHarness()
  const s = liveServer()
  try {
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: s.server })
    await h.settle(60)
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    const turnID = starts[0].turnID
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "listening" })
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "Go" })
    await h.settle()
    s.running(true)
    s.emit("session.step.started", { sessionID: "ses-a", assistantMessageID: "old-live" }, { id: "x2", durable: { seq: 2 } })
    s.emit("session.text.delta", { sessionID: "ses-a", assistantMessageID: "old-live", ordinal: 0, delta: "Earlier answer. " }, { id: "x3", durable: { seq: 3 } })
    await h.settle()
    const speaks = () => h.calls.filter(c => c.client === "voice" && c.method === "speak").map(c => c.input)
    for (const input of speaks()) emitVoice("speech", { requestID: input.requestID, sessionID: "ses-a", phase: "ready" })
    // OFF, then a restart refused because the chat is still busy.
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    await h.settle()
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    assert.equal(h.pill.label, "Voice", "the restart was refused")
    assert.ok(h.toasts.some(t => /Wait for the current OpenCode response/.test(t.description ?? "")))
    const before = speaks().length
    s.emit("session.text.ended", { sessionID: "ses-a", assistantMessageID: "old-live", ordinal: 0, text: "Earlier answer. And more." }, { id: "x9", durable: { seq: 9 } })
    await h.settle()
    assert.equal(speaks().length, before, "read-aloud still recognises the earlier Live reply")
  } finally { h.dispose() }
})

test("Desktop Live (bundle): a reply with a Live reply's ID in another server's chat is still read aloud", async () => {
  const { h, starts, emitVoice } = liveHarness()
  const a = liveServer({ id: "sidecar" })
  const b = liveServer({ id: "http://remote:4096", local: false })
  try {
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: a.server })
    await h.settle(60)
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    const turnID = starts[0].turnID
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "listening" })
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "Go" })
    await h.settle()
    a.running(true)
    a.emit("session.step.started", { sessionID: "ses-a", assistantMessageID: "msg-1" }, { id: "y2", durable: { seq: 2 } })
    await h.settle()
    a.running(false)
    a.emit("session.execution.succeeded", { sessionID: "ses-a" }, { id: "y3", durable: { seq: 3 } })
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    await h.settle()
    assert.equal(h.pill.label, "Voice")
    // Another server's chat, same message ID, ordinary reply with read-aloud on.
    h.setCurrentSession({ id: "ses-b", key: "http://remote:4096\nses-b", visit: {}, server: b.server })
    await h.settle()
    b.emit("session.text.ended", { sessionID: "ses-b", assistantMessageID: "msg-1", ordinal: 0, text: "Ordinary reply elsewhere." }, { id: "z1" })
    await h.settle()
    const spoken = h.calls.filter(c => c.client === "voice" && c.method === "speak").map(c => c.input.text)
    assert.equal(spoken.at(-1), "Ordinary reply elsewhere.")
  } finally { h.dispose() }
})

test("Desktop Live (bundle): a reply in another chat that completes while Live is finishing is read once Live releases the speaker", async () => {
  const { h, starts, emitVoice } = liveHarness()
  const a = liveServer({ id: "sidecar" })
  try {
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: a.server })
    await h.settle(60)
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    const turnID = starts[0].turnID
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "listening" })
    await h.settle()
    // Switch to ordinary chat B (same server): Live stops, but A's mic has not reported `ready` yet.
    h.setCurrentSession({ id: "ses-b", key: "sidecar\nses-b", visit: {}, server: a.server })
    await h.settle()
    assert.ok(h.calls.some(c => c.client === "voice" && c.method === "dictation" && c.input.action === "stop"))
    a.emit("session.text.ended", { sessionID: "ses-b", assistantMessageID: "b-reply", ordinal: 0, text: "Chat B finished." }, { id: "b1" })
    await h.settle()
    const spoken = () => h.calls.filter(c => c.client === "voice" && c.method === "speak").map(c => c.input.text)
    assert.ok(!spoken().includes("Chat B finished."), "held while Live still owns the speaker")
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    await h.settle()
    assert.equal(spoken().at(-1), "Chat B finished.", "played once Live released the speaker")
  } finally { h.dispose() }
})

test("Desktop Live (bundle): a reply that completes while a start is being refused plays once Live is fully off", async () => {
  const { h, emitVoice } = liveHarness()
  const s = liveServer()
  // Hold the model check open; it will then refuse (no enabled model).
  let release
  const gate = new Promise(resolve => { release = resolve })
  s.server.client.model.list = async () => { await gate; return { data: [] } }
  try {
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: s.server })
    await h.settle(60)
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle()
    s.emit("session.text.ended", { sessionID: "ses-a", assistantMessageID: "typed", ordinal: 0, text: "Typed reply." }, { id: "t1" })
    await h.settle()
    const spoken = () => h.calls.filter(c => c.client === "voice" && c.method === "speak").map(c => c.input.text)
    assert.ok(!spoken().includes("Typed reply."), "held while Live is still starting")
    release()
    await h.settle(60)
    // Live is off again (the pill itself now says "Reading aloud": the reply plays).
    assert.equal(h.pill.rows.find(row => row.id === "live").label, "Start Live conversation", "the start was refused")
    assert.deepEqual(spoken().filter(text => text === "Typed reply."), ["Typed reply."], "played exactly once")
  } finally { h.dispose() }
})

// ---- Live preview in the originating chat's composer lane -------------------
function liveSession(s, id = "ses-a") {
  const key = `${s.server.id}\n${id}`
  return { id, key, tab: key, visit: {}, pending: false, server: s.server }
}

async function startLive(h, starts, emitVoice, s) {
  h.setCurrentSession(liveSession(s))
  await h.settle()
  h.pill.rows.find(row => row.id === "live").run()
  await h.settle()
  const turnID = starts[0].turnID
  emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "listening" })
  await h.settle()
  return turnID
}

function liveStrip(h) {
  const container = h.document.createElement("div")
  h.body.append(container)
  const unmount = h.mountSlot("window.bottom", container)
  const strip = () => container.querySelector('[data-tui-voice="live-words"]')
  const background = () => container.querySelector('[data-tui-voice="live-background"]')
  return { strip, label: () => h.pill.label, background, container, unmount }
}

test("Desktop Live words on screen (bundle): the composer label updates as words arrive and clears on admission", async () => {
  const { h, starts, emitVoice, draft } = liveHarness()
  const s = liveServer()
  const view = liveStrip(h)
  try {
    const turnID = await startLive(h, starts, emitVoice, s)
    assert.equal(view.label(), "Live · listening")
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "hello wor" })
    assert.equal(view.label(), "hello wor")
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "hello world, how" })
    assert.equal(view.label(), "hello world, how")
    assert.deepEqual(s.prompts, [], "the preview never submits")
    assert.equal(view.strip(), null, "no preview is mounted in the full-window strip")
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "Hello world, how are you?" })
    await h.settle()
    assert.deepEqual(s.prompts.map(p => p.text), ["Hello world, how are you?"])
    assert.doesNotMatch(view.label(), /hello|sending/i, "the words leave the label once accepted")
    assert.equal(draft(), "", "and the message box was never written")
  } finally { view.unmount(); h.dispose() }
})

test("Desktop Live words on screen (bundle): two turns enter the native queue before the old reply ends", async () => {
  const { h, starts, emitVoice, draft } = liveHarness()
  const s = liveServer()
  const view = liveStrip(h)
  try {
    const turnID = await startLive(h, starts, emitVoice, s)
    s.running(true)
    s.emit("session.execution.started", { sessionID: "ses-a" }, { durable: { seq: 1 } })
    s.emit("session.step.started", { sessionID: "ses-a", assistantMessageID: "old-reply" }, { durable: { seq: 2 } })
    const prompt = s.server.client.session.prompt
    let ack
    let delay = new Promise(resolve => { ack = resolve })
    s.server.client.session.prompt = async input => {
      const result = await prompt(input)
      await delay
      return result
    }
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "did the tests" })
    assert.equal(view.label(), "did the tests")
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "did the tests pass" })
    assert.equal(view.label(), "did the tests pass")
    assert.deepEqual(s.prompts, [], "neither partial submits")
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "Did the tests pass?" })
    await h.settle()
    assert.deepEqual(s.prompts.map(p => p.text), ["Did the tests pass?"], "prompt was called while the older reply was still running")
    assert.match(view.label(), /^Sending…/, "the preview shows handoff while acknowledgement is still outstanding")
    const firstID = s.prompts[0].id
    assert.ok(firstID)
    assert.equal(s.pending.get(firstID)?.text, "Did the tests pass?")
    assert.deepEqual(s.history, [], "admission did not deliver the message")
    ack()
    await h.settle()
    assert.doesNotMatch(view.label(), /tests|Sending/, "acknowledgement clears the preview while the native row is still pending")
    assert.ok(s.pending.has(firstID))
    delay = new Promise(resolve => { ack = resolve })
    emitVoice("live", { turnID, event: "speech_start", turn_id: 2 })
    emitVoice("live", { turnID, event: "partial", turn_id: 2, text: "and the lint" })
    assert.equal(view.label(), "and the lint")
    emitVoice("live", { turnID, event: "speech_end", turn_id: 2 })
    emitVoice("live", { turnID, event: "turn", turn_id: 2, text: "And the lint?" })
    await h.settle()
    assert.deepEqual(s.prompts.map(p => [p.delivery, p.resume, p.text]), [
      ["queue", false, "Did the tests pass?"], ["queue", false, "And the lint?"],
    ])
    const secondID = s.prompts[1].id
    assert.ok(secondID && secondID !== firstID)
    assert.deepEqual([...s.pending.keys()], [firstID, secondID])
    assert.deepEqual(s.history, [])
    assert.match(view.label(), /^Sending…/)
    s.emit("session.inbox.enqueued", { sessionID: "ses-a", inboxID: secondID, item: { type: "user" } }, { durable: { seq: 3 } })
    assert.doesNotMatch(view.label(), /lint|Sending/, "the matching inbox event also clears the preview before the HTTP answer")
    ack()
    await h.settle()
    s.emit("session.step.ended", { sessionID: "ses-a", assistantMessageID: "old-reply", finish: "stop" }, { durable: { seq: 4 } })
    s.deliver(firstID, 5)
    assert.deepEqual(s.history.map(item => item.id), [firstID])
    assert.deepEqual([...s.pending.keys()], [secondID])
    s.emit("session.step.started", { sessionID: "ses-a", assistantMessageID: "first-followup" }, { durable: { seq: 6 } })
    s.emit("session.step.ended", { sessionID: "ses-a", assistantMessageID: "first-followup", finish: "stop" }, { durable: { seq: 7 } })
    s.deliver(secondID, 8)
    assert.deepEqual(s.history.map(item => item.id), [firstID, secondID])
    assert.equal(s.pending.size, 0)
    assert.deepEqual(s.interrupts, [])
    assert.equal(view.strip(), null)
    assert.equal(draft(), "")
  } finally { view.unmount(); h.dispose() }
})

test("Desktop Live words on screen (bundle): preview does not edit or focus the message box", async () => {
  const { h, starts, emitVoice, draft, composer } = liveHarness()
  const s = liveServer()
  const view = liveStrip(h)
  const writes = []
  const insert = composer.insert, setText = composer.setText
  composer.insert = text => { writes.push(["insert", text]); insert(text) }
  composer.setText = text => { writes.push(["setText", text]); setText(text) }
  composer.focus = () => { writes.push(["focus"]) }
  try {
    const turnID = await startLive(h, starts, emitVoice, s)
    composer.setText("Fix: ")
    writes.length = 0
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "the build" })
    await h.settle()
    composer.insert("my own words")
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "the build please" })
    await h.settle()
    assert.equal(view.label(), "the build please")
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "The build please" })
    await h.settle()
    assert.deepEqual(writes, [["insert", "my own words"]], "only the user's own write reached the box")
    assert.equal(draft(), "Fix: my own words")
    assert.deepEqual(s.prompts.map(p => p.text), ["The build please"])
  } finally { view.unmount(); h.dispose() }
})

test("Desktop Live words on screen (bundle): OFF withdraws only its pending message and returns the words to the draft", async () => {
  const { h, starts, emitVoice, draft } = liveHarness()
  const s = liveServer()
  const view = liveStrip(h)
  try {
    const turnID = await startLive(h, starts, emitVoice, s)
    s.running(true)
    s.pending.set("typed-id", { id: "typed-id", sessionID: "ses-a", text: "Keep these words" })
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "keep these" })
    assert.equal(view.label(), "keep these")
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "Keep these words" })
    await h.settle()
    const id = s.prompts[0]?.id
    assert.ok(id && id !== "typed-id" && s.pending.has(id))
    assert.doesNotMatch(view.label(), /Keep these words|Sending/)
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle(60)
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    await h.settle(60)
    assert.equal(view.label(), "Voice")
    assert.equal(draft(), "Keep these words")
    assert.deepEqual(s.cancels, [{ sessionID: "ses-a", inboxID: id }])
    assert.deepEqual([...s.pending.keys()], ["typed-id"], "an unrelated queue item with the same text stays pending")
    assert.deepEqual(s.interrupts, [])
    assert.equal(s.prompts.length, 1, "OFF did not submit another turn")
  } finally { view.unmount(); h.dispose() }
})

for (const accepted of [true, false]) {
  test(`Desktop Live (bundle): a lost receipt ${accepted ? "with a known queue row" : "with no proven result"} never resubmits`, async () => {
    const { h, starts, emitVoice, draft } = liveHarness()
    const s = liveServer()
    const view = liveStrip(h)
    try {
      const turnID = await startLive(h, starts, emitVoice, s)
      s.running(true)
      const post = s.server.client.session.prompt
      s.server.client.session.prompt = async input => {
        const result = await post(input)
        if (!accepted) s.pending.delete(result.id)
        throw new Error("The acknowledgement was lost")
      }
      emitVoice("live", {turnID, event: "speech_start", turn_id: 1})
      emitVoice("live", {turnID, event: "partial", turn_id: 1, text: "Some words"})
      emitVoice("live", {turnID, event: "speech_end", turn_id: 1})
      emitVoice("live", {turnID, event: "turn", turn_id: 1, text: "Some words to keep."})
      await h.settle()
      assert.equal(s.prompts.length, 1)
      assert.equal(draft(), "")
      assert.doesNotMatch(view.label(), /Some words|Sending/)
      if (accepted) {
        // An external interruption stops Live. It must remove only its pending
        // turn and never bring back the unrelated reply or start another one.
        s.pending.set("typed-id", {id: "typed-id", sessionID: "ses-a", text: "Some words to keep."})
        s.emit("session.execution.interrupted", {sessionID: "ses-a", reason: "shutdown"}, {durable: {seq: 2}})
      } else {
        assert.ok(h.toasts.some(t => /Check the chat before repeating it/.test(t.description ?? "")))
      }
      await h.settle()
      emitVoice("dictation", {turnID, sessionID: "ses-a", phase: "ready", text: ""})
      await h.settle()
      assert.equal(view.label(), "Voice")
      assert.equal(draft(), accepted ? "Some words to keep." : "")
      assert.deepEqual(s.cancels.map(item => item.inboxID), accepted ? [s.prompts[0].id] : [])
      assert.deepEqual([...s.pending.keys()], accepted ? ["typed-id"] : [])
      assert.deepEqual(s.interrupts, [])
      assert.equal(s.prompts.length, 1)
    } finally { view.unmount(); h.dispose() }
  })
}

test("Desktop Live words on screen (bundle): a helper that ends after a visible preview leaves those words in the draft", async () => {
  const { h, starts, emitVoice, draft } = liveHarness()
  const s = liveServer()
  const view = liveStrip(h)
  try {
    const turnID = await startLive(h, starts, emitVoice, s)
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "half of what I sa" })
    await h.settle()
    assert.equal(view.label(), "half of what I sa")
    h.pill.rows.find(row => row.id === "live").run()
    await h.settle(60)
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" }) // ended with no final
    await h.settle(60)
    assert.equal(view.label(), "Voice")
    assert.equal(draft(), "half of what I sa")
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "late preview" })
    await h.settle()
    assert.equal(view.label(), "Voice", "a late preview cannot bring the words back")
  } finally { view.unmount(); h.dispose() }
})

test("Desktop Live words on screen (bundle): the preview belongs to its composer, and switching chats leaves the words for that chat", async () => {
  const { h, starts, emitVoice, draft } = liveHarness()
  const s = liveServer()
  const view = liveStrip(h)
  try {
    const turnID = await startLive(h, starts, emitVoice, s)
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "hello" })
    await h.settle()
    assert.equal(view.label(), "hello")
    h.setCurrentSession({ id: "ses-b", key: "sidecar\nses-b", visit: {}, server: s.server })
    assert.doesNotMatch(view.label(), /hello/, "hidden in another chat at once")
    await h.settle()
    assert.doesNotMatch(view.label(), /hello/, "and still hidden once Live stopped")
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "Hello there" })
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    await h.settle()
    assert.equal(draft(), "", "never written into the other chat")
    h.setCurrentSession({ id: "ses-a", key: "sidecar\nses-a", visit: {}, server: s.server })
    await h.settle()
    assert.equal(draft(), "Hello there")
    assert.equal(view.label(), "Voice")
  } finally { view.unmount(); h.dispose() }
})

test("Desktop Live words on screen (bundle): a very long utterance shows its latest words", async () => {
  const { h, starts, emitVoice } = liveHarness()
  const s = liveServer()
  const view = liveStrip(h)
  try {
    const turnID = await startLive(h, starts, emitVoice, s)
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "start " + "word ".repeat(200) + "the end" })
    await h.settle()
    assert.equal(view.label(), "… word the end", "the newest words are intact in the width budget")
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "Earlier " + "界".repeat(30) })
    const first = view.label()
    assert.match(first, /^… 界{8}$/, "unspaced text shows a short, readable tail")
    emitVoice("live", {turnID, event: "partial", turn_id: 1, text: "界".repeat(600) + "河岸"})
    assert.notEqual(view.label(), first)
    assert.match(view.label(), /^… 界{6}河岸$/, "even a long unbroken sentence updates the preview")
    emitVoice("live", {turnID, event: "partial", turn_id: 1, text: "界".repeat(600) + "👩🏽‍💻"})
    assert.match(view.label(), /👩🏽‍💻$/u, "a visible character stays together")
  } finally { view.unmount(); h.dispose() }
})

test("Desktop Live (bundle): another server's chat, a draft and Home show the pinned title and controls; speech still goes to the original", async () => {
  const { h, starts, emitVoice, draft, composer } = liveHarness({ openSessionList: true })
  const a = liveServer({ title: "Original planning chat" })
  const b = liveServer({ id: "http://remote:4096", local: false, title: "Other chat" })
  const other = liveSession(b)
  const view = liveStrip(h)
  composer.model = () => h.ctx.sessions.current()?.server === b.server
    ? { providerID: "other", modelID: "different" }
    : { providerID: "fixture", modelID: "chat" }
  try {
    h.setOpenSessions([liveSession(a), other])
    const turnID = await startLive(h, starts, emitVoice, a)
    assert.equal(view.background(), null, "the original chat uses its existing footer")
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "Original captured words" })
    assert.equal(view.label(), "… captured words")

    const assertBackground = () => {
      assert.equal(view.background()?.querySelector('[role="status"]')?.textContent, "Live is on in Original planning chat")
      assert.deepEqual([...view.background().querySelectorAll("button")].map(button => [button.textContent.trim(), button.dataset.variant]), [
        ["Return to chat", "neutral"], ["Turn Live off", "ghost"],
      ], "both controls use native buttons")
      assert.equal(view.strip(), null)
      assert.doesNotMatch(view.container.textContent, /Original captured words/)
      assert.doesNotMatch(view.label(), /captured words/)
    }

    h.setCurrentSession(other) // same session ID, different server and selected model
    await h.settle()
    assertBackground()
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "Original captured words" })
    await h.settle()
    assert.equal(h.ctx.sessions.current()?.server, b.server, "the same-ID remote chat is still visible")
    assert.deepEqual(a.prompts.map(p => [p.sessionID, p.text]), [["ses-a", "Original captured words"]])
    assert.deepEqual(b.prompts, [])

    const { form, editor, operations } = newSessionEditor(h, "Typed draft")
    h.setCurrentSession(undefined)
    await h.settle()
    assertBackground()
    assert.equal(editor.textContent, "Typed draft")
    assert.deepEqual(operations, [])
    form.remove() // Home has no draft editor or mounted chat.
    await h.settle()
    assertBackground()
    assert.equal(draft(), "")
    assert.deepEqual(h.calls.filter(c => c.client === "voice" && c.method === "dictation").map(c => c.input.action), ["start"])

    view.background().querySelector("button").click()
    assert.deepEqual(h.tabs, [{ session: { server: "sidecar", id: "ses-a" }, focus: true }])
    h.setCurrentSession(liveSession(a))
    assert.equal(view.background(), null)
    assert.equal(draft(), "", "the original composer was never written")
  } finally { view.unmount(); h.dispose() }
})

test("Desktop Live (bundle): turning Live off elsewhere holds its words until the original chat opens", async () => {
  const { h, starts, emitVoice, draft } = liveHarness({ openSessionList: true })
  const a = liveServer({ title: "Original chat" })
  const b = liveServer({ id: "http://remote:4096", local: false })
  const other = liveSession(b)
  const view = liveStrip(h)
  try {
    h.setOpenSessions([liveSession(a), other])
    const turnID = await startLive(h, starts, emitVoice, a)
    a.running(true)
    emitVoice("live", { turnID, event: "speech_start", turn_id: 1 })
    emitVoice("live", { turnID, event: "partial", turn_id: 1, text: "in the original" })
    assert.equal(view.label(), "in the original")
    emitVoice("live", { turnID, event: "speech_end", turn_id: 1 })
    emitVoice("live", { turnID, event: "turn", turn_id: 1, text: "Keep this in the original" })
    await h.settle()
    const id = a.prompts[0]?.id
    assert.ok(id && a.pending.has(id), "the original server has accepted the message")
    assert.doesNotMatch(view.label(), /in the original|Sending/)

    h.setCurrentSession(other)
    const stop = [...view.background().querySelectorAll("button")].find(button => button.textContent.trim() === "Turn Live off")
    stop.click()
    await h.settle()
    assert.ok(h.calls.some(c => c.client === "voice" && c.method === "dictation" && c.input.action === "stop" && c.input.turnID === turnID))
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    await h.settle()
    assert.equal(view.background(), null)
    assert.doesNotMatch(view.label(), /original/)
    assert.equal(draft(), "", "the other server's composer received no words")

    h.setCurrentSession(liveSession(a))
    assert.equal(draft(), "Keep this in the original")
    assert.equal(view.label(), "Voice")
    h.setCurrentSession(other)
    h.setCurrentSession(liveSession(a))
    assert.equal(draft(), "Keep this in the original", "restored exactly once")
    assert.deepEqual(a.cancels, [{ sessionID: "ses-a", inboxID: id }])
    assert.equal(a.pending.size, 0)
    assert.deepEqual(a.interrupts, [])
    assert.equal(a.prompts.length, 1)
    assert.deepEqual(b.prompts, [])
  } finally { view.unmount(); h.dispose() }
})

test("Desktop Live (bundle): closing the original tab stops Live even before the mounted route changes", async () => {
  const { h, starts, emitVoice } = liveHarness({ openSessionList: true })
  const a = liveServer()
  try {
    h.setOpenSessions([liveSession(a)])
    const turnID = await startLive(h, starts, emitVoice, a)
    h.setOpenSessions([])
    await h.settle()
    assert.equal(h.ctx.sessions.current()?.id, "ses-a", "the route has not changed")
    assert.ok(h.calls.some(c => c.client === "voice" && c.method === "dictation" && c.input.action === "stop" && c.input.turnID === turnID))
    emitVoice("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    await h.settle()
    assert.equal(h.pill.rows.find(row => row.id === "live").label, "Start Live conversation")
  } finally { h.dispose() }
})

test("Desktop Live (bundle): a replacement connection with the same IDs does not get the original draft", async () => {
  const { h, starts, emitVoice, draft } = liveHarness({ openSessionList: true })
  const a = liveServer({title: "Original"})
  const replacement = liveServer({title: "Replacement"})
  const view = liveStrip(h)
  try {
    h.setOpenSessions([liveSession(a)])
    const turnID = await startLive(h, starts, emitVoice, a)
    emitVoice("live", {turnID, event: "speech_start", turn_id: 1})
    emitVoice("live", {turnID, event: "partial", turn_id: 1, text: "Only the original may see this."})
    assert.equal(view.label(), "… may see this.")
    const current = h.ctx.sessions.current()
    assert.equal(h.pillFor(current).label, view.label())
    assert.doesNotMatch(h.pillFor({ ...current, server: replacement.server }).label, /see this/, "the pill's own route must match the connection even with the same IDs and visit")
    assert.doesNotMatch(h.pillFor({ ...current, tab: "other-tab" }).label, /see this/, "the pill's own route must match the original tab")
    // An old open-tab list can survive across one route update: the list and
    // the visible same-ID replacement must not grant read or write ownership.
    h.batch(() => {
      h.setCurrentSession({ ...current, server: replacement.server })
      assert.doesNotMatch(h.pillFor(current).label, /see this/, "the old pill cannot show words when the current route is a replacement")
    })
    assert.doesNotMatch(view.label(), /see this/)
    h.setOpenSessions([liveSession(replacement)])
    await h.settle()
    emitVoice("dictation", {turnID, sessionID: "ses-a", phase: "ready", text: ""})
    await h.settle()
    assert.equal(draft(), "", "equal server and session IDs do not grant draft ownership")
    assert.deepEqual(a.prompts, [])
    assert.deepEqual(replacement.prompts, [])
    h.setOpenSessions([liveSession(a)])
    h.setCurrentSession(liveSession(a))
    await h.settle()
    assert.equal(draft(), "Only the original may see this.")
  } finally { view.unmount(); h.dispose() }
})
