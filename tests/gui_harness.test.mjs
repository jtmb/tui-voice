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
  Live: "This window loads no Live code",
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
