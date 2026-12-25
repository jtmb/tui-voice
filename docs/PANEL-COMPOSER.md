# Desktop dictation into the original chat

The native Desktop build has one editor: the existing chat composer.
There is no separate Voice panel. Only the final recognized words from
an authenticated manual turn are appended to the native message box.
The window reads the current composer text after recognition, not a
snapshot taken when recording started. It does not send or steer.

The Desktop API only edits the active composer. Check the routed local
server, session ID and directory at start and again at delivery. Do not
write a different chat, a hidden composer or one with ongoing input-method
composition. Keep finished words in window memory, grouped by original
chat. A route change wakes delivery. While that chat is selected but its
composer is inactive or composing, recheck in 300 ms. Read the latest
draft only when delivering, append pending turns in order and remove
them after requesting the edit. Window disposal clears pending words.
No audio is kept in this queue. A completed Finish request may return
after a chat switch. It still belongs to the original chat. Only an
explicit Live conversation can keep listening across local tabs; see
[Desktop controls](DESKTOP-CONTROLS.md).

`Composer.SetText` schedules an edit without acknowledgement. Desktop
2.6.3 can suppress it while Settings is open even if `Composer.Active`
is true. Check `Composer.Delivery()` before writing: it returns no mode
behind Settings. Keep the words pending until the mode returns. This
does not make the check and the host's deferred edit atomic.

When the host provides selection APIs, read the current selection just
before writing. Restore a selection or a caret inside the old draft
using the host's UTF-16 offsets. A caret at the end follows the appended
words. [Native caret checks](planning/evidence/rust-pwa/caret-review.md)
cover an emoji, an interior caret, a range and an end caret.
