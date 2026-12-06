import type { SetupContext } from "@opencode/plugin/gui"

// Injected by vite.config.ts. "dev" when a build passes no VOICE_BUILD, so
// ordinary builds stay byte-reproducible. The settings page shows it, which
// lets a screenshot prove which bundle the Desktop renderer loaded without a
// DevTools connection.
declare const __VOICE_BUILD__: string
const BUILD_STAMP = typeof __VOICE_BUILD__ === "string" ? __VOICE_BUILD__ : "dev"
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js"
import { filterVoicePresets, nameOf, VOICE_LOCALES, VOICE_PRESETS } from "../voices"
import {
  SETTINGS_TABS,
  stepTab,
  tabAt,
  tabIndex,
  type SettingsTabId,
} from "./settings_tabs"
import {
  KEYBIND_DIALOG_EFFECTIVE_LABEL,
  KEYBIND_DIALOG_VOICE_LABEL,
  KEYBIND_HOST_SETTINGS_NOTICE,
  resolveVoiceBind,
  type VoiceActionId,
  type VoiceBindOverrides,
} from "./keybinds"
import {
  KEYBIND_CAPTURE_TAB_CHANGED_MESSAGE,
  KEYBIND_RESTART_LIMITATION,
  captureBlockedReason,
  captureStopsOnTabChange,
  chordFromKeyboardEvent,
  isEditableCaptureTarget,
  keybindRowsDesktop,
  keybindStoreNotice,
} from "./keybind_ui"

import { liveDestinationDetail, liveDestinationLabel, type LiveDestination } from "./live_destination"

/** End-of-turn silence choices for Live, in seconds. */
export const LIVE_SILENCE_CHOICES = ["0.5", "0.8", "1.2", "2"] as const

/** A cloned voice as main reports it from clones.json. */
export type CloneInfo = { id: string; name: string; base: string; seconds: number }

type Props = {
  ctx: SetupContext<any>
  onOpen: () => void
  /** Current read-aloud voice id, including `clone:<id>` for a clone. */
  current: () => string
  currentName: () => string
  preview: () => string
  previewError: () => string
  onStopPreview: () => void
  /** Live accessors so the page follows progress and list changes. */
  clones: () => readonly CloneInfo[]
  models: () => boolean
  busy: () => boolean
  status: () => string
  error: () => string
  /** Read-aloud is the same store key as the pill row; the tab only gives it a home. */
  readAloud: () => boolean
  /** Explicit target state from the switch; a same-state call is a no-op. */
  onSetReadAloud: (next: boolean) => void
  /** Live conversation: On while starting, running or finishing a stop. Never stored; always starts Off. */
  liveOn?: () => boolean
  /** What Live is doing now, as the pill shows it. */
  livePhase?: () => string
  onSetLive?: (next: boolean) => void
  /** Live's own reply sound; separate from read-aloud. */
  liveMuted?: () => boolean
  onSetLiveMuted?: (next: boolean) => void
  /** End-of-turn silence in seconds. */
  liveSilence?: () => number
  onSetLiveSilence?: (seconds: number) => void
  /** The selected model's destination once Live has checked it. */
  liveDestination?: () => LiveDestination | null
  /** Shared voice shortcuts from keybinds.json, already normalized by the store. */
  keybinds: () => VoiceBindOverrides
  /** "ok", "missing", "malformed" or "incompatible"; a bad file falls back to defaults. */
  keybindStatus: () => string
  /** Tells the command getters to decline keys while a capture is armed. */
  onCaptureChange: (active: boolean) => void
  onSaveKeybind: (action: VoiceActionId, value: string) => Promise<{ ok: boolean; error?: string }>
  onResetKeybind: (action: VoiceActionId) => Promise<{ ok: boolean; error?: string }>
  onPick: (id: string) => void
  onPreview: (id: string) => void
  onRecord: (name: string, seconds: number) => void
  onImport: (name: string, path: string) => void
  onSetup: () => void
  onRemove: (id: string) => void
  onCancel: () => void
}

const text = "var(--v2-text-text-base, #161616)"
const muted = "var(--v2-text-text-muted, #5c5c5c)"
const faint = "var(--v2-text-text-faint, gray)"
const danger = "var(--v2-state-fg-danger, #b82d35)"
const divider = "0.5px solid var(--v2-border-border-muted, #00000014)"

