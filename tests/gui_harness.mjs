// Headless DOM harness for the real Desktop GUI plugin bundle.
//
// The Desktop loads `dist/gui-experimental.cjs` into a browser window. This
// module gives that bundle a happy-dom window, the `@opencode/plugin/gui` host
// surface it expects (typed against 2.3.2, see `node_modules/@opencode/plugin/
// dist/gui/host-apis.d.ts`), and a stub main process for the three voice Ipcs.
// It renders the plugin's own `ctx.ui.*` components as real DOM, so the checks
// drive the shipped bundle rather than a reimplementation.
//
// No visible window, no browser, no UI automation, no host files.
import { readFileSync } from "node:fs"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { LIVE_SPEECH_PROTOCOL } from "../src/speech_progress.ts"

const here = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(here, "..")
const require = createRequire(import.meta.url)
// Explicit browser builds: the bundle needs the client renderer, and these
// paths keep the harness correct whether or not Node runs with
// `--conditions=browser` (the focused command uses it; the canonical suite does
// not). Without the flag, `solid-js/web`'s internal `require("solid-js")`
// resolves the server build, so seed that cache entry with the client exports
// before loading the web renderer. Both forms then run the same 14 tests in
// this process, with no skip and no child-process pass-through.
const solid = require("solid-js/dist/solid.cjs")
const solidPackageMain = require.resolve("solid-js")
if (!require.cache[solidPackageMain]) {
  require.cache[solidPackageMain] = {
    id: solidPackageMain,
    filename: solidPackageMain,
    loaded: true,
    exports: solid,
    children: [],
    paths: [],
  }
}
const solidWeb = require("solid-js/web/dist/web.cjs")
const { Window } = require("happy-dom")

export const DEFAULT_BUNDLE = process.env.TUI_VOICE_GUI_BUNDLE
  ? resolve(process.env.TUI_VOICE_GUI_BUNDLE)
  : resolve(projectRoot, "dist/gui-experimental.cjs")

// ---------------------------------------------------------------------------
// DOM bootstrap
// ---------------------------------------------------------------------------

const DOM_GLOBALS = [
  "window", "document", "navigator", "location", "history", "localStorage", "sessionStorage",
  "Node", "Element", "HTMLElement", "HTMLInputElement", "HTMLButtonElement", "HTMLSelectElement",
  "HTMLTextAreaElement", "SVGElement", "MathMLElement", "DocumentFragment", "ShadowRoot",
  "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "InputEvent", "FocusEvent",
  "MutationObserver", "ResizeObserver", "IntersectionObserver", "getComputedStyle",
  "requestAnimationFrame", "cancelAnimationFrame", "DOMParser", "XMLSerializer", "Image",
]

let installedWindow

/** Install a fresh happy-dom window as the process globals the bundle uses. */
export function installDom(theme = "light") {
  const window = new Window({ url: "http://localhost/" })
  installedWindow = window
  for (const name of DOM_GLOBALS) {
    const value = name === "window" ? window : window[name]
    if (value === undefined) continue
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  Object.defineProperty(globalThis, "navigator", {
    value: window.navigator, configurable: true, writable: true,
  })
  setThemeOnWindow(window, theme)
  return window
}

export function setThemeOnWindow(window, theme) {
  const root = window.document.documentElement
  root.setAttribute("data-theme", theme)
  root.classList.toggle("dark", theme === "dark")
  // The app ships its tokens as CSS variables on the root; the host stubs
  // read them so a snapshot carries the active surface.
  root.style.setProperty("--v2-background-bg-base", theme === "dark" ? "#181818" : "#ffffff")
  root.style.setProperty("--v2-text-text-base", theme === "dark" ? "#e8e8e8" : "#161616")
  root.style.setProperty("--v2-border-border-muted", theme === "dark" ? "#ffffff1f" : "#00000014")
}

// ---------------------------------------------------------------------------
// Small DOM helpers used by the host component stubs
// ---------------------------------------------------------------------------

function append(parent, value) {
  if (value === null || value === undefined || value === false || value === true) return
  if (Array.isArray(value)) { for (const item of value) append(parent, item); return }
  if (typeof value === "string" || typeof value === "number") {
    parent.appendChild(parent.ownerDocument.createTextNode(String(value)))
    return
  }
  if (value?.nodeType) { parent.appendChild(value); return }
  if (typeof value === "function") { append(parent, value()); return }
}

function element(tag, attributes = {}, ...children) {
  const node = globalThis.document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue
    if (name === "class") node.className = String(value)
    else if (name === "text") node.textContent = String(value)
    else if (name === "style" && typeof value === "object") {
      for (const [property, setting] of Object.entries(value)) {
        if (setting !== undefined && setting !== null) node.style.setProperty(property, String(setting))
      }
    } else node.setAttribute(name, value === true ? "" : String(value))
  }
  for (const child of children) append(node, child)
  return node
}

