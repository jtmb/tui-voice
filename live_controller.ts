/** Conversation scheduling; audio capture, model transport and playback stay outside. */
import { cleanTranscript } from "./src/live_dictation.ts"

export type LivePhase = "listening" | "transcribing" | "thinking" | "speaking" | "error" | "stopped"

export type LiveIdentity = { eventID?: string; sequence?: number; created?: string | number }
export type LiveCapture = {
  event: "speech_start" | "speech_end" | "partial" | "turn"
  turn_id: number
  /** The final words for "turn"; the words so far for "partial". */
  text?: string
}
export type LiveStep = LiveIdentity & { assistantMessageID: string }
export type LiveText = LiveStep & { ordinal: number; delta?: string; text?: string }

type LivePromptOptions = { id?: string; early?: { signal: AbortSignal; park: boolean; onDispatch(): void } }

/** Desktop asks for another settled phrase only when the current player has room. */
export type LiveSpeechFeed = {
  take(): string | undefined
  onAvailable(callback: () => void): () => void
}

export type LiveDependencies = {
  /** Resolves when the prompt is admitted, not when the answer finishes. */
  prompt(text: string, options?: LivePromptOptions): Promise<unknown>
  /**
   * A fresh id for the message a spoken turn is sent as. With it Live recognises
   * exactly its own message in the chat's inbox and delivery events; without it
   * (hosts with no inbox) every execution event after dispatch is taken as Live's.
   */
  newInboxID?(): string
  /**
   * The chat's own execution state: true while it is running (any reply, typed
   * or spoken), false when idle, undefined when it cannot be read. Terminal
   * Live holds spoken turns while busy; Desktop admits them without a wake.
   */
  chatBusy?(): boolean | undefined
  /**
   * Cancel Live's own message if it is still pending in the chat's inbox, when
   * Live closes the turn (OFF or a failure). Live never interrupts the chat: the
   * chat's Stop control stops running work, because nothing can prove which
   * execution is Live's. "cancelled" returns the words to the draft.
   */
  cancelPending?(id: string, signal?: AbortSignal): Promise<"cancelled" | "gone" | "unknown">
  /**
   * Whether Live's own message is still pending in the chat's inbox (read-only):
   * true while it waits, false once it is gone, undefined when it cannot be read.
   * The hold watch asks before it decides a reply whose delivery was never seen
   * is over.
   */
  isPending?(id: string): Promise<boolean | undefined>
  /** Read exact server state without treating a missing item as a refused request. */
  readAdmission?(id: string, signal: AbortSignal): Promise<"pending" | "delivered" | "unknown">
  /** Resolves after playback. A batched call keeps its settled phrase boundaries. */
  speak(text: string, phrases?: readonly string[]): Promise<void>
  streamSpeech?(first: string, feed: LiveSpeechFeed): Promise<void>
  stopSpeech(): void
  onState?(state: LivePhase): void
  onError?(error: Error): void
  /**
   * A problem closing Live's own waiting message (the cancel failed, or could not
   * be confirmed) after Live already failed for another reason. Reported on its
   * own so the first error cannot hide that a voice message may still run.
   */
  onCleanupError?(error: Error): void
  /** Recover words which were never admitted, including a late final after OFF. */
  onUnsent?(text: string, firstTurn?: number): void
  /**
   * The words Live is holding for the user right now, in speaking order: what is
   * being said (words so far), what was said and waits for the running reply,
   * and what is being handed to the model until it accepts it. "" when nothing
   * is held. The screen shows this beside the message box (never in it), so the
   * user sees their words being received even while the model is still working;
   * a change replaces the earlier text. `status` says where the words are:
   * "saying" (still being said), "queued" (said, waiting for the running reply)
   * or "sending" (handed to the model, not yet accepted).
   */
  onView?(text: string, status: LiveViewStatus): void
}

export type LiveViewStatus = "saying" | "queued" | "sending"

/** An execution-ended notice: the outcome and, for an interruption, why. */
type ExecutionEnd = LiveIdentity & { outcome?: "succeeded" | "interrupted" | "failed"; reason?: string }
type CaptureTurn = {
  ended: boolean
  text?: string
  /** Words so far; shown, never sent. */
  partial?: string
  /** Taken before an interruption; return to the draft rather than send. */
  returnOnly?: boolean
  /** Desktop must not wake a chat that was busy or unreadable at finalization. */
  park?: boolean
}
type Segment = { raw: string; consumed: number; ended: boolean; skipBoundary: boolean; lastSequence: number }
type Response = {
  firstTurn: number
  floor: number
  cancelled: boolean
  /** The user spoke over this reply: its audio stopped and the rest stays silent; the work continues. */
  silenced: boolean
  /** The text sent and the id Live gave it, to settle exactly this message on close. */
  text: string
  inboxID?: string
  /**
   * The server has delivered this message, so the execution events after it are
   * its reply's. Until then a step or an end belongs to someone else's reply.
   * Always true when the host cannot track an inbox.
   */
  delivered: boolean
  /** The words were already returned to the draft (once only). */
  textRestored: boolean
  executing: boolean
  started: boolean
  finished: boolean
  chars: number
  lastSequence: number
  admitted: boolean
  admission: Promise<unknown>
  admissionOutcome?: Promise<AdmissionResult>
  messages: Set<string>
  segments: Map<string, Segment>
  events: Set<string>
}

type AdmissionResult =
  | {state: "admitted"}
  | {state: "rejected" | "uncertain"; error: unknown}
  | {state: "timeout"}

/** A Desktop send may be accepted before its reply even exists. */
type PendingTurn = {
  id: string
  text: string
  dispatched: boolean
  state: "sending" | "pending" | "delivered" | "cancelled"
  abort: AbortController
  admission: Promise<unknown>
  admissionOutcome?: Promise<AdmissionResult>
  accepted(): void
}

const MAX_PENDING_TURNS = 32
const MAX_PENDING_TEXT = 64000
const MAX_RESPONSE_CHARS = 64000
const MAX_QUEUED_CHARS = 6000
const MAX_PHRASE_CHARS = 180
/**
 * Phrases that are already waiting when the speaker is free are spoken in one
 * go. Preserve their boundaries so Desktop prepares the next sentence while
 * the current one plays, not one synthesis for an entire waiting paragraph.
 * Match MAX_LIVE_BATCH_CHARS in the Desktop transport and Python helper.
 */
const MAX_BATCH_CHARS = 700
/** OFF must finish even when a server never confirms the dispatched turn. */
const DEFAULT_ADMISSION_TIMEOUT_MS = 8000
const DESKTOP_ADMISSION_TIMEOUT_MS = 3500
/**
 * While spoken words are held, the chat's status is checked this often. Two
 * consecutive idle readings reconcile a reply whose start or end notice was
 * missed. There is no deadline on a healthy long-running reply: a running chat
 * keeps its words held for as long as it runs.
 */
const DEFAULT_HOLD_POLL_MS = 1000
const HOLD_IDLE_TICKS = 2

/**
 * Spoken-summary cues. Live reads prose and replaces each block a listener
 * cannot follow by ear with one short cue (owner decision 2026-12-04). Every
 * cue is fixed the moment its block starts, so a block that is still streaming
 * and the same block once complete produce the same prefix: later deltas never
 * revise words already spoken.
 */
export const LIVE_SPEECH_CUES = {
  code: "Code skipped.",
  table: "Table skipped.",
  files: "File list skipped.",
} as const

type Cue = keyof typeof LIVE_SPEECH_CUES

// Fences: 3+ backticks or tildes at the start of a block's content, where that
// content starts after the enclosing quotes and list items (continueContainers /
// openContainers), so `- ~~~js`, `- - ~~~js`, `- > ~~~` and `~~~` indented under
// an item are all code.

/**
 * Tabs in a line's container prefix (its indentation, `>` and list markers)
 * expanded to spaces at four-column tab stops, as CommonMark measures them:
 * `>\t````` is a quote holding a fence indented two columns.
 */