const body = { color: muted, "font-size": "13px", "font-weight": 440, "line-height": "20px" }
const heading = {
  color: text,
  "font-size": "13px",
  "font-weight": 530,
  "letter-spacing": "-0.04px",
}

function Section(props: { title: string; hint?: string; children: JSX.Element }) {
  return (
    <section style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
      <div style={heading}>{props.title}</div>
      <Show when={props.hint}>
        <div style={body}>{props.hint}</div>
      </Show>
      {props.children}
    </section>
  )
}

// Desktop 2.2.3 has SettingsPage and layout.settings, but not the native
// framing components. Keep that host on its Settings route, never a dialog.
function SettingsLayoutFallback(props: { title: string; description?: string; children: JSX.Element }) {
  return (
    <section aria-label={props.title} style={{ padding: "16px", "max-width": "720px" }}>
      <h1 style={{ ...heading, "font-size": "15px" }}>{props.title}</h1>
      <p style={{ ...body, "margin-bottom": "16px" }}>{props.description}</p>
      {props.children}
    </section>
  )
}

function SettingsSectionFallback(props: { title?: string; children: JSX.Element }) {
  return <Section title={props.title ?? ""}>{props.children}</Section>
}

function SettingsRowFallback(props: { title: JSX.Element; description?: JSX.Element; children?: JSX.Element }) {
  return (
    <div style={{ display: "flex", "flex-wrap": "wrap", "align-items": "center", gap: "8px", padding: "8px 0", "border-bottom": divider }}>
      <div style={{ flex: "1 1 160px" }}>
        <div style={heading}>{props.title}</div>
        <div style={body}>{props.description}</div>
      </div>
      {props.children}
    </div>
  )
}