function reactive(node, run) {
  solid.createEffect(() => run(node))
  return node
}

// ---------------------------------------------------------------------------
// Host component stubs (props follow @opencode/plugin/gui 2.3.2)
// ---------------------------------------------------------------------------

function Icon(props) {
  return element("span", { "data-icon": props.name, "aria-hidden": "true", class: props.class })
}

function Button(props) {
  const node = element("button", { type: props.type ?? "button" })
  const sync = () => {
    node.disabled = Boolean(props.disabled || props.busy)
    node.dataset.variant = props.variant ?? "neutral"
    node.dataset.size = props.size ?? "normal"
    if (props.icon) node.dataset.icon = props.icon
    if (props.autofocus) node.autofocus = true
    node.className = props.class ?? ""
  }
  sync()
  if (props.onClick) {
    node.addEventListener("click", event => {
      if (node.disabled) return
      props.onClick(event)
    })
  }
  // The SDK Button renders reactive children (the footer changes its label
  // without replacing the button). Preserve the real node and click handler.
  solidWeb.insert(node, () => props.children)
  return props.variant || props.disabled !== undefined ? reactive(node, sync) : node
}

function IconButton(props) {
  const node = element("button", {
    type: "button", "aria-label": props.label, "data-icon": props.icon,
    "aria-pressed": props.pressed === undefined ? undefined : String(props.pressed),
  })
  const sync = () => { node.disabled = Boolean(props.disabled || props.busy) }
  sync()
  if (props.onClick) node.addEventListener("click", event => { if (!node.disabled) props.onClick(event) })
  return reactive(node, sync)
}

function Tooltip(props) {
  return element("span", { "data-tooltip": typeof props.value === "string" ? props.value : "" }, props.children)
}

function Menu(props) {
  const root = element("span", { "data-menu": props.label })
  const trigger = element("button", {
    type: "button", "aria-label": props.label, "aria-haspopup": "menu", "aria-expanded": "false",
  }, props.trigger === "button" ? props.label : props.icon ?? "more")
  const list = element("div", { role: "menu", hidden: true })
  for (const item of props.items ?? []) {
    if (item.type === "separator") { list.appendChild(element("hr")); continue }
    if (item.type === "group") {
      list.appendChild(element("div", { role: "group", "aria-label": item.label }, ...item.items.map(row => menuRow(row))))
      continue
    }
    list.appendChild(menuRow(item))
  }
  trigger.addEventListener("click", () => {
    const open = list.hidden
    list.hidden = !open
    trigger.setAttribute("aria-expanded", String(open))
  })
  root.append(trigger, list)
  return root
}

function menuRow(item) {
  const button = element("button", {
    type: "button", role: "menuitem", disabled: item.disabled,
  }, item.label)
  if (item.onSelect) button.addEventListener("click", () => item.onSelect())
  return button
}

function MenuItem(props) {
  return menuRow({ ...props, onSelect: props.onSelect })
}

function MenuSeparator() { return element("hr") }
function MenuGroup(props) { return element("div", { role: "group", "aria-label": props.label }, props.children) }
function MenuSub(props) { return element("div", { "data-submenu": props.label }, props.children) }
function Loader(props) { return element("span", { role: "progressbar", "data-size": props.size ?? "normal" }) }