function expandIndent(line: string) {
  const prefix = /^[ \t>\-*+.)\d]*/.exec(line)![0]
  let column = 0
  let out = ""
  for (const char of prefix) {
    if (char === "\t") {
      const width = 4 - (column % 4)
      out += " ".repeat(width)
      column += width
    } else {
      out += char
      column++
    }
  }
  return out + line.slice(prefix.length)
}
// A unified-diff header line starts an unfenced diff.
const DIFF_START = /^(?:diff --git |index [0-9a-f]{6,}|--- (?:a\/|\/dev\/null)|\+\+\+ (?:b\/|\/dev\/null)|@@ )/
// Lines that continue a diff: context, additions, removals, hunks, "\ No newline".
const DIFF_LINE = /^(?:[+\- \\]|@@)/
// A table delimiter row, with or without outer pipes: `---|:--:`, `| --- | --- |`.
const TABLE_DELIMITER = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$|^\s*\|\s*:?-{2,}:?\s*\|\s*$/
// A thematic break (`---`, `***`, `___`) is not speech.
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const LIST_MARKER = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/
// A list item whose content is only a path or file name (optionally backticked,
// optionally with `:line` or `:line-line`): `- src/a.ts`, `- README.md`, `1. C:\x\y.py:12`.
const PATH_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+`?(?:(?:[A-Za-z]:)?(?:[\w.@~-]*[\\/])+[\w.@-]+|[\w@-][\w.@-]*\.[A-Za-z][A-Za-z0-9]{0,9})(?::\d+(?:-\d+)?)?`?[ \t]*$/
// An unfinished last line whose kind is not known until it ends: it may become a
// list item (prose or path), a table row, a fence, a diff line, a quote, a
// thematic break or indented code. It is held instead of spoken and retracted.
const UNDECIDED_LINE = /^(?: {0,3}[-*+>|:~`@\\\d_]| {4,}|\t|diff|index)/

/**
 * Turn a reply (complete or streaming) into the text Live may speak.
 *
 * A line-by-line scan decides each complete line from that line and the lines
 * before it only, so a later delta can add text but never change text already
 * produced: the output is prefix-stable. While streaming, an unfinished last
 * line that could still become code, a table, a diff or a list is held.
 */
// Block-quote markers (`> `, nested `> > `): the quoted content is classified as
// if it were not quoted, so a fence or table inside a quote is still skipped.
const QUOTE_MARKER = /^( {0,3})> ?/
const LEADING_ITEM = /^ *(?:[-*+]|\d{1,9}[.)])(?: +|$)/

/**
 * The line with its block-quote markers removed wherever they sit among its
 * container markers: `> x`, `> > x`, and also after list markers (`- > ~~~`).
 * List markers and indentation are kept, so list items are still tracked by
 * column; only each `>` and the one space after it are removed.
 */
function unquote(line: string) {
  let text = line
  let at = 0
  let quotes = 0
  for (;;) {
    const rest = text.slice(at)
    const quote = QUOTE_MARKER.exec(rest)
    if (quote) {
      text = text.slice(0, at) + quote[1] + rest.slice(quote[0].length)
      quotes++
      continue
    }
    const item = LEADING_ITEM.exec(rest)
    if (!item || !item[0].trim()) return { text, quotes }
    at += item[0].length
  }
}

/**
 * A block quote, or a list item whose content is indented by `width` columns.
 * `empty` marks an item whose first line had no content yet: a blank line then
 * ends it (CommonMark: an item may begin with at most one blank line).
 */
type Container = { kind: "quote" } | { kind: "item"; width: number; empty: boolean }
const QUOTE_CONTINUES = /^ {0,3}> ?/
/**
 * CommonMark's blank line: nothing but spaces and tabs. Other Unicode spaces
 * (U+00A0) are content, so `trim()` must not decide it.
 */
function isBlank(text: string) {
  return /^[ \t]*$/.test(text)
}
const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/
/**
 * CommonMark HTML block starts 1–6, each with its end condition (null: the
 * block ends before a blank line). These may interrupt a paragraph. Nothing
 * inside an HTML block opens a fence, a heading, a quote or an item.
 */
const HTML_BLOCKS: [RegExp, RegExp | null][] = [
  [/^ {0,3}<(?:script|pre|style|textarea)(?:[ \t>]|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^ {0,3}<!--/, /-->/],
  [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<![A-Za-z]/, />/],
  [/^ {0,3}<!\[CDATA\[/, /\]\]>/],
  [/^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t]|\/?>|$)/i, null],
]
/** HTML block start 7: one complete open or closing tag alone on its line. It cannot interrupt a paragraph. */
const HTML_TAG_LINE = /^ {0,3}(?:<[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][\w.:-]*(?:[ \t]*=[ \t]*(?:[^ \t"'=<>`]+|'[^']*'|"[^"]*"))?)*[ \t]*\/?>|<\/[A-Za-z][A-Za-z0-9-]*[ \t]*>)[ \t]*$/

/**
 * The length of the link reference definition at the start of `text`, or 0.
 * CommonMark: `[label]:`, optional spaces and at most one line ending, a
 * destination (`<...>` on one line, or a bare run without spaces or control
 * characters whose parentheses are escaped or balanced), then optionally a
 * title (`"..."`, `'...'` or `(...)`, which may span lines but not a blank one)
 * separated by whitespace, and nothing but spaces or tabs to the line's end.
 */
