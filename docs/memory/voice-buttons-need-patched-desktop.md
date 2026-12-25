---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-buttons-need-patched-desktop","title":"Composer buttons need a patched Desktop","kind":"tested-lesson","updated":"2026-12-21","verified":"2026-12-21","tags":["voice","desktop","install","patch","defect"],"sources":["docs/NATIVE-INSTALL.md","tools/build_desktop.ps1","tools/install_desktop_build.ps1","tools/check_desktop_policy.py","native/desktop-composer.patch","docs/CURRENT-WORK.md"],"origin":"tested-lesson","claims":[{"id":"composer-buttons-are-native-patches","type":"tested-lesson","status":"active","scope":"OpenCode Desktop message-box microphone and Live buttons","evidence":["docs/NATIVE-INSTALL.md","tools/build_desktop.ps1","native/desktop-composer.patch","docs/CURRENT-WORK.md"]},{"id":"installer-swaps-two-files-and-rolls-back","type":"tested-lesson","status":"active","scope":"Windows Desktop install and restore","evidence":["tools/install_desktop_build.ps1","docs/NATIVE-INSTALL.md"]},{"id":"waveform-lives-in-the-submit-region","type":"tested-lesson","status":"active","scope":"Composer rendering","evidence":["native/desktop-composer.patch","tools/check_desktop_policy.py"]},{"id":"close-real-windows-only","type":"tested-lesson","status":"active","scope":"Closing Desktop during a file swap","evidence":["tools/install_desktop_build.ps1"]},{"id":"keep-the-voice-design","type":"decision","status":"active","scope":"Voice UI design","evidence":["docs/CURRENT-WORK.md"]}]}
---

# The message-box microphone and Live buttons need a patched Desktop

The microphone and blue Live buttons in the message box come from OpenCode's own source, patched by `native/desktop-composer.patch`, `native/desktop-return.patch` and `native/desktop-reply.patch`, because OpenCode has no plugin way to add them. Until 2026-12-21 they existed only in disposable 2.6.4 test builds, so a stock or updated app lacks them. The patches fit Desktop 2.6.6 (`bd15a6c2`).

`tools/build_desktop.ps1` builds the installed version. `tools/install_desktop_build.ps1` (`-Status`, `-Install`, `-Restore`) swaps only `opencode-desktop.exe` and `opencode-desktop.dll`, keeps a signed stock backup in `%LOCALAPPDATA%\tui-voice\desktop-stock`, and rolls back if the app does not start. An OpenCode update puts the stock files back: rebuild and reinstall.

The waveform is chosen inside the retained submit button region (`build_submit_button`) because typing re-renders that region, not the toolbar.

Closing the app taught two things. `MainWindowHandle` can be the hidden "Rune Event Target" helper window, so close only real titled windows and never force one that will not close. With all windows closed the app stays in the tray and is then ended. Chats run in a separate `opencode-cli` service and survive the swap.

Owner decision: the existing Voice design stays; do not redesign it.