function Dialog(props) {
  const theme = globalThis.document.documentElement.getAttribute("data-theme") ?? "light"
  const root = element("div", {
    role: "dialog", "aria-label": props.title, "aria-modal": "true",
    "data-theme": theme, "data-size": props.size ?? "fit",
    class: `harness-dialog ${theme === "dark" ? "dark" : "light"}`,
    style: {
      background: `var(--v2-background-bg-base, ${theme === "dark" ? "#181818" : "#ffffff"})`,
      color: "var(--v2-text-text-base, #161616)",
      width: props.size === "large" ? "640px" : props.size === "x-large" ? "980px" : "480px",
    },
  })
  const heading = element("div", { "data-dialog-title": props.title }, props.title)
  root.appendChild(heading)
  if (props.description) root.appendChild(element("div", { "data-dialog-description": props.description }, props.description))
  const body = element("div", { "data-dialog-body": "" })
  append(body, props.children)
  root.appendChild(body)
  if (props.footer) {
    const footer = element("div", { "data-dialog-footer": "" })
    append(footer, props.footer)
    root.appendChild(footer)
  }
  if (props.closable !== false) {
    root.appendChild(element("button", { type: "button", "aria-label": "Close" }))
  }
  return root
}

function Switch(props) {
  const node = element("button", {
    type: "button", role: "switch", "aria-label": props.label, "data-description": props.description,
  })
  const sync = () => {
    node.setAttribute("aria-checked", String(Boolean(props.checked)))
    node.dataset.checked = String(Boolean(props.checked))
    node.disabled = Boolean(props.disabled)
  }
  sync()
  node.addEventListener("click", () => {
    if (node.disabled) return
    props.onChange(!props.checked)
  })
  node.appendChild(element("span", { "data-switch-label": props.label }, props.label))
  if (props.description) node.appendChild(element("span", { "data-switch-description": props.description }, props.description))
  if (props.hideLabel) node.classList.add("hide-label")
  return reactive(node, sync)
}

function TextInput(props) {
  const input = element("input", {
    type: props.type ?? "text", "aria-label": props.label, placeholder: props.placeholder,
    "data-size": props.size ?? "normal", "aria-invalid": String(Boolean(props.invalid)),
  })
  input.value = props.value
  input.addEventListener("input", () => props.onInput(input.value))
  if (props.onSubmit) {
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); props.onSubmit(input.value) }
    })
  }
  reactive(input, () => {
    if (input.value !== String(props.value)) input.value = String(props.value)
    input.disabled = Boolean(props.disabled)
  })
  return input
}

function Select(props) {
  const select = element("select", { "aria-label": props.label })
  for (const option of props.options) {
    select.appendChild(element("option", { value: option.value }, option.label))
  }
  select.addEventListener("change", () => props.onChange(select.value))
  reactive(select, () => {
    select.value = props.value ?? ""
    select.disabled = Boolean(props.disabled)
  })
  return select
}

function Keybind(props) {
  return element("span", { "data-keybind": (props.keys ?? []).join("+") }, ...(props.keys ?? []))
}

function Markdown(props) { return element("div", { "data-markdown": "" }, props.text) }
function Code(props) { return element("pre", { "data-language": props.language ?? "" }, props.content) }
function SettingsLayout(props) {
  return element("section", {
    "aria-label": props.title,
    "data-settings-layout": "",
    style: { color: "var(--v2-text-text-base)" },
  }, element("h1", {}, props.title), element("p", {}, props.description), props.children)
}
function SettingsSection(props) {
  return element("section", { "aria-label": props.title }, props.title, props.children)
}
function SettingsRow(props) {
  const description = element("p")
  reactive(description, node => { node.replaceChildren(); append(node, props.description) })
  return element("div", { "data-setting": props.id }, props.title, description, props.children)
}

export function createUi() {
  return {
    Icon, Button, IconButton, Tooltip, Menu, MenuItem, MenuSeparator, MenuGroup, MenuSub, Loader,
    Dialog, Switch, TextInput, Select, Keybind, Markdown, Code,
    SettingsLayout, SettingsSection, SettingsRow,
  }
}

// ---------------------------------------------------------------------------
// Store, main-process stubs, and context
// ---------------------------------------------------------------------------

function createReactiveStore(name, initial, writes) {
  const [value, setValue] = solid.createSignal(initial)
  return {
    get value() { return value() },
    set(next) {
      writes.push({ store: name, previous: structuredClone(value()), value: structuredClone(next) })
      setValue(next)
    },
    update(receiver) {
      const draft = structuredClone(value())
      receiver(draft)
      this.set(draft)
    },
  }
}