function definitionLength(text: string): number {
  // The label's limit is 999 characters of source text, escapes included.
  const label = /^ {0,3}\[((?:[^\\[\]]|\\.)+)\]:/.exec(text)
  if (!label || label[1].length > 999 || isBlank(label[1].replace(/\n/g, " "))) return 0
  let at = label[0].length
  const space = (allowNewline: boolean) => {
    const match = (allowNewline ? /^[ \t]*(?:\n[ \t]*)?/ : /^[ \t]*/).exec(text.slice(at))!
    at += match[0].length
    return match[0].length
  }
  space(true)
  // Destination.
  if (text[at] === "<") {
    const angle = /^<(?:[^<>\n\\]|\\.)*>/.exec(text.slice(at))
    if (!angle) return 0
    at += angle[0].length
  } else {
    const begin = at
    let depth = 0
    for (; at < text.length; at++) {
      const char = text[at]
      if (char === "\\" && at + 1 < text.length && /[!-\/:-@[-`{-~]/.test(text[at + 1])) { at++; continue }
      if (char === " " || char === "\t" || char === "\n" || /[\u0000-\u001f\u007f]/.test(char)) break
      if (char === "(") { if (++depth > 32) return 0 }
      else if (char === ")") { if (depth === 0) return 0; depth-- }
    }
    if (at === begin || depth !== 0) return 0
  }
  const lineEnd = (from: number) => {
    const rest = /^[ \t]*(?:\n|$)/.exec(text.slice(from))
    return rest ? from + rest[0].length : -1
  }
  const afterDestination = lineEnd(at)
  // Optional title, separated by whitespace (which may include one line ending).
  const before = at
  if (space(true) > 0) {
    const title = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\))/.exec(text.slice(at))
    if (title && !/\n[ \t]*\n/.test(title[0])) {
      const end = lineEnd(at + title[0].length)
      if (end >= 0) return end
    }
  }
  at = before
  // Without a valid title the destination must end its line.
  return afterDestination >= 0 ? afterDestination : 0
}

/** A paragraph's text once its leading link reference definitions are removed. */
function afterDefinitions(lines: readonly string[]) {
  let text = lines.join("\n")
  for (let length = definitionLength(text); length > 0; length = definitionLength(text)) text = text.slice(length)
  return text
}

/** Whether a paragraph has text once its leading link reference definitions are removed. */
function paragraphHasText(lines: readonly string[]) {
  return !isBlank(afterDefinitions(lines).replace(/\n/g, ""))
}

/**
 * Whether the paragraph may still be (or become) only link reference
 * definitions as more lines arrive: nothing but definitions so far, or a
 * remainder that starts like one (`[ref]:` waiting for its destination).
 */
function definitionPending(lines: readonly string[]) {
  const rest = afterDefinitions(lines)
  return isBlank(rest.replace(/\n/g, "")) || /^ {0,3}\[/.test(rest)
}

/** The HTML block a line starts, if any: its end condition (null: a blank line). */
function htmlStart(content: string, paragraph: boolean): { end: RegExp | null } | undefined {
  for (const [start, end] of HTML_BLOCKS) if (start.test(content)) return { end }
  if (!paragraph && HTML_TAG_LINE.test(content)) return { end: null }
  return undefined
}
/** Any indentation, quote markers and list markers before a line's text (the lenient fence reading). */
const LOOSE_PREFIX = "[ \\t>]*(?:(?:[-*+]|\\d{1,9}[.)])[ \\t]+[ \\t>]*)*"
const ITEM_OPENS = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)/

/**
 * How many of the open containers a line continues, outermost first, and the
 * text after their markers. A quote needs its `>`; a list item needs its
 * content indentation, or a blank line. The first container not continued
 * ends, with everything inside it.
 */
function continueContainers(open: readonly Container[], text: string) {
  let rest = text
  let matched = 0
  for (const container of open) {
    if (container.kind === "quote") {
      const marker = QUOTE_CONTINUES.exec(rest)
      if (!marker) break
      rest = rest.slice(marker[0].length)
    } else if (!isBlank(rest)) {
      if (/^ */.exec(rest)![0].length < container.width) break
      rest = rest.slice(container.width)
      container.empty = false
    } else if (container.empty) {
      break
    }
    matched++
  }
  return { matched, rest }
}

/** Whether a line can lazily continue a paragraph: it starts no quote, item, fence or break. */
function lazyContinuation(text: string) {
  const opened: Container[] = []
  // Not under the paragraph: a line that leaves its containers is checked for
  // block starts against the outer container, so even an empty item starts here.
  const content = openContainers(opened, text)
  return opened.length === 0 && !isBlank(content) && !/^ {0,3}(`{3,}|~{3,})/.test(content) && !THEMATIC_BREAK.test(content)
    // An ATX heading and an HTML block start interrupt a paragraph too.
    && !ATX_HEADING.test(content) && !HTML_BLOCKS.some(([start]) => start.test(content))
}

/**
 * Open the quotes and list items a line starts (`> `, `- `, `1. `, `- > - `);
 * returns its content. Under an open paragraph a list item that starts empty,
 * or an ordered one not numbered 1, cannot interrupt it (CommonMark): the line
 * is then the paragraph's text.
 */
function openContainers(open: Container[], text: string, paragraph = false) {
  let rest = text
  const before = open.length
  for (;;) {
    const quote = QUOTE_CONTINUES.exec(rest)
    if (quote) {
      open.push({ kind: "quote" })
      rest = rest.slice(quote[0].length)
      continue
    }
    if (THEMATIC_BREAK.test(rest)) return rest
    const item = ITEM_OPENS.exec(rest)
    if (!item) return rest
    const spaces = item[3].length
    const empty = isBlank(rest.slice(item[0].length))
    const ordered = /\d/.test(item[2])
    if (paragraph && open.length === before && (empty || (ordered && Number(item[2].slice(0, -1)) !== 1))) return rest
    // One to four spaces: the content starts after them. Nothing after the
    // marker (an item that starts empty) or five and more spaces (the content
    // is indented code): one column in.
    const width = item[1].length + item[2].length + (!empty && spaces >= 1 && spaces <= 4 ? spaces : 1)
    open.push({ kind: "item", width, empty })
    rest = rest.slice(Math.min(width, item[0].length))
    if (spaces === 0 || spaces > 4) return rest
  }
}
const MAX_UNBROKEN = 180

/**
 * Text up to the last sentence end that is already followed by whitespace. A
 * mark at the very end of streamed text does not count yet: "example." may
 * still become "example.com", "3." a decimal, and "[Read?]" a link. It counts as
 * soon as the next character (a space or a new line) arrives, or when the reply
 * is final.
 */
function completeSentences(text: string) {
  let end = 0
  const boundary = /[.!?]["')\]]*(?=\s)/g
  let match: RegExpExecArray | null
  while ((match = boundary.exec(text))) end = match.index + match[0].length
  return text.slice(0, end)
}

/**
 * What may be spoken of a line that is not finished being decided: only text
 * before its first pipe (it may yet turn out to be a table header), and of that
 * only complete sentences — or, for a very long unpunctuated run, everything up
 * to the last whole word. Growing the line only ever extends this.
 */
function settledPart(line: string) {
  const pipe = line.indexOf("|")
  const before = pipe < 0 ? line : line.slice(0, pipe)
  if (before.length > MAX_UNBROKEN) {
    const space = before.search(/\s\S*$/)
    return space < 0 ? "" : before.slice(0, space)
  }
  return completeSentences(before)
}

function summaryLines(value: string, final: boolean): string {
  const lines = value.replace(/\r\n?/g, "\n").split("\n")
  const tail = final ? undefined : lines.pop()
  const out: string[] = []
  let lastCue: Cue | undefined
  /** This line is code under the lazy reading (see lazyFence): nothing of it is spoken. */
  let suppressed = false
  const cue = (wanted: Cue) => {
    const kind = suppressed ? "code" : wanted
    proseOpen = false
    if (lastCue !== kind) out.push(LIVE_SPEECH_CUES[kind])
    lastCue = kind
  }
  // Callers pass a line's content after its quote and list markers (or a held
  // tail, which never starts with one), so nothing is stripped here: a leading
  // `2. ` left in the content is the paragraph's own text.
  /** The last entry is paragraph text that a following line may continue. */
  let proseOpen = false
  // One entry per block, not per source line: a wrapped paragraph's lines
  // are joined, so only a real block end (spokenLines) gets a closing mark.
  const prose = (text: string, join = false) => {
    if (!text.trim()) return
    if (suppressed) {
      proseOpen = false
      return cue("code")
    }
    if (join && proseOpen && out.length) out[out.length - 1] += ` ${text}`
    else out.push(text)
    proseOpen = true
    lastCue = undefined
  }
  /** An open fence: its character, length, and how many open containers enclose it. */
  let fence: { char: string; length: number; depth: number } | undefined
  /**
   * The same fence under the lazy reading some renderers use: a fence whose
   * quote or list item is not continued stays open (the line is a lazy
   * continuation) until a closer, after whatever quote markers precede it.
   * A line is spoken only when neither reading puts it in code.
   */
  let lazyFence: { char: string; length: number; depth: number; loose?: boolean } | undefined
  /** The block quotes and list items enclosing the current line, outermost first. */
  const containers: Container[] = []
  let diff = false
  let table = false
  let blank = true
  let previous = ""
  /** A paragraph is open: indented text continues it instead of starting code. */
  let paragraph = false
  /** The open paragraph's lines (after their containers), to find link reference definitions. */
  let paragraphText: string[] = []
  /** An open HTML block and its end condition (null: a blank line ends it). */
  let html: { end: RegExp | null } | undefined
  for (let index = 0; index < lines.length; index++) {
    const line = unquote(lines[index]).text
    blank = isBlank(line)
    // CommonMark block structure: the line first continues the containers that
    // are open (a quote needs its `>`, a list item its indentation), outermost
    // first. Inside a fence only the fence's own containers are consumed, so a
    // `>` or a marker in the code itself is just code.
    const { matched, rest } = continueContainers(containers, expandIndent(lines[index]))
    suppressed = false
    if (lazyFence && matched < lazyFence.depth && !blank && ITEM_OPENS.test(rest)) {
      // The line starts a new list item where the fence's own has ended: every
      // reading (CommonMark and `marked`) ends the fence with its item. A new
      // quote line, by contrast, can still be code under `marked`.
      lazyFence = undefined
    }
    if (lazyFence) {
      suppressed = true
      const marker = `${lazyFence.char === "`" ? "`" : "~"}{${lazyFence.length},}[ \\t]*$`
      const closer = lazyFence.loose
        ? new RegExp(`^${LOOSE_PREFIX}${marker}`).test(lines[index])
        : new RegExp(`^ {0,3}${marker}`).test(rest.replace(/^(?: {0,3}> ?)+/, ""))
      if (closer) lazyFence = undefined
    }
    if (fence) {
      if (matched >= fence.depth) {
        // A closer may be indented at most three spaces inside its containers.
        const close = new RegExp(`^ {0,3}${fence.char === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`).exec(rest)
        if (close) fence = undefined
        continue
      }
      // A container that held the fence has ended (a fence has no lazy
      // continuation), and the fence with it. The line is read afresh; it may
      // itself open a new fence.
      fence = undefined
    }
    let content: string
    if (matched < containers.length && paragraph && !blank && lazyContinuation(rest)) {
      // A paragraph's lazy continuation line: plain text without the markers
      // of the quote or item it continues. Those containers stay open.
      content = rest
    } else if (paragraph && matched === containers.length && /^ {0,3}(?:=+|-+)[ \t]*$/.test(rest)
      && paragraphHasText(paragraphText)) {
      // A setext heading underline (`---`, `===`, even `- `): the paragraph
      // above was a heading, and it has ended. A paragraph that holds only link
      // reference definitions has no text to be a heading: the line is then
      // read as usual (`===` is paragraph text, `---` a break).
      paragraph = false
      previous = line
      continue
    } else {
      // The paragraph can be interrupted only when the line is still inside
      // its containers.
      const underParagraph = paragraph && matched === containers.length
      const held = containers.length
      containers.length = matched
      // Inside an open HTML block a line is HTML content: it opens nothing.
      content = html && matched === held ? rest : openContainers(containers, rest, underParagraph)
      // The paragraph belongs to the block that holds it: a container that
      // ended took it along, and a newly opened quote or item starts empty.
      if (matched < held || containers.length > matched) {
        paragraph = false
        html = undefined
      }
    }
    // An HTML block (`<div>`, `<!-- `): markup, skipped like code (a comment is
    // not even visible). It is not a paragraph (no lazy continuation; an
    // indented line after it is not paragraph text), and nothing inside it
    // opens a fence or any other block.
    if (!html) {
      html = htmlStart(content, paragraph)
      if (html) paragraph = false
    }
    if (html) {
      const ends = html.end ? html.end.test(content) : isBlank(content)
      if (!isBlank(content)) {
        if (ends) html = undefined
        cue("code")
        previous = line
        continue
      }
      if (ends) html = undefined
    }
    if (!paragraph && !suppressed && !html) {
      // `marked` (the Desktop's renderer) counts a leading tab as four columns
      // wherever it sits, CommonMark only to the next tab stop. Where that makes
      // the line indented code under `marked` but not under CommonMark, the
      // line is skipped (lenient reading; Markdown state is unchanged).
      const lead = /^[ \t]*/.exec(lines[index])![0]
      const extra = lead.replace(/\t/g, "    ").length - expandIndent(lead).length
      const indent = /^ */.exec(content)![0].length
      if (extra > 0 && indent < 4 && indent + extra >= 4 && !isBlank(content)) suppressed = true
    }
    if (ATX_HEADING.test(content)) {
      // An ATX heading is a block of its own: no paragraph is open after it.
      paragraph = false
      prose(content) // its `#` marks become spaces in speechText, as before
      proseOpen = false
      previous = line
      continue
    }
    // An opener may be indented up to three spaces inside its containers; four
    // or more makes it indented code.
    // A backtick fence's info string may not contain a backtick (` ```js`x ` is
    // paragraph text, not an opener).
    const opener = /^ {0,3}(?:(`{3,})(?=[^`]*$)|(~{3,}))/.exec(content)
    const open = opener ? opener[1] ?? opener[2] : undefined
    if (!open && !suppressed && !(/^( {4,}|\t)/.test(content) && !paragraph)) {
      // A fence marker after any indentation, quote and list markers, on a line
      // that is not indented code, opens a fence under the lenient reading:
      // the Desktop renders with `marked`, which accepts some of these where
      // CommonMark sees paragraph text. Skipping them can only over-skip.
      const loose = new RegExp(`^${LOOSE_PREFIX}(\`{3,}|~{3,})`).exec(lines[index])
      if (loose) {
        lazyFence = { char: loose[1][0], length: loose[1].length, depth: 0, loose: true }
        suppressed = true
      }
    }
    if (open) {
      fence = { char: open[0], length: open.length, depth: containers.length }
      if (!suppressed) lazyFence = { ...fence }
      diff = table = paragraph = false
      cue("code")
      continue
    }
    if (isBlank(content)) {
      // Nothing after the containers' markers (`>`, `- `, `> - >`): a blank
      // line inside them. It ends a paragraph, a diff and a table.
      diff = table = paragraph = false
      previous = line
      continue
    }
    // Markdown block state first, from Markdown alone: indented code (it cannot
    // interrupt a paragraph), or text that leaves a paragraph open (anything
    // but a thematic break). What is spoken is decided below and never changes
    // this state, so a speech filter (diff, table, file list) cannot change
    // how the next lines are parsed.
    const indentedCode = /^( {4,}|\t)/.test(content) && !paragraph
    let continues = false
    if (!indentedCode) {
      continues = paragraph
      paragraph = !THEMATIC_BREAK.test(content)
      // A paragraph's lines are kept as CommonMark keeps them: without their
      // leading spaces and tabs (`    [b]: /two` continues a definition list).
      const stripped = content.replace(/^[ \t]+/, "")
      paragraphText = !paragraph ? [] : continues ? [...paragraphText, stripped] : [stripped]
    }
    if (diff && line && DIFF_LINE.test(line)) continue
    diff = false
    if (indentedCode) {
      cue("code")
      previous = line
      continue
    }
    if (DIFF_START.test(line)) {
      diff = true
      cue("code")
      continue
    }
    if (TABLE_DELIMITER.test(line) && (previous.includes("|") || line.includes("|"))) {
      table = true
      cue("table")
      previous = line
      continue
    }
    if (table && line.includes("|")) continue
    table = false
    if (/^[ \t]*\|/.test(line)) {
      // A row that starts with a pipe is a table from its first line.
      table = true
      cue("table")
      previous = line
      continue
    }
    if (THEMATIC_BREAK.test(content) || THEMATIC_BREAK.test(line)) {
      previous = line
      continue
    }
    if (PATH_ITEM.test(line)) {
      cue("files")
      previous = line
      continue
    }
    if (line.includes("|")) {
      // A line with a pipe may be the header of a table whose delimiter row is
      // the next line. Decide it from that line; until it exists, speak only
      // the settled part and hold everything after it. The delimiter row is
      // then read like any line (and skipped as part of the table).
      const next = index + 1 < lines.length ? unquote(lines[index + 1]).text : undefined
      if (next !== undefined && TABLE_DELIMITER.test(next)) {
        prose(settledPart(content), continues)
        proseOpen = false
        table = true
        cue("table")
        previous = line
        continue
      }
      if (next === undefined && !final) {
        prose(settledPart(content), continues)
        return out.join("\n")
      }
    }
    // Link reference definitions are invisible in the rendered reply: while the
    // paragraph holds only definitions, nothing of it is spoken.
    if (paragraphHasText(paragraphText)) prose(content, continues)
    else proseOpen = false
    previous = line
  }
  // A tail that is still a prefix of a diff header ("d", "dif", "index") may yet
  // become one, so it is held too.
  const headerPrefix = (text: string) => ["diff --git ", "index "].some(word => word.startsWith(text) || text.startsWith(word))
  // An unfinished line inside an HTML block, or one that may still become an
  // HTML block start (`<`), is held too; so is one that may be (part of) a
  // link reference definition, which is never spoken: a line starting with `[`,
  // or any line of a paragraph that so far holds only definitions (a title or
  // destination may still follow).
  // The unfinished line is judged with its indentation's tabs expanded to tab
  // stops, exactly as complete lines are (` \t` is four columns: indented code).
  const shown = expandIndent(tail ?? "")
  const mayBeDefinition = /^ {0,3}\[/.test(shown) || (paragraph && definitionPending(paragraphText))
  if (tail !== undefined && !fence && !lazyFence && !html && !diff && !table && !mayBeDefinition
    && !UNDECIDED_LINE.test(shown) && !/^ {0,3}</.test(shown) && !headerPrefix(tail)
    // `===` may still become a Setext underline, which turns the paragraph
    // above into a heading and is itself never spoken: hold it until decided.
    && !/^ {0,3}=+[ \t]*$/.test(shown)) {
    // Only settled text of an unfinished line: whole sentences (or whole words of
    // a very long run) before any pipe, so a growing word or URL is never spoken
    // and then retracted.
    // An unfinished line continues the open paragraph unless it is a heading,
    // which interrupts it (list markers and quotes are held above).
    prose(settledPart(tail), paragraph && !ATX_HEADING.test(shown))
  }
  return out.join("\n")
}

const SPOKEN_LINE_END = /[.!?:;,…]["'”’)\]]*\s*$/

/**
 * A heading, list item or short line has no closing punctuation, so joining
 * lines with spaces ran them into one flat sentence ("Summary The fix works").
 * End each finished line as speech would, so the voice pauses and resets its
 * intonation. A trailing line that may still grow is left alone; the mark is
 * only ever appended at its end, so already spoken text never changes.
 */
function spokenLines(text: string, final: boolean) {
  const lines = text.split("\n")
  return lines.map((line, index) => {
    // Emphasis and heading marks are dropped later; test the words themselves.
    const value = line.replace(/[\s*_`#>]+$/, "")
    if (!value.trim() || (!final && index === lines.length - 1) || SPOKEN_LINE_END.test(value)) return line
    return `${value}.`
  }).join("\n")
}

/** Hold incomplete Markdown constructs so later deltas cannot revise spoken text. */
export function speechText(value: string, final: boolean) {
  let text = summaryLines(value, final)
  if (!final) {
    // A closing link or image can arrive in a later token. Hold its label until
    // the whole construct is known, instead of reading out its target URL.
    // `[label]` at the very end may still become `[label](target)`: hold it too.
    const incompleteLink = /!?\[[^\]]*(?:\][ \t]*(?:\([^)]*)?)?$/.exec(text)
    if (incompleteLink) text = text.slice(0, incompleteLink.index)
    text = text.replace(/`{1,2}$/, "")
  }
  return spokenLines(text, final)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[*_`#>]/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ").trim()
}

function phraseEnd(text: string, final: boolean) {
  const sentence = /[.!?]["')\]]*(?:\s+|$)/g
  let match: RegExpExecArray | null
  while ((match = sentence.exec(text))) {
    // Don't turn an unfinished decimal token ("3.") into a spoken sentence.
    if (!final && match[0] === "." && /\d/.test(text[match.index - 1] || "")) continue
    return match.index + match[0].length
  }
  if (text.length > MAX_PHRASE_CHARS) {
    const cut = text.lastIndexOf(" ", MAX_PHRASE_CHARS)
    if (cut > MAX_PHRASE_CHARS / 2) return cut + 1
    const next = text.indexOf(" ", MAX_PHRASE_CHARS)
    if (next >= 0) return next + 1
    // A very long identifier should not grow the buffer without bound.
    if (text.length > 2 * MAX_PHRASE_CHARS) return 2 * MAX_PHRASE_CHARS
  }
  return final ? text.length : 0
}

const asError = (value: unknown) => value instanceof Error ? value : new Error(String(value))
const uncertainAdmission = (value: unknown) =>
  typeof value === "object" && value !== null && "code" in value && value.code === "admission-uncertain"

/**
 * What to do with one finalized Live turn.
 *
 * - submit: letters/digits exist outside every `(...)`/`[...]` group. The
 *   value is the shared cleanTranscript text minus a trailing unclosed known
 *   marker, so ordinary parenthetical speech and function calls survive.
 * - unsent: no words outside annotations, and at least one annotation is not a
 *   known marker. The unknown annotation text is preserved verbatim for the
 *   draft and never submitted.
 * - drop: empty, punctuation only, or annotation-only with every annotation a
 *   known marker, including a known marker whose closer is missing
 *   ("[BLANK_AUDIO", "[MUSIC PLAYING]").
 */
export type LiveTurnDecision =
  | {kind: "submit"; text: string}
  | {kind: "unsent"; text: string}
  | {kind: "drop"}

type LiveAnnotation = {
  /** Full annotation text, including its delimiters. */
  text: string
  inner: string
  opener: "[" | "("
  closed: boolean
}

/**
 * Split text into the words outside annotations and the annotations themselves.
 * A stack handles nested groups (`[door (slams)]`, `(he said [quietly])`) as a
 * single annotation. An opener with no closer runs to the end of the text.
 */
function scanLiveAnnotations(text: string) {
  const speech: string[] = []
  const annotations: LiveAnnotation[] = []
  const stack: {opener: "[" | "("; start: number}[] = []
  let outside = 0
  const flush = (end: number) => {
    if (end > outside) speech.push(text.slice(outside, end))
  }
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === "[" || char === "(") {
      if (!stack.length) flush(index)
      stack.push({opener: char, start: index})
      continue
    }
    if (char !== "]" && char !== ")") continue
    if (!stack.length) continue
    const expected = char === "]" ? "[" : "("
    if (stack[stack.length - 1].opener !== expected) continue
    const open = stack.pop()!
    if (stack.length) continue
    annotations.push({
      text: text.slice(open.start, index + 1),
      inner: text.slice(open.start + 1, index),
      opener: open.opener,
      closed: true,
    })
    outside = index + 1
  }
  if (stack.length) {
    const open = stack[0]
    annotations.push({
      text: text.slice(open.start),
      inner: text.slice(open.start + 1),
      opener: open.opener,
      closed: false,
    })
    outside = text.length
  } else {
    flush(text.length)
  }
  return {speech: speech.join(" "), annotations}
}

/** The shared filter recognizes a known marker when it strips the probe. */
function isKnownAnnotation(annotation: LiveAnnotation) {
  const probe = annotation.opener === "[" ? `[${annotation.inner}]` : `(${annotation.inner})`
  // Live keeps a lone sound event as unsent words (W12) instead of deleting
  // it, so the vocabulary check must not classify it as a known marker.
  return cleanTranscript(probe, {preserveLoneAnnotations: true}) === ""
}

export function classifyLiveTurn(text: string): LiveTurnDecision {
  const original = String(text ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  let cleaned = cleanTranscript(original, {preserveLoneAnnotations: true})
  if (!cleaned) return {kind: "drop"}
  const {speech, annotations} = scanLiveAnnotations(cleaned)
  const tail = annotations.at(-1)
  if (tail && !tail.closed && isKnownAnnotation(tail)) {
    // Live sends without review. Strip a full, known marker missing only
    // its closer, not an ambiguous marker prefix or ordinary unfinished speech.
    cleaned = cleaned.slice(0, cleaned.length - tail.text.length).trimEnd()
    annotations.pop()
  }
  if (/[\p{L}\p{N}]/u.test(speech)) return {kind: "submit", text: cleaned}
  if (!annotations.length) return {kind: "drop"}
  const unknown = annotations.filter(annotation => !isKnownAnnotation(annotation))
  if (!unknown.length) return {kind: "drop"}
  return {kind: "unsent", text: unknown.map(annotation => annotation.text).join(" ").trim()}
}

/** The submittable cleanTranscript text, or "" when the turn is not sent. */
export function liveTurnText(text: string) {
  const turn = classifyLiveTurn(text)
  return turn.kind === "submit" ? turn.text : ""
}

export class LiveConversationController {
  private deps: LiveDependencies
  private stopped = false
  private faulted = false
  private muted = false
  private audioEpoch = 0
  private latestSequence = -1
  private turns = new Map<number, CaptureTurn>()
  private activeTurns = new Set<number>()
  private handledTurn = 0
  // Sparse receipts belong only to the stopped helper's overflow drain.
  // They are not an ordered watermark: earlier tracked finals can still arrive.
  private overflowFinals = new Set<number>()
  private response: Response | null = null
  private blockedMessages = new Set<string>()
  private barrier: Promise<void> = Promise.resolve()
  private draining = false
  private speech: { text: string; epoch: number }[] = []
  private speechChars = 0
  private speaking = false
  private offerSpeech: (() => void) | undefined
  private playingEpoch = -1
  private lastState: LivePhase | undefined
  private admissionTimeoutMs: number
  private holdPollMs: number
  private holdTimer: ReturnType<typeof setInterval> | undefined
  private idleTicks = 0
  /** The words being handed to the model until it accepts or refuses them. */
  private admitting = ""
  private readonly earlyAdmission: boolean
  private readonly recoverOnClose: boolean
  private readonly pending = new Map<string, PendingTurn>()
  private pendingText = 0
  private sending: PendingTurn | undefined
  private lastDeliverySequence = -1
  private earlyClosing = false
  private earlyRecoveryReady = false
  private captureEndedDuringRecovery = false
  private readonly inboxCleanupMs: number
  private lastView = ""
  private lastViewStatus: LiveViewStatus = "saying"

  constructor(deps: LiveDependencies, options: {
    muted?: boolean; admissionTimeoutMs?: number; holdPollMs?: number; earlyAdmission?: boolean; inboxCleanupMs?: number
    recoverOnClose?: boolean
  } = {}) {
    this.deps = deps
    this.muted = options.muted ?? false
    this.earlyAdmission = options.earlyAdmission === true && !!deps.newInboxID
    this.recoverOnClose = options.recoverOnClose === true
    this.admissionTimeoutMs = options.admissionTimeoutMs ?? (this.earlyAdmission ? DESKTOP_ADMISSION_TIMEOUT_MS : DEFAULT_ADMISSION_TIMEOUT_MS)
    this.holdPollMs = options.holdPollMs ?? DEFAULT_HOLD_POLL_MS
    this.inboxCleanupMs = options.inboxCleanupMs ?? DEFAULT_ADMISSION_TIMEOUT_MS
    this.state()
  }

  capture(event: LiveCapture) {
    const id = event.turn_id
    if (!Number.isSafeInteger(id) || id < 1 || id <= this.handledTurn || this.overflowFinals.has(id)) return
    if (event.event === "partial") {
      // Words so far, for the screen only: never sent, never a reason to create
      // or end a turn. A turn that was already decided ignores a late preview.
      const open = this.turns.get(id)
      if (this.stopped || !open || open.text !== undefined || open.returnOnly) return
      const words = cleanTranscript(String(event.text ?? ""), { partial: true })
      if (words === (open.partial ?? "")) return
      open.partial = words
      this.publishView()
      return
    }
    let turn = this.turns.get(id)
    if (!turn) {
      if ((!this.earlyAdmission || !this.stopped) && this.turns.size + this.pending.size >= MAX_PENDING_TURNS) {
        // A queue problem is Live's, not the model's: stop Live and keep every
        // word. Closing does the same id-only clean-up as OFF and never cancels
        // the agent's running work (Live never interrupts the chat).
        this.fail(new Error(this.earlyAdmission
          ? "Live's waiting messages are full. Known unsent words stay in the original chat."
          : this.blocked()
          ? "Too many spoken turns are waiting for the agent to finish. Live stopped; what you said is in the message box. The agent's work was not cancelled."
          : "Live recognition fell behind. Stop and restart live conversation."))
        if (!this.earlyAdmission && event.event === "turn") {
          // Record this turn before restoring its words so a repeated overflow
          // final cannot hand the same words to the draft twice.
          this.overflowFinals.add(id)
          const decision = classifyLiveTurn(event.text || "")
          if (decision.kind !== "drop") this.deps.onUnsent?.(decision.text, id)
        }
        if (!this.earlyAdmission) return
      }
      // After Desktop closes, only the final texts from the helper's bounded
      // drain can add new rows. An overflowing final goes into the ordered
      // draft recovery, not to the server or ahead of older withdrawals.
      if (this.earlyAdmission && this.stopped && event.event !== "turn") return
      turn = { ended: false }
      this.turns.set(id, turn)
    }
    if (event.event === "speech_start") {
      if (this.stopped || turn.ended || this.activeTurns.has(id)) return
      this.activeTurns.add(id)
      // Barge-in only silences audio. A finished Desktop turn may steer at
      // the next host step, but speaking never interrupts work. The terminal
      // still holds its words until the reply finishes.
      this.silenceResponse()
    } else if (event.event === "speech_end") {
      turn.ended = true
      this.activeTurns.delete(id)
    } else {
      if (turn.text !== undefined) return
      turn.ended = true
      const decision = classifyLiveTurn(event.text || "")
      if (turn.returnOnly && !this.earlyAdmission) {
        // The words were spoken before the reply ended for a reason other than
        // the user's Stop; they go back to the draft whenever the transcript lands.
        if (decision.kind !== "drop") this.deps.onUnsent?.(decision.text, id)
        this.turns.delete(id)
        this.activeTurns.delete(id)
        this.overflowFinals.add(id)
        this.state()
        this.publishView()
        if (!this.stopped) void this.drain()
        return
      }
      // Only a real turn is submitted. Ambiguous lone annotations go to the
      // draft now and never join a later prompt; known-marker-only turns drop.
      const returning = this.earlyAdmission && (turn.returnOnly || this.stopped)
      turn.text = decision.kind === "submit" || (returning && decision.kind === "unsent") ? decision.text : ""
      if (!returning && decision.kind === "unsent") this.deps.onUnsent?.(decision.text, id)
      if (!returning && this.earlyAdmission) turn.park = this.shouldPark()
      this.activeTurns.delete(id)
    }
    if (this.stopped && !this.recoverOnClose) this.restoreReady()
    else void this.drain()
    this.state()
    this.publishView()
  }

  /** The local preview is not a server inbox item. */
  private view(): [string, LiveViewStatus] {
    if (this.stopped) return ["", "saying"]
    if (this.earlyAdmission) {
      const latest = [...this.turns].sort((a, b) => b[0] - a[0])
        .find(([, turn]) => !turn.returnOnly && (turn.text ?? turn.partial))?.[1]
      if (latest) return [latest.text ?? latest.partial ?? "", latest.text === undefined ? "saying" : "sending"]
      return this.sending?.state === "sending" ? [this.sending.text, "sending"] : ["", "saying"]
    }
    const parts: string[] = []
    if (this.admitting) parts.push(this.admitting)
    for (const [, turn] of [...this.turns].sort((a, b) => a[0] - b[0])) {
      if (turn.returnOnly) continue
      const words = turn.text !== undefined ? turn.text : turn.partial
      if (words) parts.push(words)
    }
    const status = this.admitting ? "sending"
      : [...this.turns.values()].some(turn => turn.text && !turn.returnOnly) ? "queued" : "saying"
    return [parts.join(" "), status]
  }

  private publishView() {
    const [text, status] = this.view()
    if (text === this.lastView && (status === this.lastViewStatus || !text)) return
    this.lastView = text
    this.lastViewStatus = status
    try { this.deps.onView?.(text, status) } catch (error) { this.deps.onError?.(asError(error)) }
  }

  /**
   * The microphone helper has ended and can say nothing more. A turn it never
   * finished (it crashed or was ended after the user spoke) still has the words
   * Live showed: they go back to the draft as unsent words instead of vanishing,
   * once, and a transcript that somehow arrives later is ignored. Finished turns
   * that were only held behind such a turn go back with them, in speaking order.
   */
  captureClosed() {
    if (this.earlyClosing && !this.earlyRecoveryReady) {
      this.captureEndedDuringRecovery = true
      return
    }
    const returned: string[] = []
    let firstTurn: number | undefined
    for (const [id, turn] of [...this.turns].sort((a, b) => a[0] - b[0])) {
      const words = turn.text !== undefined ? turn.text : turn.partial
      if (words) { firstTurn ??= id; returned.push(words) }
      this.turns.delete(id)
      this.activeTurns.delete(id)
      this.overflowFinals.add(id)
    }
    this.publishView()
    if (returned.length) this.deps.onUnsent?.(returned.join(" "), firstTurn)
    this.state()
  }

  /** The server delivered a pending message: if it is Live's, its reply follows. */
  inboxDelivered(event: LiveIdentity & { inboxID: string }) {
    if (this.earlyAdmission) {
      const pending = this.pending.get(event.inboxID)
      if (pending) this.noteAdmission(pending, "delivered")
      // Every newer delivery is a reply ownership boundary, not every busy
      // period. Without durable ordering we must not speak an ambiguous reply.
      const sequence = event.sequence
      if (this.stopped) return
      if (!Number.isFinite(sequence)) {
        this.retireEarlyReply()
        this.state()
        return
      }
      if (sequence! <= this.lastDeliverySequence) return
      this.lastDeliverySequence = sequence!
      // A delayed receipt can settle an admission without owning a later reply.
      const ordered = sequence! > this.latestSequence
      this.latestSequence = Math.max(this.latestSequence, sequence!)
      this.retireEarlyReply(ordered)
      if (pending && ordered && !this.stopped) this.response = {
        floor: sequence!, cancelled: false, silenced: this.activeTurns.size > 0,
        text: pending.text, inboxID: pending.id, delivered: true, textRestored: false,
        executing: true, started: false, finished: false, chars: 0, lastSequence: -1,
        admitted: true, admission: pending.admission,
        messages: new Set(), segments: new Map(), events: new Set(),
      }
      this.state()
      return
    }
    const response = this.response
    if (this.stopped || !response || response.cancelled || response.finished || response.delivered) return
    if (!response.inboxID || event.inboxID !== response.inboxID) return
    if (Number.isFinite(event.sequence)) this.latestSequence = Math.max(this.latestSequence, event.sequence!)
    response.delivered = true
    // Idle readings taken before delivery say nothing about the reply that follows.
    this.idleTicks = 0
    // Only events after this delivery are the reply's.
    if (Number.isFinite(event.sequence)) response.floor = Math.max(response.floor, event.sequence!)
    this.state()
  }

  inboxEnqueued(event: { inboxID: string }) {
    if (!this.earlyAdmission) return
    const pending = this.pending.get(event.inboxID)
    if (pending?.state === "sending") this.noteAdmission(pending, "pending")
  }

  /** A pending message was cancelled by someone else: no reply is coming from it. */
  inboxCancelled(event: LiveIdentity & { inboxID: string }) {
    if (this.earlyAdmission) {
      const pending = this.pending.get(event.inboxID)
      if (pending) this.noteAdmission(pending, "cancelled")
      return
    }
    const response = this.response
    if (this.stopped || !response || response.cancelled || response.finished || response.delivered) return
    if (!response.inboxID || event.inboxID !== response.inboxID) return
    response.executing = false
    response.finished = true
    this.state()
    void this.drain()
  }

  executionStarted(identity: LiveIdentity = {}) {
    if (this.earlyAdmission) {
      const sequence = identity.sequence
      if (!this.stopped && (!Number.isFinite(sequence) || sequence! > this.latestSequence)) {
        this.retireEarlyReply(Number.isFinite(sequence))
        this.state()
      }
      if (Number.isFinite(sequence)) this.latestSequence = Math.max(this.latestSequence, sequence!)
      return
    }
    const response = this.accept(identity)
    if (!response || response.finished) return
    response.started = true
    response.executing = true
    this.observeResponse(response, identity)
    this.state()
  }

  stepStarted(event: LiveStep) {
    if (this.earlyAdmission && (!Number.isFinite(event.sequence) || event.sequence! <= this.latestSequence)) return false
    const response = this.accept(event)
    if (!response || response.finished || !event.assistantMessageID || this.blockedMessages.has(event.assistantMessageID)) return false
    response.messages.add(event.assistantMessageID)
    response.started = true
    this.observeResponse(response, event)
    this.state()
    return true
  }

  stepEnded(event: LiveStep & { finish: string }) {
    // A normal final step ends speech ownership even if the host never
    // reports the following delivery. Tool calls may continue this reply.
    if (!this.earlyAdmission || event.finish !== "stop" ||
        !Number.isFinite(event.sequence) || event.sequence! <= this.latestSequence) return
    const reply = this.accept(event)
    if (reply?.messages.has(event.assistantMessageID)) {
      reply.finished = true
      reply.executing = false
      this.observeResponse(reply, event)
      this.state()
    }
  }

  textDelta(event: LiveText) {
    this.text(event, false)
  }

  textEnded(event: LiveText) {
    this.text(event, true)
  }

  executionEnded(identity: ExecutionEnd = {}) {
    // An interruption that is not the user's own Stop (shutdown, superseded,
    // inactivity) must never start new work, whoever's reply it ended and
    // whether or not Live saw that reply start: the words captured so far go
    // back to the draft. An older notice (a replay) is not a new interruption.
    const fresh = !Number.isFinite(identity.sequence) || identity.sequence! > this.latestSequence
    const response = this.accept(identity)
    if (this.earlyAdmission) {
      if (this.stopped || !fresh) return
      if (identity.outcome === "failed") {
        this.fail(new Error(identity.reason || "The selected model could not finish its live response."))
        return
      }
      if (identity.outcome === "interrupted") {
        this.retireEarlyReply()
        if (identity.reason !== "user") {
          this.fail(new Error("Live stopped because the chat was interrupted. Its pending messages are being checked."))
          return
        }
        // Respect the chat's Stop control. Abort local preflight; already
        // accepted input is still owned by the host and must not be resent.
        for (const item of this.pending.values()) item.abort.abort()
        for (const turn of this.turns.values()) turn.returnOnly = true
        this.publishView()
        void this.drain()
      } else if (response) this.closeReconciled(response)
      this.state()
      return
    }
    if (identity.outcome === "interrupted" && identity.reason !== "user" && fresh && !this.stopped) this.returnHeldWords()
    // A reply Live did not send (typed in the chat) ended: held words may go.
    if (!response) { this.chatEnded(identity); return }
    // Live's own reply already finished and is only retained. A newer end is a
    // different reply's (typed later); an older or repeated one is the reply's own.
    if (response.finished) {
      if (!(Number.isFinite(identity.sequence) && identity.sequence! <= response.lastSequence)) this.chatEnded(identity)
      return
    }
    // An old execution-ended notification can precede the new step. Without
    // delivery tracking it must not close a response whose execution we have not
    // observed starting. With it, Live's own message was delivered and any later
    // end is that reply's end, even if its start notice was missed.
    if ((!response.started && !response.inboxID)
      || (Number.isFinite(identity.sequence) && identity.sequence! < response.lastSequence)) return
    response.executing = false
    response.finished = true
    // Remember this end too: a repeat of it must read as the reply's own, not as
    // the end of some later reply.
    this.observeResponse(response, identity)
    if (identity.outcome === "failed") {
      this.fail(new Error(identity.reason || "The selected model could not finish its live response."))
      return
    }
    if (identity.outcome === "interrupted") {
      this.cancelResponse()
      // Only the user's own Stop (reason "user") sends the words spoken meanwhile.
      // Any other interruption (shutdown, superseded, inactivity) must never
      // start new work: the held words go back to the message box instead.
      // Only the user's own Stop (reason "user") sends the words spoken
      // meanwhile; any other reason already returned them to the draft above.
      if (identity.reason === "user") void this.drain()
      this.state()
      return
    }
    // Only an ended segment is complete. An unended tail may still get its
    // final event out of order, so speak its complete phrases and keep the
    // partial word buffered instead of finalizing a truncated last word.
    for (const segment of response.segments.values()) this.flush(segment, segment.ended, response.silenced)
    this.state()
    // Words spoken while this reply ran were held for it; send them now.
    void this.drain()
  }

  setMuted(muted: boolean) {
    if (muted === this.muted) return
    this.muted = muted
    this.clearSpeech()
    for (const segment of this.response?.segments.values() || []) {
      segment.consumed = speechText(segment.raw, segment.ended).length
      // Resume at a fresh phrase, not midway through a word which began muted.
      segment.skipBoundary = !muted && !segment.ended
    }
    this.state()
  }

  async stop() {
    if (!this.stopped) {
      this.stopped = true
      this.stopHoldWatch()
      if (this.earlyAdmission) this.closeEarly()
      else this.cancelResponse()
      // Native capture detaches before stop and calls captureClosed after
      // withdrawal. Do not return later held words ahead of that result.
      if (!this.recoverOnClose) this.restoreReady()
      this.state()
    }
    await this.barrier
  }

  /** Surface a capture/transport failure and leave pending words recoverable. */
  error(error: unknown) {
    this.fail(asError(error))
  }

  private accept(identity: LiveIdentity) {
    const sequence = identity.sequence
    if (Number.isFinite(sequence)) this.latestSequence = Math.max(this.latestSequence, sequence!)
    const response = this.response
    if (this.stopped || !response || response.cancelled) return null
    if (Number.isFinite(sequence) && sequence! <= response.floor) return null
    // Until Live's own message is delivered, these events are someone else's.
    if (!response.delivered) return null
    if (identity.eventID) {
      if (response.events.has(identity.eventID)) return null
      response.events.add(identity.eventID)
      if (response.events.size > 1024) response.events.delete(response.events.values().next().value!)
    }
    // Activity on Live's own reply: any earlier run of idle readings is stale.
    this.idleTicks = 0
    return response
  }

  private text(event: LiveText, final: boolean) {
    const response = this.accept(event)
    if (!response || !response.messages.has(event.assistantMessageID)
      || this.blockedMessages.has(event.assistantMessageID) || !Number.isInteger(event.ordinal)) return
    // After execution ends only a late final may complete a segment; no new
    // delta may start speaking again.
    if (response.finished && !final) return
    const key = `${event.assistantMessageID}:${event.ordinal}`
    let segment = response.segments.get(key)
    if (!segment) {
      segment = { raw: "", consumed: 0, ended: false, skipBoundary: false, lastSequence: -1 }
      response.segments.set(key, segment)
    }
    if (segment.ended || (Number.isFinite(event.sequence) && event.sequence! <= segment.lastSequence)) return
    if (Number.isFinite(event.sequence)) segment.lastSequence = event.sequence!
    this.observeResponse(response, event)
    const previousLength = segment.raw.length
    if (final) {
      const complete = String(event.text || "")
      if (complete.startsWith(segment.raw)) segment.raw = complete
      // A final-only event is normal; a revised non-prefix final is safe to
      // replace only before any of the earlier content has been spoken.
      else if (!segment.consumed) segment.raw = complete
      segment.ended = true
    } else segment.raw += String(event.delta || "")
    response.chars += segment.raw.length - previousLength
    if (response.chars > MAX_RESPONSE_CHARS) {
      this.fail(new Error("The live reply is too long. Use ordinary chat for this response."))
      return
    }
    this.flush(segment, final, response.silenced)
  }

  private flush(segment: Segment, final: boolean, silent = false) {
    const text = speechText(segment.raw, final)
    while (segment.consumed < text.length) {
      const remaining = text.slice(segment.consumed)
      const end = phraseEnd(remaining, final)
      if (!end) break
      segment.consumed += end
      const phrase = remaining.slice(0, end).trim()
      if (segment.skipBoundary) { segment.skipBoundary = false; continue }
      if (!phrase || silent || this.muted || this.stopped) continue
      if (this.speechChars + phrase.length > MAX_QUEUED_CHARS) {
        this.fail(new Error("Live speech fell behind. Try shorter replies or a faster local voice."))
        return
      }
      this.speech.push({ text: phrase, epoch: this.audioEpoch })
      this.speechChars += phrase.length
      void this.play()
    }
  }

  private async play() {
    if (this.stopped || this.muted) return
    if (this.speaking) { this.offerSpeech?.(); return }
    this.speaking = true
    try {
      while (this.speech.length && !this.stopped && !this.muted) {
        const phrase = this.speech.shift()!
        this.speechChars -= phrase.text.length
        if (phrase.epoch !== this.audioEpoch) continue
        if (this.deps.streamSpeech) {
          this.playingEpoch = phrase.epoch
          this.state()
          try {
            await this.deps.streamSpeech(phrase.text, {
              take: () => {
                if (this.stopped || this.muted || phrase.epoch !== this.audioEpoch ||
                    this.speech[0]?.epoch !== phrase.epoch) return
                const next = this.speech.shift()!
                this.speechChars -= next.text.length
                return next.text
              },
              onAvailable: callback => {
                this.offerSpeech = callback
                return () => { if (this.offerSpeech === callback) this.offerSpeech = undefined }
              },
            })
          } catch (error) {
            if (phrase.epoch === this.audioEpoch && !this.stopped && !this.muted) this.fail(asError(error))
          } finally { this.offerSpeech = undefined }
          continue
        }
        // Everything already waiting from the same epoch goes with it, up to the cap.
        const phrases = [phrase.text]
        let chars = phrase.text.length
        while (this.speech.length && this.speech[0].epoch === phrase.epoch
          && chars + 1 + this.speech[0].text.length <= MAX_BATCH_CHARS) {
          const next = this.speech.shift()!
          this.speechChars -= next.text.length
          phrases.push(next.text)
          chars += 1 + next.text.length
        }
        this.playingEpoch = phrase.epoch
        this.state()
        try { await this.deps.speak(phrases.join(" "), phrases.length > 1 ? phrases : undefined) }
        catch (error) {
          if (phrase.epoch === this.audioEpoch && !this.stopped && !this.muted) this.fail(asError(error))
        }
      }
    } finally {
      this.speaking = false
      this.playingEpoch = -1
      this.state()
      if (this.speech.length && !this.stopped && !this.muted) void this.play()
    }
  }

  private clearSpeech() {
    this.audioEpoch++
    this.speech = []
    this.speechChars = 0
    try { this.deps.stopSpeech() } catch (error) { this.deps.onError?.(asError(error)) }
  }

  /** Stop the spoken answer and keep the rest of this reply silent, without cancelling it. */
  private silenceResponse() {
    this.clearSpeech()
    const response = this.response
    if (response && !response.cancelled) response.silenced = true
  }

  /** Return a sent turn's words to the draft, once. */
  private restoreResponseText(response: Response) {
    if (response.textRestored) return
    response.textRestored = true
    this.deps.onUnsent?.(response.text, response.firstTurn)
  }

  /** A reply Live sent that is still running: new spoken words wait for it. */
  private responseBusy() {
    const response = this.response
    return !!response && !response.cancelled && !response.finished && response.executing
  }

  /** The chat itself is running, whoever started it. Unreadable counts as idle. */
  private chatBusy() {
    try { return this.deps.chatBusy?.() === true } catch { return false }
  }

  /** Spoken words wait while this reply, or any reply in the chat, is running. */
  private blocked() {
    return this.responseBusy() || this.chatBusy()
  }

  private hasHeldTurns() {
    for (const turn of this.turns.values()) if (turn.text) return true
    return false
  }

  /** A reply that Live did not send has ended: send held words, or return them. */
  private chatEnded(identity: ExecutionEnd) {
    if (this.stopped || this.responseBusy()) return
    if (identity.outcome === "interrupted" && identity.reason !== "user") {
      this.state()
      return
    }
    void this.drain()
  }

  /**
   * Words captured before a non-user interruption go back to the draft: the
   * finished ones now, the ones still being recognised when their transcript
   * lands. None of them may start new work after a shutdown.
   */
  private returnHeldWords() {
    const returned: string[] = []
    for (const [id, turn] of [...this.turns].sort((a, b) => a[0] - b[0])) {
      if (turn.text === undefined) { turn.returnOnly = true; continue }
      if (turn.text) returned.push(turn.text)
      this.turns.delete(id)
      this.overflowFinals.add(id)
    }
    // Whatever the screen showed of these words goes before they are handed
    // back, so the draft never holds them twice.
    this.publishView()
    if (returned.length) this.deps.onUnsent?.(returned.join(" "))
  }

  /**
   * While words are held, watch the chat's status. Two idle readings in a row
   * mean it is not running, so a reply whose start or end notice was missed is
   * closed and the words are sent. A healthy running chat never reaches this.
   */
  private watchHold() {
    if (this.holdTimer || this.stopped || !this.deps.chatBusy) return
    this.idleTicks = 0
    const timer = setInterval(() => this.holdTick(), this.holdPollMs)
    ;(timer as { unref?: () => void }).unref?.()
    this.holdTimer = timer
  }

  private stopHoldWatch() {
    if (this.holdTimer) clearInterval(this.holdTimer)
    this.holdTimer = undefined
    this.idleTicks = 0
  }

  private holdTick() {
    if (this.stopped || !this.hasHeldTurns()) { this.stopHoldWatch(); return }
    let busy: boolean | undefined
    try { busy = this.deps.chatBusy?.() } catch { busy = undefined }
    this.idleTicks = busy === false ? this.idleTicks + 1 : 0
    if (this.idleTicks < HOLD_IDLE_TICKS) return
    const response = this.response
    if (response && !response.cancelled && !response.finished && response.admitted) {
      if (!response.delivered) {
        // Admitted is not delivered. If the message is still waiting in the inbox it
        // is not over, and OFF must still be able to cancel it: ask before closing.
        void this.reconcileUndelivered(response)
        return
      }
      this.closeReconciled(response)
    }
    this.stopHoldWatch()
    this.state()
    void this.drain()
  }

  private closeReconciled(response: Response) {
    response.executing = false
    response.finished = true
    for (const segment of response.segments.values()) this.flush(segment, segment.ended, response.silenced)
  }

  private reconciling = false

  /**
   * The chat reads idle, but Live never saw its message delivered. Only an inbox
   * that no longer lists the message means it was delivered (the notice was lost)
   * and its reply is over; a message still listed, or an inbox that cannot be
   * read, leaves everything held and cancellable.
   */
  private async reconcileUndelivered(response: Response) {
    if (this.reconciling || !response.inboxID || !this.deps.isPending) return
    this.reconciling = true
    try {
      const pending = await this.deps.isPending(response.inboxID)
      if (pending !== false || this.stopped || this.response !== response || response.finished || response.cancelled) return
      // The read took time. The message may have been delivered, and its reply
      // started, while it ran; the idle readings that triggered it are then stale.
      // Close only if delivery still has not been seen and the chat reads idle now.
      let busyNow: boolean | undefined
      try { busyNow = this.deps.chatBusy?.() } catch { busyNow = undefined }
      if (response.delivered || busyNow !== false || this.idleTicks < HOLD_IDLE_TICKS) return
      response.delivered = true
      this.closeReconciled(response)
      this.stopHoldWatch()
      this.state()
      void this.drain()
    } catch { /* unreadable: stay held */ } finally { this.reconciling = false }
  }

  private cancelResponse() {
    this.clearSpeech()
    const response = this.response
    if (!response || response.cancelled) return
    response.cancelled = true
    for (const message of response.messages) this.blockedMessages.add(message)
    while (this.blockedMessages.size > 128) this.blockedMessages.delete(this.blockedMessages.values().next().value!)
    this.response = null
    if (!response.executing && response.admitted) return
    this.barrier = this.barrier.then(async () => {
      // Interrupting before admission can miss a request which is still in
      // flight. Await admission first while cancelling audible speech now,
      // but never forever: an unacknowledged prompt must not hold OFF open.
      const result = await this.admissionResult(response)
      if (result.state === "rejected") return
      if (result.state === "timeout" && this.stopped && !this.faulted) {
        // The request may have reached the model, so say so rather than
        // claiming a clean stop; the barrier still settles below.
        this.deps.onError?.(new Error("The model did not confirm the spoken turn. Live stopped waiting; it may still be running."))
      }
      // Live never interrupts the chat: the chat's Stop control stops running work,
      // and no call can prove which execution is Live's. Only Live's own message,
      // by the id Live minted, is cancelled, and only while it is still pending.
      if (response.delivered || !response.inboxID || !response.executing) return
      const outcome = await this.deps.cancelPending?.(response.inboxID)
      // Cancelled before it ever ran: its words come back, exactly once.
      if (outcome === "cancelled") this.restoreResponseText(response)
      // Not known to be cancelled (no inbox access, or it could not be read): the
      // message may still run after Live says it stopped, so say so.
      if (outcome !== "cancelled" && outcome !== "gone") {
        this.reportCleanup(new Error("Live could not confirm that its waiting message was cancelled. It may still run; check the chat."))
      }
    }).catch(error => { this.reportCleanup(asError(error)) })
  }

  /**
   * A problem while closing Live's own message. The first problem takes the normal
   * failure path. If Live already failed for another reason (a full queue, say),
   * this is reported separately, so the original error cannot hide that a voice
   * message may still run after Live said it stopped.
   */
  private reportCleanup(error: Error) {
    if (!this.faulted) { this.fail(error); return }
    if (this.deps.onCleanupError) this.deps.onCleanupError(error)
    else this.deps.onError?.(error)
  }

  /**
   * Wait for admission, but settle on a bounded deadline. A prompt which never
   * acknowledges is reported as uncertain instead of blocking OFF or drain.
   */
  private admissionResult(response: Pick<Response, "admission" | "admissionOutcome">): Promise<AdmissionResult> {
    // drain and the OFF barrier must observe one outcome and one deadline;
    // otherwise a stalled prompt waits twice before OFF can finish.
    if (response.admissionOutcome) return response.admissionOutcome
    response.admissionOutcome = new Promise<AdmissionResult>(resolve => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (result: AdmissionResult) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve(result)
      }
      timer = setTimeout(() => finish({state: "timeout"}), this.admissionTimeoutMs)
      ;(timer as {unref?: () => void}).unref?.()
      response.admission.then(
        () => finish({state: "admitted"}),
        error => finish(uncertainAdmission(error)
          ? {state: "uncertain", error}
          : {state: "rejected", error}),
      )
    })
    return response.admissionOutcome
  }

  private readyTurns() {
    const entries = [...this.turns].sort((a, b) => a[0] - b[0])
    if (this.blocked() || this.activeTurns.size || entries.some(([, turn]) => !turn.ended || turn.text === undefined)) return []
    return entries
  }

  private async drain() {
    if (this.earlyAdmission) return this.drainEarly()
    if (this.draining || this.stopped) return
    this.draining = true
    try {
      await this.barrier
      if (this.stopped) return
      const entries = this.readyTurns()
      if (!entries.length) return
      const text = entries.map(([, turn]) => turn.text).filter(Boolean).join(" ")
      for (const [id] of entries) { this.turns.delete(id); this.handledTurn = Math.max(this.handledTurn, id) }
      // These words stay on screen until the model accepts them.
      this.admitting = text
      this.publishView()
      if (!text) return
      // No await between the final capture-state check and admission: OFF or a
      // new speech-start cannot sneak into that boundary.
      let resolveAdmission!: (value: unknown) => void
      let rejectAdmission!: (reason: unknown) => void
      const admission = new Promise<unknown>((resolve, reject) => {
        resolveAdmission = resolve; rejectAdmission = reject
      })
      const inboxID = this.deps.newInboxID?.()
      const response: Response = {
        firstTurn: entries[0]![0],
        floor: this.latestSequence, cancelled: false, silenced: false, text,
        ...(inboxID ? { inboxID } : {}),
        delivered: !inboxID, textRestored: false,
        executing: true, started: false, finished: false, chars: 0, lastSequence: -1,
        admitted: false, admission,
        messages: new Set(), segments: new Map(), events: new Set(),
      }
      this.response = response
      this.state()
      try {
        // Install the gate before dispatch: even a synchronously delivered
        // speech-start / OFF callback must await this exact admission.
        try {
          Promise.resolve(this.deps.prompt(text, inboxID ? { id: inboxID } : undefined)).then(value => {
            response.admitted = true
            resolveAdmission(value)
          }, rejectAdmission)
        } catch (error) { rejectAdmission(error) }
        const result = await this.admissionResult(response)
        // Accepted or not, the words leave the screen before anything else: an
        // accepted turn now shows in the chat, a refused one goes back to the draft.
        this.admitting = ""
        this.publishView()
        if (result.state !== "admitted") {
          // The turn was dispatched but never confirmed. Keep the words for a
          // retry and settle instead of staying in "thinking" forever.
          response.executing = result.state !== "rejected"
          if (!this.recoverOnClose || result.state === "rejected") this.restoreResponseText(response)
          if (!this.stopped) {
            this.fail(result.state === "timeout"
              ? new Error("The model did not confirm the spoken turn in time. Live stopped waiting; the request may still be running.")
              : asError(result.error))
          }
        }
      } catch (error) {
        this.admitting = ""
        this.publishView()
        response.executing = uncertainAdmission(error)
        if (!this.recoverOnClose || !response.executing) this.restoreResponseText(response)
        if (!this.stopped) this.fail(asError(error))
      }
    } finally {
      this.draining = false
      this.state()
      if (!this.stopped && this.readyTurns().length) void this.drain()
      else if (!this.stopped && this.hasHeldTurns() && this.blocked()) this.watchHold()
    }
  }

  private noteAdmission(item: PendingTurn, state: PendingTurn["state"]) {
    if (this.pending.get(item.id) !== item) return
    item.state = state
    item.accepted()
    if (state === "delivered" || state === "cancelled") this.removePending(item)
    if (this.sending === item) this.publishView()
    this.state()
  }

  private removePending(item: PendingTurn) {
    if (this.pending.get(item.id) !== item) return
    this.pending.delete(item.id)
    this.pendingText -= item.text.length
  }

  private retireEarlyReply(keepFinishedAudio = false) {
    const reply = this.response
    if (!reply) return
    for (const id of reply.messages) this.blockedMessages.add(id)
    while (this.blockedMessages.size > 128) this.blockedMessages.delete(this.blockedMessages.values().next().value!)
    this.response = null
    // Inbox delivery can happen far faster than local playback. Keep the
    // already accepted audio of a finished reply, without accepting late text.
    if (!keepFinishedAudio || !reply.finished) this.clearSpeech()
  }

  private shouldPark() {
    try { return this.deps.chatBusy?.() !== false || this.responseBusy() }
    catch { return true } // Unknown is not permission to wake the chat.
  }

  private async drainEarly() {
    if (this.draining || this.stopped) return
    this.draining = true
    try {
      while (!this.stopped) {
        const first = [...this.turns].sort((a, b) => a[0] - b[0])[0]
        if (!first || !first[1].ended || first[1].text === undefined) break
        const [captureID, {text, returnOnly, park}] = first
        if (!returnOnly && this.pendingText + text.length > MAX_PENDING_TEXT) {
          this.fail(new Error("Live's waiting messages are full. Unsent words stay in the original chat."))
          break
        }
        this.turns.delete(captureID)
        this.handledTurn = Math.max(this.handledTurn, captureID)
        for (const id of this.overflowFinals) if (id <= this.handledTurn) this.overflowFinals.delete(id)
        if (!text) continue
        if (returnOnly) {
          this.publishView()
          this.deps.onUnsent?.(text)
          continue
        }

        const id = this.deps.newInboxID!()
        let accept!: () => void
        let refuse!: (reason: unknown) => void
        const admission = new Promise<void>((resolve, reject) => { accept = resolve; refuse = reject })
        const item: PendingTurn = {id, text, dispatched: false, state: "sending", abort: new AbortController(), admission, accepted: accept}
        // Install the record before either the view or the transport can emit
        // a synchronous acknowledgement, delivery or Stop.
        this.pending.set(id, item)
        this.pendingText += text.length
        this.sending = item
        this.publishView()
        this.state()
        try {
          if (this.stopped) refuse(new Error("Live stopped before sending."))
          else {
            Promise.resolve(this.deps.prompt(text, {
              id, early: {
                signal: item.abort.signal, park: park !== false || this.shouldPark(),
                onDispatch: () => { item.dispatched = true },
              },
            })).then(
              () => { if (item.state === "sending") this.noteAdmission(item, "pending") },
              refuse,
            )
          }
        } catch (error) { refuse(error) }

        const receipt = await this.admissionResult(item)
        if (this.stopped) break // closeEarly owns recovery now.
        if (item.state === "sending" && (receipt.state === "rejected" || !item.dispatched)) {
          const interrupted = item.abort.signal.aborted
          item.abort.abort()
          this.removePending(item)
          this.sending = undefined
          if (interrupted) {
            this.publishView()
            this.deps.onUnsent?.(text)
          } else {
            // Preflight failed. Earlier confirmed withdrawals must go back
            // before this turn, so put it back with other local unsent words.
            this.turns.set(captureID, {ended: true, text, returnOnly: true})
            this.fail(receipt.state === "rejected" ? asError(receipt.error)
              : new Error("Live could not verify the chat in time. This message was not sent."))
          }
        } else if (item.state === "sending" && receipt.state !== "admitted") {
          const known = await this.readEarlyAdmission(item)
          if (this.stopped) break
          if (item.state === "sending") {
            if (known === "pending" || known === "delivered") this.noteAdmission(item, known)
            else this.fail(new Error("OpenCode did not confirm this spoken message. Check the chat before repeating it."))
          }
        }
        if (this.sending === item) this.sending = undefined
        this.publishView()
      }
    } finally {
      this.draining = false
      this.state()
    }
  }

  private async readEarlyAdmission(item: PendingTurn, deadline?: AbortSignal) {
    const cancel = new AbortController()
    const signal = deadline ? AbortSignal.any([deadline, cancel.signal]) : cancel.signal
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        Promise.resolve().then(() => this.deps.readAdmission?.(item.id, signal) ?? "unknown").catch(() => "unknown" as const),
        new Promise<"unknown">(resolve => {
          timer = setTimeout(() => resolve("unknown"), Math.min(1000, this.admissionTimeoutMs))
          ;(timer as {unref?: () => void}).unref?.()
        }),
      ])
    } finally { if (timer) clearTimeout(timer); cancel.abort() }
  }

  private closeEarly() {
    if (this.earlyClosing) return
    this.earlyClosing = true
    const signal = AbortSignal.timeout(this.inboxCleanupMs)
    this.response = null
    this.clearSpeech()
    const items = [...this.pending.values()]
    for (const item of items) item.abort.abort()
    this.sending = undefined
    this.barrier = this.barrier.then(async () => {
      const checkChat = () => this.reportCleanup(new Error(
        "OpenCode did not confirm that Live's waiting message was cancelled. Check the original chat.",
      ))
      const unsent = await Promise.all(items.map(async item => {
        try {
          if (item.state === "sending" && !item.dispatched) return item.text
          const receipt = await this.untilCleanupDeadline(signal, () => this.admissionResult(item))
          if (item.state === "delivered" || item.state === "cancelled") return ""
          if (item.state === "sending" && receipt?.state === "rejected") return item.text
          // Look up a lost receipt before attempting any mutation. A missing
          // row alone is not evidence that the text can go back to the draft.
          if (item.state === "sending") {
            const known = await this.untilCleanupDeadline(signal, () => this.readEarlyAdmission(item, signal))
            if (known === "delivered") return ""
            if (known === "pending") this.noteAdmission(item, known)
          }
          const outcome = item.state === "pending"
            ? await this.untilCleanupDeadline(signal, () => this.deps.cancelPending?.(item.id, signal) ?? Promise.resolve("unknown"))
            : "unknown"
          if (outcome === "cancelled") return item.text
          if (outcome !== "gone") checkChat()
          return ""
        } catch (error) {
          this.reportCleanup(asError(error))
          return ""
        } finally { this.removePending(item) }
      }))
      this.earlyRecoveryReady = true
      this.restoreReady(unsent.filter(Boolean))
      if (this.captureEndedDuringRecovery) this.captureClosed()
    })
  }

  private async untilCleanupDeadline<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T | undefined> {
    if (signal.aborted) return
    let expired!: () => void
    try {
      return await Promise.race([new Promise<undefined>(resolve => {
        expired = () => resolve(undefined)
        signal.addEventListener("abort", expired, {once: true})
      }), task()])
    } finally { signal.removeEventListener("abort", expired) }
  }

  private restoreReady(earlier: string[] = []) {
    if (this.earlyClosing && !this.earlyRecoveryReady) {
      this.publishView()
      return
    }
    const restored = [...earlier]
    for (const [id, turn] of [...this.turns].sort((a, b) => a[0] - b[0])) {
      if (turn.text === undefined) break
      if (turn.text) restored.push(turn.text)
      this.turns.delete(id)
      this.handledTurn = Math.max(this.handledTurn, id)
    }
    for (const id of this.overflowFinals) {
      if (id <= this.handledTurn) this.overflowFinals.delete(id)
    }
    // The screen drops what it showed of these words before they are handed back.
    this.publishView()
    if (restored.length) this.deps.onUnsent?.(restored.join(" "))
  }

  private observeResponse(response: Response, identity: LiveIdentity) {
    if (Number.isFinite(identity.sequence)) response.lastSequence = Math.max(response.lastSequence, identity.sequence!)
  }

  private fail(error: Error) {
    if (this.faulted) return
    this.faulted = true
    this.stopped = true
    this.stopHoldWatch()
    if (this.earlyAdmission) this.closeEarly()
    else this.cancelResponse()
    if (!this.recoverOnClose) this.restoreReady()
    this.state()
    this.deps.onError?.(error)
  }

  private state() {
    const state: LivePhase = this.faulted ? "error" : this.stopped ? "stopped"
      : this.activeTurns.size ? "listening"
      : [...this.turns.values()].some(turn => turn.text === undefined) ? "transcribing"
      : this.speaking && this.playingEpoch === this.audioEpoch && !this.muted ? "speaking"
      : this.sending?.state === "sending" || this.pending.size
        || (this.response && !this.response.cancelled && this.response.executing) ? "thinking"
      : "listening"
    if (state !== this.lastState) { this.lastState = state; this.deps.onState?.(state) }
  }
}
