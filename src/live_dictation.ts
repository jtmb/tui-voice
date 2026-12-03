// Live dictation painting shared by the Desktop window. The plugin owns the
// dictated suffix only while the draft still equals what it last wrote. When the
// user types, deletes, or sends, that text becomes theirs: the live region is
// re-anchored to the current draft, words already shown are not repeated, and
// only new speech is painted after it. The final transcript delivers the same
// unseen suffix once, so deleted or corrected text never comes back.

export function joinDictation(base: string, value: string) {
  if (!value) return base
  if (!base) return value
  return base + (/\s$/.test(base) ? "" : " ") + value
}

// Pre-refinement vocabulary for Live admission and positively recognized
// manual sound labels. The structural manual gate does not depend on it.
const NON_SPEECH = [
  "blank audio",
  "silence",
  "inaudible",
  "unintelligible",
  "noise",
  "background noise",
  "static",
  "sound",
  "crosstalk",
  "overlapping speech",
  "speaking foreign language",
  "foreign language",
  "applause",
  "laughter",
  "laughs",
  "laughing",
  "ringtone",
  "ringing",
  "phone ringing",
  "beep",
  "beeps",
  "beeping",
  "keyboard clicking",
  "keyboard clicks",
  "keyboard typing",
  "keyboard tapping",
  "keyboard noise",
  "keyboard sounds",
  "keys clicking",
  "key clicking",
  "key presses",
  "key taps",
  "typing",
  "typewriter clicking",
  "typewriter typing",
  "mouse clicking",
  "mouse clicks",
  "mouse click",
  "button clicks",
  "button clicking",
  "button press",
  "button presses",
  "clicking",
  "muffled speech",
  "muffled talking",
  "muffled voices",
  "muffled voice",
  "muffled audio",
]

const BRACKET_MARKERS = new Set([...NON_SPEECH, "music", "music playing"])
const PAREN_MARKERS = new Set([...NON_SPEECH, "music playing"])

// Owner instruction 2026-11-26: "none of these should ever show up." A closed
// vocabulary can never keep up with what Whisper invents ("(gunshots)",
// "(dramatic music)", "(tense music)"), so the test is structural instead of
// lexical: a complete bracket or parenthesis whose contents have no clause
// word, no sentence punctuation and at most six words is an annotation. That
// accepts some over-removal of a dictated aside such as "(version two)".
// Speech-shaped asides still survive because
// they carry a clause word: "(see the note)", "(the music)", "(we were
// talking)", "(he's joking)".
const MAX_MARKER_WORDS = 6

// Keep the pre-refinement Live clause and number guards unchanged.
const LIVE_CLAUSE_WORDS = new Set([
  "i", "we", "you", "he", "she", "they", "it", "me", "him", "us", "them",
  "my", "your", "his", "her", "its", "our", "their", "mine", "yours",
  "the", "a", "an", "this", "that", "these", "those", "what", "which", "who",
  "whom", "whose", "when", "where", "why", "how", "there", "here",
  "is", "am", "are", "was", "were", "be", "been", "being",
  "do", "does", "did", "done", "have", "has", "had",
  "will", "would", "can", "could", "should", "shall", "may", "might", "must",
  "to", "of", "in", "on", "at", "for", "with", "from", "by", "about", "into",
  "over", "under", "off", "out", "up", "down", "through", "between",
  "and", "or", "but", "if", "so", "because", "as", "than", "then", "while",
  "not", "no", "yes", "just", "still", "also", "only", "very", "too",
  "some", "any", "all", "more", "most", "much", "many", "few", "little",
  "keep", "keeps", "kept", "start", "starts", "stop", "stops", "listen",
  "play", "plays", "turn", "turns", "put", "take", "get", "go", "going",
  "went", "come", "came", "look", "hear", "heard", "say", "said", "tell",
  "told", "want", "need", "like", "make", "made", "give", "gave", "let",
])