function createVoiceStub(calls, events, options) {
  const record = (method, input) => {
    calls.push({ client: "voice", method, input })
  }
  return {
    on(name, listener) { (events[name] ??= []).push(listener); return () => {} },
    async dictation(input) {
      assert.ok(input.turnID && input.turnID !== input.sessionID, "dictation IPC uses a turn ID separate from routing")
      record("dictation", input)
      const result = await (options.dictation ? options.dictation(input) : {ok: true, phase: "starting"})
      // A current main echoes a Live start (`conversation: true`); pass
      // `outdatedMain: true` to simulate a main loaded before Live existed.
      return input.action === "start" && input.conversation && result?.ok && result.conversation === undefined && !options.outdatedMain
        ? {...result, conversation: true}
        : result
    },
    async speak(input) { record("speak", input); return { ok: true } },
    async stopSpeech(input) { record("stopSpeech", input); return { ok: true } },
    // A current main reports the Live capability; `outdatedMain` omits it.
    async status() { record("status"); return { listening: false, speaking: false,
      ...(options.outdatedMain ? {} : { live: true,
        liveSpeechProtocol: options.oldLiveSpeech ? LIVE_SPEECH_PROTOCOL - 1 : LIVE_SPEECH_PROTOCOL }) } },
    async clones() { record("clones"); return { models: true, clones: [] } },
    async stopClone(input) { record("stopClone", input); return { ok: true } },
    async setupClones(input) { record("setupClones", input); return { ok: true } },
    async recordClone(input) { record("recordClone", input); return { ok: true } },
    async importClone(input) { record("importClone", input); return { ok: true } },
    async removeClone(input) { record("removeClone", input); return { ok: true } },
  }
}

function createReadAloudStub(calls, events, options) {
  const record = (method, input) => calls.push({ client: "read-aloud", method, input })
  return {
    on(name, listener) { (events[name] ??= []).push(listener); return () => {} },
    async read(input) {
      record("read", input)
      return options.readAloud ?? { found: false }
    },
    async write(input) {
      record("write", input)
      if (options.writeReadAloud) return options.writeReadAloud(input)
      return {
        ok: true, applied: true,
        state: {
          readAloud: input.readAloud, updatedAt: input.updatedAt,
          origin: input.origin, surface: input.surface,
        },
      }
    },
    async migrate(input) {
      record("migrate", input)
      return {
        ok: true, applied: true,
        state: { readAloud: false, updatedAt: 0, origin: "migrate-legacy", surface: "desktop" },
      }
    },
    async note(input) { record("note", input); return { ok: true } },
  }
}