export function VoiceLibrary(props: Props) {
  const ctx = props.ctx
  const SettingsLayout = ctx.ui.SettingsLayout ?? SettingsLayoutFallback
  const SettingsSection = ctx.ui.SettingsSection ?? SettingsSectionFallback
  const SettingsRow = ctx.ui.SettingsRow ?? SettingsRowFallback
  const [tab, setTab] = createSignal<SettingsTabId>("voices")
  const [name, setName] = createSignal("")
  const [seconds, setSeconds] = createSignal("20")
  const [view, setView] = createSignal<"browse" | "clones">("browse")
  const [query, setQuery] = createSignal("")
  const [language, setLanguage] = createSignal("all")
  const [kind, setKind] = createSignal("all")
  const matches = createMemo(() => filterVoicePresets(query(), language(), kind()))
  const languageOptions = [
    { value: "all", label: "All languages" },
    ...Object.entries(VOICE_LOCALES).map(([value, { label }]) => ({ value, label })),
  ]
  const kindOptions = [
    { value: "all", label: "All voice types" },
    { value: "kokoro", label: "Kokoro originals" },
    { value: "blend", label: "Local blends" },
  ]

  const trimmed = () => name().trim()

  const [captureAction, setCaptureAction] = createSignal<VoiceActionId | null>(null)
  const [captureMessage, setCaptureMessage] = createSignal("")
  const [captureIsError, setCaptureIsError] = createSignal(false)
  let disposed = false
  const keybindRows = createMemo(() => keybindRowsDesktop({
    overrides: props.keybinds(),
    effective: commandId => ctx.keybinds.keybind(commandId),
  }))

  function stopCapture() {
    setCaptureAction(null)
    props.onCaptureChange(false)
  }

  function beginCapture(action: VoiceActionId) {
    const blocked = captureBlockedReason(document.activeElement as any)
    if (blocked) {
      setCaptureIsError(true)
      setCaptureMessage(blocked)
      return
    }
    setCaptureIsError(false)
    setCaptureMessage("Press the new shortcut now. Escape cancels with nothing changed.")
    setCaptureAction(action)
    props.onCaptureChange(true)
  }

  /**
   * A capture belongs to the Keybinds tab. Switching to another tab clears the
   * armed action, which also detaches the window listener below, so no key is
   * swallowed while a different section is on screen.
   */
  createEffect(() => {
    if (!captureStopsOnTabChange(tab(), captureAction())) return
    stopCapture()
    setCaptureIsError(false)
    setCaptureMessage(KEYBIND_CAPTURE_TAB_CHANGED_MESSAGE)
  })

  /**
   * The host registers its keybind dispatcher in the capture phase. This
   * listener runs on `window` (before `document`), stops the event, and the
   * command getters also decline while `capturing()` is true, so pressing the
   * chord being captured cannot run its old action.
   */
  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = captureAction()
      if (!action) return
      const target = event.target as (EventTarget & {
        tagName?: string
        isContentEditable?: boolean
        getAttribute?(name: string): string | null
      }) | null
      if (isEditableCaptureTarget(target)) {
        stopCapture()
        setCaptureIsError(true)
        setCaptureMessage("Capture stopped because a text field has focus. Click outside it and try again.")
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      if (event.key === "Escape") {
        stopCapture()
        setCaptureIsError(false)
        setCaptureMessage("Capture cancelled. The shortcut is unchanged.")
        return
      }
      const captured = chordFromKeyboardEvent(event)
      if (captured.kind === "modifier") return
      if (captured.kind === "invalid") {
        setCaptureIsError(true)
        setCaptureMessage(captured.message)
        return
      }
      void applyCapture(action, captured.value)
    }
    // Attach only while an action is armed: save, Escape, a focused text field
    // or a tab switch clears it, and the cleanup then removes the listener.
    createEffect(() => {
      if (!captureAction()) return
      window.addEventListener("keydown", onKeyDown, true)
      onCleanup(() => window.removeEventListener("keydown", onKeyDown, true))
    })
    onCleanup(() => {
      window.removeEventListener("keydown", onKeyDown, true)
      if (captureAction()) props.onCaptureChange(false)
    })
    props.onOpen()
  })

  async function applyCapture(action: VoiceActionId, value: string) {
    const check = resolveVoiceBind({action, value, current: props.keybinds()})
    if (check.blocked) {
      setCaptureIsError(true)
      setCaptureMessage(check.message)
      return
    }
    if (check.requiresConfirmation) {
      stopCapture()
      setCaptureIsError(true)
      setCaptureMessage(check.message)
      const confirmed = await ctx.dialogs.confirm({
        title: "Shortcut already used",
        description: check.message,
        confirm: "Use anyway",
      })
      if (disposed) return
      if (!confirmed) {
        setCaptureMessage("Shortcut not changed.")
        return
      }
    }
    await saveValue(action, check.bind ?? value, "Shortcut saved.")
  }

  async function saveValue(action: VoiceActionId, value: string, message: string) {
    const result = await props.onSaveKeybind(action, value)
    if (disposed) return
    stopCapture()
    setCaptureIsError(!result.ok)
    setCaptureMessage(result.ok
      ? `${message} ${KEYBIND_RESTART_LIMITATION}`
      : result.error ?? "Could not save the shortcut.")
  }

  async function resetKeybind(action: VoiceActionId) {
    const result = await props.onResetKeybind(action)
    if (disposed) return
    stopCapture()
    setCaptureIsError(!result.ok)
    setCaptureMessage(result.ok
      ? `Shortcut reset to its default. ${KEYBIND_RESTART_LIMITATION}`
      : result.error ?? "Could not reset the shortcut.")
  }

  // A recording must not outlive the page that started it; the microphone
  // would stay open with no visible control.
  onCleanup(() => {
    disposed = true
    if (props.busy()) props.onCancel()
    props.onStopPreview()
  })

  function start() {
    if (!trimmed()) return
    props.onRecord(trimmed(), Number(seconds()))
  }

  // Arrow keys work while one of the tab buttons has focus.
  function tabKeys(event: KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return
    event.preventDefault()
    const next =
      event.key === "Home"
        ? tabAt(0)
        : event.key === "End"
          ? tabAt(-1)
          : stepTab(tab(), event.key === "ArrowLeft" ? -1 : 1)
    setTab(next)
    const buttons = (event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[role='tab']")
    buttons[tabIndex(next)]?.focus()
  }

  async function importRecording() {
    if (!trimmed()) return
    const desktop = ctx.desktop
    if (!desktop) return
    try {
      const [path] = await desktop.pick({
        title: "Choose a voice recording",
        extensions: ["wav", "mp3", "m4a", "flac", "ogg", "webm"],
      })
      if (!disposed && path) props.onImport(trimmed(), path)
    } catch (problem) {
      if (disposed) return
      ctx.toast.show({
        title: "Local voices",
        description: String((problem as Error)?.message ?? problem),
        variant: "error",
      })
    }
  }

  async function remove(clone: CloneInfo) {
    const confirmed = await ctx.dialogs.confirm({
      title: `Remove ${clone.name}?`,
      description: "Its reference recording is deleted from this machine.",
      confirm: "Remove",
      danger: true,
    })
    if (!disposed && confirmed) props.onRemove(clone.id)
  }

  return (
    <SettingsLayout
      title="Voice"
      description="Voice, dictation, read-aloud and keybind settings. Speech stays on this machine."
    >
      <div style={{ display: "flex", "flex-direction": "column", gap: "16px" }}>
        <div role="status" style={{ "font-size": "11px", color: faint, "text-align": "right" }}>
          Desktop build {BUILD_STAMP}
        </div>
        <div
          role="tablist"
          aria-label="Voice settings sections"
          on:keydown={tabKeys}
          style={{ display: "flex", "flex-wrap": "wrap", gap: "6px", "border-bottom": "1px solid var(--v2-border-border-base, #00000020)" }}
        >
          <For each={SETTINGS_TABS}>
            {item => (
              <button
                type="button"
                role="tab"
                id={`tui-voice-tab-${item.id}`}
                aria-controls="tui-voice-settings-panel"
                aria-selected={tab() === item.id}
                tabIndex={tab() === item.id ? 0 : -1}
                style={{
                  height: "32px",
                  padding: "0 8px",
                  background: "transparent",
                  border: "0",
                  "border-bottom": `1px solid ${tab() === item.id ? faint : "transparent"}`,
                  "outline-offset": "-2px",
                  color: tab() === item.id ? text : muted,
                  "font-size": "13px",
                  "font-weight": 440,
                }}
                on:click={() => setTab(item.id)}
              >
                {item.label}
              </button>
            )}
          </For>
        </div>

        <div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px", "align-items": "center" }}>
          <div style={{ ...body, flex: 1, "overflow-wrap": "anywhere" }} role="status">
            <div style={heading}>Selected voice: {props.currentName()}</div>
            <Show when={props.preview()}>Previewing {nameOf(props.preview(), props.clones())}…</Show>
          </div>
          <ctx.ui.Button size="small" variant="neutral" icon="stop" disabled={!props.preview()} onClick={props.onStopPreview}>
            Stop preview
          </ctx.ui.Button>
        </div>
        <Show when={props.previewError()}>
          <div role="alert" style={{ ...body, color: danger }}>{props.previewError()}</div>
        </Show>

        <div
          role="tabpanel"
          id="tui-voice-settings-panel"
          aria-labelledby={`tui-voice-tab-${tab()}`}
          tabIndex={0}
        >
        <Show when={tab() === "voices"}>
          <div style={{ display: "flex", "flex-direction": "column", gap: "16px" }}>
            <div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px", "align-items": "center" }}>
              <ctx.ui.Button variant={view() === "browse" ? "contrast" : "ghost"} onClick={() => setView("browse")}>
                Browse voices
              </ctx.ui.Button>
              <ctx.ui.Button variant={view() === "clones" ? "contrast" : "ghost"} onClick={() => setView("clones")}>
                Cloned voices
              </ctx.ui.Button>
            </div>

            <Show when={view() === "browse"}>
              <Section title="Read-aloud voices" hint="Select a voice to hear a sample and use it for replies. Voice settings stay open.">
                <ctx.ui.TextInput type="search" label="Search voices" placeholder="Search voices" size="large" value={query()} onInput={setQuery} />
                <div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px" }}>
                  <ctx.ui.Select label="Voice language" options={languageOptions} value={language()} onChange={setLanguage} />
                  <ctx.ui.Select label="Voice type" options={kindOptions} value={kind()} onChange={setKind} />
                </div>
                <div role="status" style={body}>{matches().length} of {VOICE_PRESETS.length} voices</div>
                <Show when={matches().length} fallback={<div style={body}>No voices match. Try a different search or filter.</div>}>
                  <div
                    role="group"
                    aria-label="Matching voices"
                    style={{
                      display: "grid",
                      "grid-template-columns": "repeat(auto-fit, minmax(min(100%, 150px), 1fr))",
                      gap: "4px",
                      "max-height": "200px",
                      "overflow-y": "auto",
                      padding: "2px 4px",
                    }}
                  >
                    <For each={matches()}>
                      {voice => (
                        <ctx.ui.Button
                          variant={props.current() === voice.id ? "neutral" : "ghost"}
                          icon={props.current() === voice.id ? "check" : undefined}
                          onClick={() => props.onPick(voice.id)}
                        >
                          <span style={{ display: "block", overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
                            {voice.name}
                            <span style={{ color: muted, "font-size": "11px", "font-weight": 440 }}>
                              {" · "}{VOICE_LOCALES[voice.lang].label}{voice.kind === "blend" ? " · blend" : ""}
                            </span>
                          </span>
                        </ctx.ui.Button>
                      )}
                    </For>
                  </div>
                </Show>
              </Section>
            </Show>

            <Show when={view() === "clones"}>
              <Section
                title="Cloned voices"
                hint={
                  props.clones().length
                    ? "Each one keeps the timbre of its reference recording."
                    : "No cloned voices yet. Record one below, or import a file."
                }
              >
                <Show when={props.clones().length > 0}>
                  <div style={{ display: "flex", "flex-direction": "column" }}>
                    <For each={props.clones()}>
                      {clone => {
                        const id = `clone:${clone.id}`
                        return (
                          <div
                            style={{
                              display: "flex",
                              "flex-wrap": "wrap",
                              "align-items": "center",
                              gap: "8px",
                              padding: "8px 0",
                              "border-bottom": divider,
                            }}
                          >
                            <div style={{ flex: 1, "min-width": 0 }}>
                              <div style={heading}>
                                {clone.name}
                                <Show when={props.current() === id}>
                                  <span style={{ ...body, "margin-left": "8px", color: faint }}>
                                    current
                                  </span>
                                </Show>
                              </div>
                              <div style={{ ...body, color: faint, "font-size": "11px" }}>
                                {Math.round(clone.seconds)}s reference · {clone.base} base
                              </div>
                            </div>
                            <ctx.ui.Button
                              size="small"
                              variant="ghost"
                              disabled={props.busy()}
                              onClick={() => props.onPreview(id)}
                            >
                              Preview
                            </ctx.ui.Button>
                            <ctx.ui.Button size="small" variant="neutral" disabled={props.busy() || props.current() === id}
                              onClick={() => props.onPick(id)}>
                              Use voice
                            </ctx.ui.Button>
                            <ctx.ui.Menu label={`Actions for ${clone.name}`} items={[
                              { label: "Remove voice", icon: "trash", disabled: props.busy(), onSelect: () => void remove(clone) },
                            ]} />
                          </div>
                        )
                      }}
                    </For>
                  </div>
                </Show>
              </Section>

              <Section
                title="Record a new voice"
                hint="Speak naturally for a few sentences in a quiet room. 10–30 seconds is enough; use one person and no music."
              >
                <Show when={!props.models()}>
                  <div
                    style={{
                      display: "flex",
                      "align-items": "center",
                      gap: "8px",
                      padding: "8px 10px",
                      "border-radius": "6px",
                      background: "var(--v2-state-bg-warning, #fefaec)",
                    }}
                  >
                    <div style={{ ...body, flex: 1 }}>
                      Cloned voices need a one-time 125 MB model download. It stays on this machine.
                    </div>
                    <ctx.ui.Button
                      size="small"
                      variant="neutral"
                      disabled={props.busy()}
                      onClick={props.onSetup}
                    >
                      Set up
                    </ctx.ui.Button>
                  </div>
                </Show>
                <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                  <ctx.ui.TextInput
                    label="Voice name"
                    placeholder="Name"
                    value={name()}
                    onInput={setName}
                    size="large"
                    disabled={props.busy()}
                  />
                  <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
                    <ctx.ui.Select
                      label="Recording length"
                      options={[
                        { value: "10", label: "10 seconds" },
                        { value: "20", label: "20 seconds" },
                        { value: "30", label: "30 seconds" },
                      ]}
                      value={seconds()}
                      onChange={setSeconds}
                      disabled={props.busy()}
                    />
                    <Show
                      when={props.busy()}
                      fallback={
                        <ctx.ui.Button
                          variant="neutral"
                          icon="outline-audio"
                          disabled={!trimmed() || !props.models()}
                          onClick={start}
                        >
                          Record
                        </ctx.ui.Button>
                      }
                    >
                      <ctx.ui.Button variant="neutral" onClick={props.onCancel}>
                        Cancel
                      </ctx.ui.Button>
                    </Show>
                  </div>
                </div>
                <Show when={props.status()}>
                  <div style={{ ...body, color: props.busy() ? muted : faint }}>{props.status()}</div>
                </Show>
                <Show when={props.error()}>
                  <div style={{ ...body, color: danger }}>{props.error()}</div>
                </Show>
                <Show when={ctx.desktop}>
                  <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
                    <ctx.ui.Button
                      size="small"
                      variant="ghost"
                      icon="open-file"
                      disabled={!trimmed() || props.busy() || !props.models()}
                      onClick={() => void importRecording()}
                    >
                      Import a recording…
                    </ctx.ui.Button>
                    <span style={{ ...body, color: faint, "font-size": "11px" }}>
                      WAV, MP3, M4A, FLAC or OGG, 3–60 seconds
                    </span>
                  </div>
                </Show>
              </Section>
            </Show>
          </div>
        </Show>

        <Show when={tab() === "dictation"}>
          <Section
            title="Dictation"
            hint="Dictation stays manual: start and stop it from the Voice pill in the composer. Speech is typed into the prompt for review and is never sent automatically."
          >
            <div style={body}>
              Each turn is transcribed locally and inserted at the caret. A reply that is still running
              keeps the transcript in a buffer until the message box returns.
            </div>
            <div style={{ ...body, color: faint }}>
              This window uses the automatic microphone and the local defaults. Microphone choice,
              speech threshold and input gain are TUI voice settings.
            </div>
          </Section>
        </Show>

        <Show when={tab() === "read-aloud"}>
          <SettingsSection title="Read-aloud">
            <SettingsRow
              title="Read replies aloud"
              description="Speak each completed reply once with the selected local voice. This is the same setting as in the Voice pill."
            >
              <ctx.ui.Switch
                checked={props.readAloud()}
                onChange={checked => props.onSetReadAloud(checked)}
                label="Read replies aloud"
                hideLabel
              />
            </SettingsRow>
            <SettingsRow title="Read-aloud voice" description={props.currentName()}>
              <ctx.ui.Button size="small" variant="neutral" onClick={() => setTab("voices")}>
                Change voice
              </ctx.ui.Button>
            </SettingsRow>
          </SettingsSection>
        </Show>

        <Show when={tab() === "live"}>
          <SettingsSection title="Live conversation">
            <div style={body}>
              Live listens in the chat where you turn it on. The Voice control shows a read-only preview
              beside the message box. After your pause, OpenCode accepts the finished message, even while
              the last reply is still running. It appears in the chat's queue until the model can take it.
              Live reads replies aloud as a short summary. Speaking stops the audio, not the work.
              Live starts Off.
            </div>
            <SettingsRow
              title="Live conversation"
              description={props.liveOn?.() ? props.livePhase?.() ?? "On" : "Off. Turn it on here, from the Voice pill, or with Ctrl+Alt+L."}
            >
              <ctx.ui.Switch
                checked={props.liveOn?.() ?? false}
                onChange={checked => props.onSetLive?.(checked)}
                label="Live conversation"
                hideLabel
              />
            </SettingsRow>
            <SettingsRow
              title="Where your words go"
              description={liveDestinationDetail(props.liveDestination?.() ?? null)}
            >
              <span style={{ ...body, color: props.liveDestination?.()?.cloud ? danger : muted }}>
                {liveDestinationLabel(props.liveDestination?.() ?? null)}
              </span>
            </SettingsRow>
            <SettingsRow
              title="Speak Live replies"
              description="Live's own reply sound. Turning it off keeps Live listening and sending; read-aloud is a separate setting."
            >
              <ctx.ui.Switch
                checked={!(props.liveMuted?.() ?? false)}
                onChange={checked => props.onSetLiveMuted?.(!checked)}
                label="Speak Live replies"
                hideLabel
              />
            </SettingsRow>
            <SettingsRow
              title="Pause before sending"
              description="How long you stay quiet before Live submits your finished words to this chat."
            >
              <ctx.ui.Select
                label="Pause before sending"
                options={LIVE_SILENCE_CHOICES.map(value => ({ value, label: `${value} seconds` }))}
                value={String(props.liveSilence?.() ?? 0.8)}
                onChange={(value: string) => props.onSetLiveSilence?.(Number(value))}
              />
            </SettingsRow>
            <div style={{ ...body, color: faint }}>
              Microphone audio, Whisper recognition and Kokoro speech stay on this machine. Only your finished
              spoken turns and the model's replies go to the selected model, which can be a cloud model.
              Turning Live off stops listening and withdraws its messages that are still waiting, not replies
              or tools that already started. Known unsent words go back into the original chat's draft.
              Use headphones so Live does not hear itself.
            </div>
          </SettingsSection>
        </Show>

        <Show when={tab() === "keybinds"}>
          <Section
            title="Keybinds"
            hint={`${KEYBIND_HOST_SETTINGS_NOTICE} ${KEYBIND_RESTART_LIMITATION}`}
          >
            <Show when={keybindStoreNotice(props.keybindStatus())}>
              <div role="alert" style={{ ...body, color: danger }}>{keybindStoreNotice(props.keybindStatus())}</div>
            </Show>
            <Show when={captureMessage()}>
              <div role="status" style={{ ...body, color: captureIsError() ? danger : muted }}>{captureMessage()}</div>
            </Show>

            <div style={{ display: "flex", "flex-direction": "column" }}>
              <For each={keybindRows()}>
                {row => (
                  <div
                    style={{
                      display: "flex",
                      "flex-direction": "column",
                      gap: "4px",
                      padding: "8px 0",
                      "border-bottom": divider,
                    }}
                  >
                    <div style={{ display: "flex", "flex-wrap": "wrap", "align-items": "center", gap: "8px" }}>
                      <div style={{ flex: 1, "min-width": 0 }}>
                        <div style={heading}>{row.label}</div>
                        <div style={{ ...body, color: faint, "font-size": "11px" }}>
                          {KEYBIND_DIALOG_VOICE_LABEL}: {row.voice}
                          {" · "}
                          {KEYBIND_DIALOG_EFFECTIVE_LABEL}: {row.effective ?? "Not reported"}
                        </div>
                      </div>
                      <Show
                        when={captureAction() === row.action}
                        fallback={
                          <ctx.ui.Button
                            size="small"
                            variant="neutral"
                            onClick={() => beginCapture(row.action)}
                          >
                            {row.custom ? "Change shortcut" : "Set shortcut"}
                          </ctx.ui.Button>
                        }
                      >
                        <ctx.ui.Button size="small" variant="ghost" onClick={stopCapture}>
                          Stop capturing
                        </ctx.ui.Button>
                      </Show>
                      <Show when={row.custom}>
                        <ctx.ui.Button size="small" variant="ghost" onClick={() => resetKeybind(row.action)}>
                          Reset
                        </ctx.ui.Button>
                      </Show>
                      <ctx.ui.Button
                        size="small"
                        variant="ghost"
                        onClick={() => saveValue(row.action, "none", "Shortcut disabled.")}
                      >
                        Disable
                      </ctx.ui.Button>
                    </div>
                    <Show when={captureAction() === row.action}>
                      <div role="status" style={{ ...body, color: muted }}>
                        Listening for a shortcut… Escape cancels.
                      </div>
                    </Show>
                    <div style={{ ...body, color: faint, "font-size": "11px" }}>{row.hint}</div>
                  </div>
                )}
              </For>
            </div>

            <div style={{ ...body, color: faint }}>
              This tab writes the plugin's shared voice shortcuts. A shortcut you changed in
              OpenCode's Settings → Shortcuts or cli.json still wins over this tab.
            </div>
          </Section>
        </Show>
        </div>
      </div>
    </SettingsLayout>
  )
}