const CLAUSE_WORDS = new Set([
  ...LIVE_CLAUSE_WORDS,
  "behind", "outside", "inside", "near", "above", "below", "across", "along",
  "around", "before", "after", "during", "since", "until", "within", "without",
  "against", "beside", "among", "toward", "towards", "upon", "except",
  "both", "each", "every", "either", "neither", "another", "other", "such",
  "nor", "yet", "although", "though", "unless", "whether", "once",
  "see", "saw", "seen", "know", "knew", "think", "thought", "feel", "felt",
  "find", "found", "help", "try", "tried", "use", "used", "call", "called",
  "check", "checked", "wait", "waiting", "remember", "forget", "show", "send",
])

const NEGATIVE_AUXILIARY = /^(?:is|are|was|were|do|does|did|has|have|had|ca|could|wo|would|should|sha|must|need|might|ai)n['’]t$/

function annotationWords(text: string) {
  return text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{M}\p{N}]+)*/gu) ?? []
}

function clauseWord(word: string) {
  return CLAUSE_WORDS.has(word.replace(/['’].*$/, "")) || NEGATIVE_AUXILIARY.test(word)
}

function writtenCodeLeaf(inner: string, bracket: boolean, callee: string, beforeCallee: string) {
  if (!inner.trim() || /^[ \t]*[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+[ \t]*$/.test(inner)) return true
  if (bracket) return /^[ \t]*\d+[ \t]*$/.test(inner)
  // Preserve compact algebraic notation (f(x)), not any word followed by
  // another word in parentheses (wait(clankings)).
  return /[A-Za-z_$]/.test(callee) && !/[\w$]/.test(beforeCallee) && /^[ \t]*[A-Za-z][ \t]*$/.test(inner)
}

function stripManualAnnotations(text: string, partial: boolean, removed: string) {
  const totals = {words: 0, clauses: 0, punctuation: 0, prose: 0, delimiters: 0, code: 0}
  type Frame = typeof totals & {start: number}
  const open: Frame[] = []
  const intervals = new Map<number, {end: number; opaque: boolean}>()
  const tokens = [...text.matchAll(/`+|[\[\]()]|[^`[\]()]+/g)]
  // Resolve equally long backtick runs once so deep nesting and unmatched
  // ticks stay linear. Non-code spans are not made opaque by punctuation.
  const ticks = new Map<number, number>()
  const nextTick = new Map<number, number>()
  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index][0]
    if (token[0] !== "`") continue
    const next = nextTick.get(token.length)
    if (next !== undefined) ticks.set(index, next)
    nextTick.set(token.length, index)
  }
  function classify(frame: Frame, end: number) {
    const callee = text[frame.start - 1] ?? ""
    const bracket = text[frame.start] === "["
    const leaf = totals.delimiters === frame.delimiters
    const inner = leaf ? text.slice(frame.start + 1, end) : ""
    const width = totals.words - frame.words
    // Attachment alone is not code evidence: Whisper also glues annotations
    // to prose. Only confirmed code children can establish a nested call.
    // Standalone arithmetic requires explicit infix syntax.
    if (leaf && width === 2 && /^\s*[\w$]+\s*(?:[+*/%=]|\s-\s)\s*[\w$]+\s*$/.test(inner)) return "code"
    if (/[\w$]/.test(callee) && totals.prose === frame.prose &&
      (leaf ? writtenCodeLeaf(inner, bracket, callee, text[frame.start - 2] ?? "") : totals.code !== frame.code))
      return "code"
    if (totals.code !== frame.code || totals.punctuation !== frame.punctuation ||
      !width || width > MAX_MARKER_WORDS) return
    if (totals.clauses === frame.clauses ||
      (leaf && knownMarkerText(inner, bracket ? BRACKET_MARKERS : PAREN_MARKERS, true))) return "marker"
  }
  for (let index = 0; index < tokens.length; index++) {
    const [token] = tokens[index]
    const start = tokens[index].index
    if (token[0] === "`") {
      const close = ticks.get(index)
      if (close !== undefined) {
        intervals.set(start, {end: tokens[close].index + token.length, opaque: true})
        totals.code++
        index = close
      } else totals.prose++
    } else if (token === "(" || token === "[") {
      totals.delimiters++
      open.push({...totals, start})
    } else if (token === ")" || token === "]") {
      const frame = open.pop()
      if (frame && text[frame.start] === (token === ")" ? "(" : "[")) {
        const kind = classify(frame, start)
        if (kind) intervals.set(frame.start, {end: start + 1, opaque: kind === "code"})
        if (kind === "code") totals.code++
        else totals.prose++ // do not use an attached identifier to shield non-code children
      } else open.length = 0 // previously completed groups remain valid
      totals.delimiters++
    } else if (open.length) {
      for (const word of annotationWords(token)) {
        totals.words++
        if (clauseWord(word)) totals.clauses++
      }
      if (/[.!?…。！？]/u.test(token)) totals.punctuation++
      if (/[^A-Za-z0-9_$.,+\-*/%=&|:<>!?~ \t]/.test(token) || /[\w$]\s+[\w$]/.test(token)) totals.prose++
    }
  }
  if (partial) {
    for (const frame of open) {
      const kind = classify(frame, text.length)
      if (kind) {
        intervals.set(frame.start, {end: text.length, opaque: kind === "code"})
        break
      }
    }
  }
  // Only confirmed code or a removed group suppresses its children. All
  // other groups are scanned through, even if their outer words survive.
  const chunks: string[] = []
  let written = 0
  for (let index = 0; index < text.length; index++) {
    const interval = intervals.get(index)
    if (!interval) continue
    if (!interval.opaque) {
      chunks.push(text.slice(written, index), removed)
      written = interval.end
    }
    index = interval.end - 1
  }
  return chunks.join("") + text.slice(written)
}

// W12's classifier uses the same cleaner to decide both what can be sent
// and which unknown annotations must be restored unsent. Preserve the
// pre-W2-refinement lexical behavior on that path (not just for single words).
const LIVE_NUMBERS = new Set("one two three four five six seven eight nine ten eleven twelve hundred thousand".split(" "))
// The pre-refinement manual-only singleton set also recognized each side of
// "(coughing and sniffing)". Live deliberately does not use it.
const MANUAL_LONE_EVENTS = new Set((
  "whooshing rustling chirping barking meowing buzzing humming crackling rumbling thumping hissing whirring " +
  "splashing dripping squeaking creaking knocking clattering rattling giggling snoring yawning coughing sniffing sighing groaning"
).split(" "))
const LIVE_SOUND_TAILS = new Set((
  "sound sounds noise noises music chatter chattering chirping chirps chirp tweeting singing murmuring murmur murmurs " +
  "barking barks meowing buzzing humming hum whooshing whoosh rustling footsteps breathing sighs sighing coughing coughs cough " +
  "sniffing sniffles clapping cheering cheers whistling squeaking squeaks rumbling crackling thudding thuds banging bangs " +
  "thumping scratching giggling giggles snoring yawning yawns gasps gasping groaning groans sniffs clicking clicks click typing " +
  "tapping taps knocking knocks beeping beeps ringing rings laughing laughter laughs static silence playing blowing howling " +
  "roaring dripping splashing pouring slamming creaking honking revving wailing sirens siren chiming chimes rattling clattering " +
  "clinking vibrating whirring hissing sizzling screaming shouting yelling talking chatting whispering mumbling speaking " +
  "applause inaudible unintelligible crosstalk wind rain thunder traffic birdsong"
).split(" "))
const LIVE_AMBIGUOUS_TAILS = new Set((
  "music playing speaking talking chatting whispering breathing footsteps rain wind thunder traffic siren sirens singing " +
  "applause static silence"
).split(" "))
const LIVE_SOUND_SOURCES = new Set((
  "bird birds dog dogs cat cats puppy animal animals crowd people person man men woman women child children kids kid baby " +
  "audience students neighbors neighbours someone somebody everyone everybody voice voices phone door car cars engine machine " +
  "fan computer keyboard mouse alarm tv television radio clock bell siren sirens traffic rain wind storm water steps someone's " +
  "background distant muffled faint loud soft slight heavy"
).split(" "))

function knownMarkerText(inner: string, markers: Set<string>, manual = false) {
  const separator = manual ? /[,;]\s*\band\b|[,;&]|\band\b/gi : /[,;&]|\band\b/gi
  const parts = inner.split(separator).map(normalizeMarkerPart)
  if (manual && parts.some(part => !part)) return false
  const candidates = parts.filter(Boolean)
  return candidates.length > 0 && candidates.every(part => {
    const phrase = part.replace(/^(?:a|an|the) /, "")
    if (manual && (annotationWords(phrase).some(clauseWord) || (phrase !== part && phrase === "music"))) return false
    if (markers.has(part)) return true
    if (/\d/.test(part)) return false
    if (markers.has(phrase) || (manual && MANUAL_LONE_EVENTS.has(phrase))) return true
    const words = phrase.split(" ")
    if (words.length < 2 || words.length > 4 || words.some(word => {
      const bare = word.replace(/['’].*$/, "")
      return LIVE_CLAUSE_WORDS.has(bare) || LIVE_NUMBERS.has(bare)
    })) return false
    const tail = words[words.length - 1]
    return LIVE_SOUND_TAILS.has(tail) && (!LIVE_AMBIGUOUS_TAILS.has(tail) || LIVE_SOUND_SOURCES.has(words[0]))
  })
}

function normalizeMarkerPart(part: string) {
  const normalized = part.toLowerCase().replace(/[_\s]+/g, " ")
  // Find the first and last alphanumeric runs with one forward scan. A
  // trailing-edge regex can retry at every character of a long interior run.
  let start = -1
  let end = 0
  for (const match of normalized.matchAll(/[\p{L}\p{N}]+/gu)) {
    if (start === -1) start = match.index
    end = match.index + match[0].length
  }
  return start === -1 ? "" : normalized.slice(start, end)
}

export interface CleanOptions {
  /**
   * Streaming hypothesis, not a final utterance. When true, an annotation still
   * being decoded at the very end is hidden. The default is final-safe: a
   * complete final such as "I said (back" keeps its words.
   */
  partial?: boolean
  /**
   * Use Live Conversation's pre-refinement marker detection for W12. Unknown
   * annotations such as "(whooshing)" remain available as unsent words.
   * Manual dictation leaves this off.
   */
  preserveLoneAnnotations?: boolean
}

/** Normalize recognized text for the native editor without classifying it. */
export function normalizeTranscript(text: string) {
  // Control bytes can submit a prompt or corrupt a mention. This also turns
  // the marker-removal sentinel into a space when used after filtering.
  return String(text ?? "").replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim()
}

/** Group contiguous separators once; each adjacent whitespace span is read at most twice. */
function stripMarkerSeparators(text: string, gone: string, manual: boolean) {
  if (!text.includes(gone)) return text
  return text.replace(/[\\|]+/g, (run: string, start: number) => {
    const end = start + run.length
    if (manual && (
      run === "||" || run === "\\\\" || run === "\\|" ||
      (run.endsWith("\\") && end < text.length && /[^\s\u0000]/.test(text[end]))
    )) return run
    let left = start - 1
    let right = end
    while (left >= 0 && /\s/.test(text[left])) left--
    while (right < text.length && /\s/.test(text[right])) right++
    return text[left] === gone || text[right] === gone ? gone : run
  })
}

function stripMarkerPunctuationSpace(text: string, gone: string) {
  if (!text.includes(gone)) return text
  return text.replace(/[\s\u0000]+/g, (run: string, start: number) => {
    if (!run.includes(gone)) return run
    const before = start ? text[start - 1] : ""
    const after = text[start + run.length] ?? ""
    if (/[(\[]/.test(before) || /[\])!?,.:;……。！？]/u.test(after)) return ""
    // At other punctuation (e.g. an em dash), keep existing spacing but
    // don't invent a space when only glued removals stood in between.
    return !/\s/.test(run) && /\p{P}/u.test(after) && !/[\p{Ps}\p{Pi}]/u.test(after) ? "" : run
  })
}

/** Drop transcription-only non-speech annotations and control bytes before anything reaches the draft. */
export function cleanTranscript(text: string, options: CleanOptions = {}) {
  // A removed annotation becomes this sentinel until the separator pass, so a
  // `\` or `|` is only dropped when it sat next to a removal. Ordinary text such
  // as "true || false" keeps its separators. The control-byte strip below would
  // also delete any sentinel that somehow survived.
  const GONE = "\u0000"
  const live = options.preserveLoneAnnotations === true
  // Clear pre-existing NULs so only our own sentinel can eat adjacent separators.
  const raw = String(text ?? "").replace(/\u0000/g, " ")
  const cleaned = live
    ? raw.replace(/\[([^\][()]*)\]|\(([^\][()]*)\)/g, (match, bracket, paren) =>
        knownMarkerText(bracket ?? paren, bracket !== undefined ? BRACKET_MARKERS : PAREN_MARKERS) ? GONE : match)
    // Only streaming hypotheses may hide an unfinished trailing group.
    : stripManualAnnotations(raw, options.partial === true, GONE)
  // A stray separator Whisper left next to a removed annotation, as in
  // "(birds chirping)\ (crowd murmuring)". Only a separator next to a removal is
  // dropped, so "true || false" keeps its separators.
  const joined = stripMarkerSeparators(cleaned, GONE, !live)
  // Preserve empty code delimiters in manual dictation. Live retains its
  // previous cleanup of empty groups for admission.
  return normalizeTranscript(live
    ? joined.replace(/\(\s*\)|\[\s*\]/g, " ")
    : stripMarkerPunctuationSpace(joined, GONE))
}

function words(text: string) {
  return text.split(/\s+/).filter(Boolean)
}

function bare(word: string) {
  return word.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "").toLowerCase()
}

/** Whether the draft already ends with these exact words (punctuation-insensitive). */
export function endsWithWords(text: string, suffix: string) {
  const a = words(text)
  const b = words(suffix)
  if (!b.length) return true
  if (b.length > a.length) return false
  return a.slice(-b.length).map(bare).join(" ") === b.map(bare).join(" ")
}

type Counts = Map<string, number>

function countWords(counts: Counts, text: string) {
  for (const word of words(text)) {
    const key = bare(word)
    if (!key) continue
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
}

/** The composer only for the chat that is still current. */
export function composerForSession<T>(
  sessionID: string,
  currentSessionID: string | undefined,
  composer: T | undefined,
): T | undefined {
  if (!currentSessionID || currentSessionID !== sessionID) return undefined
  return composer
}

export interface DraftComposer {
  text(): string
  setText(text: string): void
  insert(text: string): void
  focus?(): void
}

/** Land a final transcript, or retract its owned preview; false for an empty no-op. */
export function applyDictation(
  live: LiveDictation,
  composer: DraftComposer | undefined,
  text: string,
): boolean {
  if (!composer) return false
  const hasSpeech = cleanTranscript(text) !== ""
  const current = composer.text()
  const result = live.finish(current, text)
  if (result.action === "replace") {
    if (result.text.startsWith(current)) composer.insert(result.text.slice(current.length))
    else composer.setText(result.text)
  }
  else if (result.action === "append")
    composer.insert((current && !/\s$/.test(current) ? " " : "") + result.text)
  live.reset()
  if (hasSpeech && result.action !== "drop") composer.focus?.()
  return hasSpeech || result.action !== "drop"
}

export type Finish =
  /** Replace the draft with this text. */
  | { action: "replace"; text: string }
  /** Append this text to what the user has in the draft. */
  | { action: "append"; text: string }
  /** Leave the draft alone: nothing new, or the text is already there. */
  | { action: "drop" }

/** An unchanged draft or one unique, whitespace-delimited suffix after typed text. */
export function ownedSuffixStart(current: string, previous: string) {
  if (!previous || !current.endsWith(previous)) return -1
  const start = current.length - previous.length
  if (start === 0) return start
  return /\s/.test(current[start - 1]) && current.indexOf(previous) === start ? start : -1
}

export class LiveDictation {
  private base = ""
  private written = ""
  // Words handed over to the user at each edit, by identity and multiplicity.
  // Sealed phrases are a stable prefix, but Whisper revises the open phrase: a
  // deleted word can be decoded again later in a different position. A plain
  // word-count `skip` lets that moved word look new and reappear. Comparing the
  // cumulative transcript with this multiset removes resurrected words without
  // dropping a genuinely repeated word (two "seven"s still count as two).
  // Residual limit: if a shown word is revised away and later genuinely spoken
  // again in the same turn, the stale ban can suppress that new occurrence. This
  // errs toward never resurrecting deleted text; fixing it properly needs stable
  // ASR word IDs, which the local decoder does not expose.
  private banned: Counts = new Map()

  start(base: string) {
    this.base = base
    this.written = ""
    this.banned = new Map()
  }

  reset() {
    this.base = ""
    this.written = ""
    this.banned = new Map()
  }

  /** Stage a hypothesis when the editor may refuse the edit. */
  fork() {
    const copy = new LiveDictation()
    copy.base = this.base
    copy.written = this.written
    copy.banned = new Map(this.banned)
    return copy
  }

  /** Transcript words the user has not already been given as their own text. */
  private visible(text: string) {
    const remaining = new Map(this.banned)
    const fresh: string[] = []
    for (const word of words(text)) {
      const key = bare(word)
      const used = remaining.get(key) ?? 0
      if (used > 0) remaining.set(key, used - 1)
      else if (key) fresh.push(word)
    }
    return fresh.join(" ")
  }

  /**
   * The user edited or sent: keep what is in the box as the new anchor and treat
   * every transcript word shown so far as theirs, so nothing is reinserted.
   */
  private takeOver(current: string) {
    countWords(this.banned, this.written)
    this.base = current
    this.written = ""
  }

  /** Re-anchor around whatever the user did without discarding their text. */
  private reconcile(current: string) {
    const owned = this.base + this.written
    if (current === owned) return
    if (!owned) return this.takeOver(current)
    const at = ownedSuffixStart(current, owned)
    // An edit or an ambiguous match hands over the existing words.
    if (at < 0) return this.takeOver(current)
    this.base = current.slice(0, at + this.base.length)
  }

  /** The new draft text for a partial hypothesis, or undefined to leave it. */
  partial(current: string, text: string) {
    return this.partialEdit(current, text)?.full
  }

  /**
   * The next draft for a partial. `append` is set when the change is purely
   * additive, so the caller can `composer.insert(append)` and keep mention chips
   * and the user's caret. `insert` places the new words at the user's cursor,
   * not necessarily at the end of the draft. A revision of the open phrase still
   * needs `setText`: the installed host has no range-replace or caret-selection
   * API, only `insert` (at the user's cursor) and `setText` (replaces mentions,
   * caret to end). LIVE CHECK: with a typed prefix, a mention chip, an attachment
   * and a mid-region caret, growing speech must leave all three intact; any
   * phrase correction that falls back to `setText` is the documented host limit.
   */
  partialEdit(current: string, text: string): { full: string; append?: string } | undefined {
    // A hypothesis: hide an annotation that is still being decoded.
    const value = cleanTranscript(text, { partial: true })
    if (!value) return undefined
    this.reconcile(current)
    const visible = this.visible(value)
    if (!visible) return undefined
    const next = joinDictation(this.base, visible)
    this.written = next.slice(this.base.length)
    if (next === current) return undefined
    if (!current) return { full: next, append: next }
    // Pure suffix growth: insert() adds only the new words, preserving mentions.
    if (next.startsWith(current)) return { full: next, append: next.slice(current.length) }
    // Open phrase was revised: the host offers no range replacement.
    return { full: next }
  }

  /** What to do with the final transcript in the draft that is current now. */
  finish(current: string, text: string): Finish {
    const value = cleanTranscript(text)
    if (!value) {
      // A nonempty marker-only final is a correction, unlike a missing
      // final. Retract only the suffix this turn still owns.
      if (!this.written || !normalizeTranscript(text)) return { action: "drop" }
      this.reconcile(current)
      return this.written ? { action: "replace", text: this.base } : { action: "drop" }
    }
    this.reconcile(current)
    const visible = this.visible(value)
    // Everything was already shown, typed, or deleted: do not resurrect it.
    if (!visible) return { action: "drop" }
    if (this.base === current) {
      // A new word is new even when the same word appears earlier in the draft.
      if (endsWithWords(current, visible)) return { action: "drop" }
      return { action: "append", text: visible }
    }
    const target = joinDictation(this.base, visible)
    if (target === current) return { action: "drop" }
    return { action: "replace", text: target }
  }
}
