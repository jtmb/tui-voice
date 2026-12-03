// Desktop 2.3.x exposes Composer only after a session is mounted. Its New
// Session surface uses the same native contenteditable, inside this draft slot.
// Restrict this adapter to exactly one visible draft editor; never fall back to
// a generic textbox, a private state object, or a programmatic form submit.
// The installed host sets dir="auto" only in prompt mode (shell uses "ltr").
const draftEditor = '[data-slot="new-session-composer"] [data-component="composer-editor"][role="textbox"][contenteditable="true"][dir="auto"]'

export function desktopDraftEditor(doc: Document): HTMLElement | undefined {
  const candidates = Array.from(doc.querySelectorAll<HTMLElement>(draftEditor)).filter(editor =>
    editor.isConnected && editor.getClientRects().length > 0 &&
    !editor.closest('[hidden], [inert], [aria-hidden="true"]') &&
    doc.defaultView?.getComputedStyle(editor).visibility === "visible",
  )
  return candidates.length === 1 ? candidates[0] : undefined
}

/** Change only the owned suffix, using the native input/undo path. */
export function replaceDesktopDraftSuffix(editor: HTMLElement, current: string, next: string): boolean {
  if (current === next) return true
  const doc = editor.ownerDocument
  if (desktopDraftEditor(doc) !== editor || editor.textContent !== current) return false
  const selection = doc.getSelection()
  if (!selection || typeof doc.execCommand !== "function") return false

  let keep = 0
  while (keep < current.length && keep < next.length && current[keep] === next[keep]) keep++
  if (keep > 0 && /[\uD800-\uDBFF]/.test(current[keep - 1]) && /[\uDC00-\uDFFF]/.test(current[keep] ?? "")) keep--
  const suffix = doc.createRange()
  suffix.selectNodeContents(editor)
  if (keep === current.length) {
    suffix.collapse(false)
  } else {
    const nodes = doc.createTreeWalker(editor, 4) // SHOW_TEXT
    let remaining = keep
    let node: Node | null
    while ((node = nodes.nextNode())) {
      const size = node.nodeValue?.length ?? 0
      if (remaining < size) {
        suffix.setStart(node, remaining)
        break
      }
      remaining -= size
    }
    if (!node || Array.from(editor.querySelectorAll('[contenteditable="false"]')).some(chip => suffix.intersectsNode(chip))) {
      return false
    }
  }

  const previous = doc.activeElement as HTMLElement | null
  const saved = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined
  const preserveCaret = !!saved && (previous !== editor ||
    !saved.collapsed || !editor.contains(saved.endContainer) ||
    (() => {
      const tail = doc.createRange()
      tail.selectNodeContents(editor)
      tail.setStart(saved.endContainer, saved.endOffset)
      return tail.toString().length !== 0
    })())
  try {
    editor.focus({preventScroll: true})
    if (doc.activeElement !== editor || desktopDraftEditor(doc) !== editor || editor.textContent !== current) return false
    selection.removeAllRanges()
    selection.addRange(suffix)
    const value = next.slice(keep)
    doc.execCommand(value ? "insertText" : "delete", false, value)
    return editor.textContent === next
  } catch {
    return false
  } finally {
    if (previous && previous !== editor && previous.isConnected) previous.focus?.({preventScroll: true})
    if (preserveCaret && saved?.startContainer.isConnected && saved.endContainer.isConnected) {
      selection.removeAllRanges()
      selection.addRange(saved)
    }
  }
}