function createKeybindStub(calls, options) {
  const record = (method, input) => calls.push({ client: "keybinds", method, input })
  let binds = { ...(options.keybindBinds ?? {}) }
  const reply = () => ({
    ok: true, status: "ok", platform: "win32",
    record: { version: 1, updatedAt: Date.now(), binds: { ...binds } },
  })
  return {
    async read(input) {
      record("read", input)
      return { status: "ok", platform: "win32", record: { version: 1, updatedAt: 0, binds: { ...binds } } }
    },
    async set(input) {
      record("set", input)
      if (options.keybindSet) return options.keybindSet(input, binds)
      binds = { ...binds, [input.action]: input.value }
      return reply()
    },
    async clear(input) {
      record("clear", input)
      if (options.keybindClear) return options.keybindClear(input, binds)
      const next = { ...binds }
      delete next[input.action]
      binds = next
      return reply()
    },
  }
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/**
 * Load one real bundle with a stub host.
 *
 * @param {object} [options]
 * @param {string} [options.bundlePath] Bundle to evaluate (default: this plugin's dist).
 * @param {string} [options.theme] "light" or "dark".
 * @param {boolean} [options.legacySettings] Omit the framing components absent in Desktop 2.2.3.
 * @param {string} [options.mutateBundle] In-memory source rewrite, for negative checks.
 * @param {Record<string,string>} [options.keybindBinds] Initial Keybinds record.
 * @param {(input: any, binds: Record<string,string>) => any} [options.keybindSet] Refuse/alter a save.
 * @param {(input: any, binds: Record<string,string>) => any} [options.keybindClear] Refuse/alter a reset.
 * @param {any} [options.readAloud] Stub `ReadAloudSync.read` reply.
 * @param {(input: any) => any} [options.writeReadAloud] Stub `ReadAloudSync.write` reply.
 * @param {boolean} [options.confirm] Answer for `ctx.dialogs.confirm` (default false).
 * @param {string[]} [options.effective] Extra effective keybind parts by command id.
 * @param {boolean} [options.openSessionList] Expose the reactive list of sessions in open tabs.
 */
export function createHarness(options = {}) {
  const window = installDom(options.theme ?? "light")
  const document = window.document
  document.body.innerHTML = ""

  const writes = []
  const calls = []
  const events = { voice: {}, readAloud: {}, keybind: {} }
  const toasts = []
  const dialogs = []
  const confirmations = []
  const selections = []
  const tabs = []
  const layouts = []
  const settingsRequests = []
  const notifications = []
  const commandGetters = []
  let pillGetter
  let confirmationAnswer = options.confirm ?? false
  let selectionAnswer = options.selection

  const prefs = createReactiveStore("prefs", { readAloud: false, voice: "heart" }, writes)
  const voice = createVoiceStub(calls, events.voice, options)
  const readAloud = createReadAloudStub(calls, events.readAloud, options)
  const keybinds = createKeybindStub(calls, options)
  const [currentSession, setCurrentSession] = solid.createSignal(undefined)
  const [openSessions, setOpenSessions] = solid.createSignal([])
  const ui = createUi()
  if (options.legacySettings) {
    delete ui.SettingsLayout
    delete ui.SettingsSection
    delete ui.SettingsRow
  }

  const effective = {
    "tui-voice.dictate": ["Ctrl", "Shift", "V"],
    "tui-voice.read-last": ["Ctrl", "Shift", "U"],
    "tui-voice.read-aloud": ["Ctrl", "Shift", "M"],
    "tui-voice.voices": [],
    ...(options.effective ?? {}),
  }

  const hostGui = {
    Plugin: { define: value => value },
    Store: { global: (_schema, initial) => ({ __declaration: true, initial }) },
    Ipc: { define: value => value },
    ComposerPill: { kind: "composer-pill" },
    Command: { kind: "command" },
    Panel: { kind: "panel" },
    MenuItem: { kind: "menu-item" },
    Slot: { kind: "slot" },
    SettingsPage: { kind: "settings-page" },
  }

  let activeSettings

  function closeSettings() {
    if (!activeSettings) return
    const previous = activeSettings
    activeSettings = undefined
    previous.dispose()
    previous.container.remove()
  }

  function navigateSettings(id) {
    if (id === activeSettings?.id) return
    closeSettings()
    const page = registrations.settingsPages.find(value => value.id === id)
    if (!page) return
    const container = element("main", { "data-settings-page": id })
    document.body.appendChild(container)
    const dispose = solidWeb.render(() => page.render({}), container)
    activeSettings = { id, container, dispose }
  }

  function closeDialog(entry) {
    const index = dialogs.indexOf(entry)
    if (index < 0) return
    dialogs.splice(index, 1)
    if (entry.onKey) document.removeEventListener("keydown", entry.onKey, true)
    entry.dispose()
    entry.container.remove()
  }

  function openDialog(render, openOptions = {}) {
    if (openOptions.replace) for (const entry of [...dialogs]) closeDialog(entry)
    const container = element("div", { class: "harness-dialog-root", "data-theme": options.theme ?? "light" })
    document.body.appendChild(container)
    const entry = { container, dispose: () => {}, options: openOptions }
    const handle = { close: () => closeDialog(entry) }
    entry.handle = handle
    // The host's Dialog closes on Escape. The plugin does not add a window
    // listener for it, so the harness supplies the host behavior here.
    const onKey = event => {
      if (event.key !== "Escape") return
      if (!dialogs.includes(entry)) return
      event.preventDefault()
      closeDialog(entry)
    }
    entry.onKey = onKey
    document.addEventListener("keydown", onKey, true)
    dialogs.push(entry)
    entry.dispose = solidWeb.render(() => render(handle), container)
    return handle
  }

  const controller = new AbortController()
  const ctx = {
    id: "tui-voice",
    options: {},
    signal: controller.signal,
    stores: { prefs },
    sessions: {
      current: currentSession,
      ...(options.openSessionList ? { list: openSessions } : {}),
    },
    screen: { current: () => undefined },
    desktop: undefined,
    ui,
    toast: {
      show(input) {
        toasts.push(structuredClone(input))
        return { dismiss() {} }
      },
    },
    dialogs: {
      open: openDialog,
      active: () => dialogs.length > 0,
      async confirm(input) {
        confirmations.push(structuredClone(input))
        return confirmationAnswer
      },
      async alert(input) { confirmations.push({ ...structuredClone(input), alert: true }) },
      async prompt() { return undefined },
      async select(input) {
        selections.push({
          title: input.title,
          placeholder: input.placeholder,
          options: input.options.map(option => ({ ...option })),
        })
        return selectionAnswer
      },
    },
    keybinds: {
      keybind(command) {
        calls.push({ client: "keybinds", method: "keybind", input: command })
        return effective[command] ?? []
      },
      keys(bind) { return [bind] },
      matches() { return false },
    },
    commands: {
      run(id) {
        calls.push({ client: "commands", method: "run", input: id })
        const command = commands[id]
        if (!command) return false
        void command.run()
        return true
      },
    },
    tabs: {
      open(session, openOptions) { tabs.push({ session, ...openOptions }); return "tab" },
      close() {},
      list: () => [],
    },
    layout: {
      open(key, session, openOptions) { layouts.push({ key, session, ...openOptions }) },
      state: () => "closed",
      close() {},
      settings(id) {
        settingsRequests.push(id)
        navigateSettings(id)
      },
    },
    attention: {
      async notify(input) { notifications.push(structuredClone(input)); return { notification: false, sound: false } },
    },
    add(component, value) {
      if (component === hostGui.Command) commandGetters.push(value)
      else if (component === hostGui.ComposerPill) pillGetter = value
      else if (component?.kind === "slot") registrations.slots.push(value)
      else if (component?.kind === "menu-item") registrations.menuItems.push(value)
      else if (component?.kind === "panel") registrations.panels.push(value)
      else if (component === hostGui.SettingsPage) registrations.settingsPages.push(value)
    },
    main(token) {
      if (token?.id === "tui-voice.voice") return voice
      if (token?.id === "tui-voice.read-aloud") return readAloud
      if (token?.id === "tui-voice.keybinds") return keybinds
      throw new Error(`unexpected main token: ${String(token?.id)}`)
    },
    log: { write() {} },
  }

  const registrations = { slots: [], menuItems: [], panels: [], settingsPages: [] }
  const commands = {}
  let pill
  let dispose = () => {}
  function showPill(input) {
    const registration = typeof pillGetter === "function" ? pillGetter() : pillGetter
    return typeof registration?.show === "function" ? registration.show(input) : registration
  }

  // Evaluate the shipped CJS bundle in this realm, with the host modules
  // replaced. Reading the real file (and running the real setup) is the point.
  const bundlePath = options.bundlePath ? resolve(options.bundlePath) : DEFAULT_BUNDLE
  let source = readFileSync(bundlePath, "utf8")
  if (options.mutateBundle) source = options.mutateBundle(source)
  const bundleModule = { exports: {} }
  const localRequire = (id) => {
    if (id === "@opencode/plugin/gui") return hostGui
    if (id === "solid-js") return solid
    if (id === "solid-js/web") return solidWeb
    if (id === "effect") return { Schema: new Proxy({}, { get: () => (...args) => args[0] }) }
    if (id.startsWith("node:")) return require(id)
    return require(id)
  }
  const factory = new Function("exports", "require", "module", "__filename", "__dirname", source)
  factory(bundleModule.exports, localRequire, bundleModule, bundlePath, dirname(bundlePath))
  const plugin = bundleModule.exports.default
  if (!plugin || typeof plugin.setup !== "function") throw new Error("bundle has no default.setup")

  let rootDispose = () => {}
  solid.createRoot(root => {
    rootDispose = root
    plugin.setup(ctx)
    solid.createEffect(() => {
      for (const getter of commandGetters) {
        const command = getter()
        if (!command?.id) continue
        // The host publishes `${plugin}.${id}`; keep the bare id too so tests
        // can name either form, as the real registries do.
        commands[command.id] = command
        commands[`${ctx.id}.${command.id}`] = command
      }
    })
    solid.createEffect(() => {
      pill = showPill({
        get session() { return currentSession() },
        get screen() { return ctx.screen.current() },
      })
    })
  })
  dispose = () => {
    controller.abort() // mirror the host before running setup cleanups
    for (const entry of [...dialogs]) closeDialog(entry)
    closeSettings()
    rootDispose()
  }

  const body = document.body

  return {
    window,
    document,
    ctx,
    plugin,
    bundlePath,
    writes,
    calls,
    events,
    toasts,
    dialogs,
    confirmations,
    selections,
    tabs,
    layouts,
    settingsRequests,
    notifications,
    registrations,
    commands,
    setCurrentSession,
    setOpenSessions,
    batch: solid.batch,
    mountSlot(at, container) {
      const slot = registrations.slots.find(value => value.at === at)
      if (!slot) throw new Error(`missing slot: ${at}`)
      return solidWeb.render(() => slot.render({}), container)
    },
    get pill() { return pill },
    pillFor(session) {
      return showPill({ session, screen: ctx.screen.current() })
    },
    get settingsPage() { return activeSettings?.container.firstElementChild ?? null },
    get confirmAnswer() { return confirmationAnswer },
    set confirmAnswer(value) { confirmationAnswer = value },
    get selectionAnswer() { return selectionAnswer },
    set selectionAnswer(value) { selectionAnswer = value },
    setTheme(theme) { setThemeOnWindow(window, theme) },
    navigateSettings,
    closeSettings,
    settle: (ms = 25) => new Promise(done => setTimeout(done, ms)),
    escape() {
      const event = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      ;(document.activeElement ?? document).dispatchEvent(event)
    },
    keydown(target, init) {
      const event = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
      target.dispatchEvent(event)
      return event
    },
    dispose() {
      dispose()
      body.innerHTML = ""
    },
    body,
  }
}

/** Text of the tablist's buttons, in DOM order. */
export function tabLabels(harness) {
  const tablist = harness.settingsPage?.querySelector('[role="tablist"][aria-label="Voice settings sections"]')
  return tablist ? [...tablist.querySelectorAll("button, [role='tab']")].map(node => node.textContent.trim()) : []
}

/** Click the tab button whose visible text is `label`. */
export function clickTab(harness, label) {
  const tablist = harness.settingsPage?.querySelector('[role="tablist"][aria-label="Voice settings sections"]')
  const button = tablist && [...tablist.querySelectorAll("button, [role='tab']")]
    .find(node => node.textContent.trim() === label)
  if (!button) throw new Error(`tab not found: ${label}`)
  button.click()
  return button
}

/** Dispatch an arrow/Home/End key on the tablist (the focused tab button). */
export function tabKey(harness, key) {
  const tablist = harness.settingsPage?.querySelector('[role="tablist"]')
  if (!tablist) throw new Error("no tablist")
  const target = harness.document.activeElement?.closest?.('[role="tablist"]') ? harness.document.activeElement : tablist
  return harness.keydown(target, { key })
}

export function buttonByText(harness, text) {
  return [...(harness.settingsPage?.querySelectorAll("button") ?? [])]
    .find(node => node.textContent.trim() === text) ?? null
}

/** The Keybinds row for one action label, found by its heading. */
export function keybindRow(harness, label) {
  const page = harness.settingsPage
  if (!page) return null
  const heading = [...page.querySelectorAll("div")]
    .find(node => node.textContent.trim() === label && node.children.length === 0)
  let row = heading
  while (row && row !== page && !row.querySelector("button")) row = row.parentElement
  return row
}

export function keybindRows(harness) {
  return ["Start or stop dictation", "Read the last reply aloud", "Read replies aloud", "Open the voice library"]
    .map(label => ({ label, row: keybindRow(harness, label) }))
}

/** Create the timestamped evidence directory under the OS temp directory. */
export function evidenceDirectory() {
  const base = process.env.GUI_HARNESS_EVIDENCE_DIR
    ?? join(process.env.TEMP ?? process.env.TMP ?? "/tmp", `gui-harness-evidence-${Date.now()}`)
  const fs = require("node:fs")
  fs.mkdirSync(base, { recursive: true })
  return base
}
