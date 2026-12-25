use leptos::prelude::*;
use serde::Deserialize;
use wasm_bindgen::prelude::*;

thread_local! {
    static LIVE: std::cell::Cell<Option<RwSignal<bool>>> = const { std::cell::Cell::new(None) };
    static PREVIEW: std::cell::Cell<Option<RwSignal<bool>>> = const { std::cell::Cell::new(None) };
    static EDITOR: std::cell::Cell<Option<(RwSignal<String>, RwSignal<String>)>> =
        const { std::cell::Cell::new(None) };
}

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_name = voiceDraftAction)]
    fn action(command: &str);
    #[wasm_bindgen(js_name = voicePreviewAction)]
    fn preview(voice: &str);
}

#[wasm_bindgen(js_name = liveAvailable)]
pub fn live_available() {
    LIVE.with(|slot| {
        if let Some(available) = slot.get() {
            available.set(true);
        }
    });
}

#[wasm_bindgen(js_name = previewAvailable)]
pub fn preview_available() {
    PREVIEW.with(|slot| {
        if let Some(available) = slot.get() {
            available.set(true);
        }
    });
}

#[wasm_bindgen(js_name = draftState)]
pub fn draft_state(phase: String, text: String) {
    EDITOR.with(|slot| {
        if let Some((draft, status)) = slot.get() {
            if phase == "idle" && !text.is_empty() {
                draft.update(|current| {
                    if !current.is_empty() && !current.ends_with(char::is_whitespace) {
                        current.push(' ');
                    }
                    current.push_str(&text);
                });
            }
            status.set(phase);
        }
    });
}

#[derive(Clone, Copy, PartialEq)]
enum Page {
    Welcome,
    Chat,
    Voices,
}

#[derive(Deserialize)]
struct Voice {
    id: String,
    name: String,
    lang: String,
}

const SEEN: &str = "tui-voice.intro.v1";
const CHOICE: &str = "tui-voice.preferred-voice.v1";

fn storage() -> Option<web_sys::Storage> {
    web_sys::window()?.local_storage().ok().flatten()
}

fn read(key: &str) -> Option<String> {
    storage()?.get_item(key).ok().flatten()
}

fn save(key: &str, value: &str) -> bool {
    storage().is_some_and(|store| store.set_item(key, value).is_ok())
}

#[wasm_bindgen(start)]
pub fn mount() {
    leptos::mount::mount_to_body(App);
}

#[component]
fn App() -> impl IntoView {
    let page = RwSignal::new(if read(SEEN).as_deref() == Some("1") {
        Page::Chat
    } else {
        Page::Welcome
    });
    let draft = RwSignal::new(String::new());
    let status = RwSignal::new(String::from("offline"));
    let available = RwSignal::new(false);
    PREVIEW.with(|slot| slot.set(Some(available)));
    let playing = move || status.get() == "preview";
    EDITOR.with(|slot| slot.set(Some((draft, status))));
    let can_live = RwSignal::new(false);
    LIVE.with(|slot| slot.set(Some(can_live)));
    let live = move || status.get() == "live";
    let busy = move || {
        matches!(
            status.get().as_str(),
            "opening" | "recording" | "finishing" | "live"
        )
    };
    let warning = RwSignal::new("");
    let catalog: Vec<Voice> =
        serde_json::from_str(include_str!("../../../stack/voice-catalog.json"))
            .expect("invalid packaged Voice catalog");
    let count = catalog.len();
    let preferred = read(CHOICE);
    let initial = catalog
        .iter()
        .position(|v| Some(&v.id) == preferred.as_ref())
        .unwrap_or(0);
    let voices = StoredValue::new(catalog);
    let selected = RwSignal::new(initial);
    let cursor = RwSignal::new(initial);
    let choose = move |_| {
        cursor.set(selected.get_untracked());
        page.set(Page::Voices);
    };
    let persist = move |key: &str, value: &str| {
        warning.set(if save(key, value) {
            ""
        } else {
            "Storage unavailable. Changes apply only until you close Voice."
        });
    };
    view! {
        <main>
            <header>
                <strong>"Voice"</strong>
                <span role="status">{move || match status.get().as_str() {
                    "opening" => "Requesting microphone",
                    "recording" => "Recording draft",
                    "live" => "Listening",
                    "finishing" => "Transcribing",
                    "idle" => "Dictation available",
                    "preview" => "Preparing or playing preview",
                    "preview-error" => "Preview unavailable. Check pairing and try again.",
                    "error" => "Dictation stopped. Check pairing and microphone access.",
                    "live-stopped" => "Live stopped. Check the chat and model before restarting.",
                    _ => "Not connected",
                }}</span>
            </header>
            <section hidden=move || page.get() != Page::Welcome>
                <div class="orb" aria-hidden="true"></div>
                <h1>"Talk with your chat"</h1>
                <ul>
                    <li>"Interrupt speech without stopping the work."</li>
                    <li>"Choose a voice from your PC’s collection."</li>
                    <li>"Keep the instructions of your selected chat."</li>
                    <li>"No call recordings are saved."</li>
                </ul>
                <p>"Your PC processes speech locally. On a phone, audio travels over an encrypted connection to your paired PC.
                    Your selected model may receive text remotely. Check important answers."</p>
                <button class="primary" on:click=move |_| {
                    persist(SEEN, "1");
                    page.set(Page::Chat);
                }>"Continue"</button>
            </section>
            <section hidden=move || page.get() != Page::Chat>
                <div class="orb" aria-hidden="true"></div>
                <h1>{move || if live() { "Live is on" } else { "Live is off" }}</h1>
                <div hidden=move || !can_live.get()>
                    <p>"Live sends finished phrases to this chat. Your model may be remote."</p>
                    <button disabled=move || busy() && !live()
                        on:click=move |_| action(if live() { "cancel" } else { "live" })>
                        {move || if live() { "End Live" } else { "Start Live" }}
                    </button>
                </div>
                <p>"Dictation adds words to your draft. It never sends a message."</p>
                <nav aria-label="Voice options">
                    <button disabled=busy on:click=choose>
                        {move || voices.with_value(|v| format!("Voice: {}", v[selected.get()].name))}
                    </button>
                    <button disabled=busy on:click=move |_| page.set(Page::Welcome)>"How it works"</button>
                </nav>
                <label for="draft">"Message"</label>
                <textarea id="draft" rows="3" placeholder="Write a message"
                    prop:value=move || draft.get()
                    on:input=move |ev| draft.set(event_target_value(&ev))></textarea>
                <p class="hint">"Draft only · not saved on this device"</p>
                <button class="primary"
                    disabled=move || live() || matches!(status.get().as_str(), "offline" | "opening" | "finishing")
                    on:click=move |_| action(if status.get_untracked() == "recording" { "finish" } else { "start" })>
                    {move || if status.get() == "recording" { "Finish dictation" } else { "Dictate" }}
                </button>
                <button hidden=move || !busy() || live() on:click=move |_| action("cancel")>"Cancel dictation"</button>
            </section>
            <section hidden=move || page.get() != Page::Voices>
                <div class="orb" aria-hidden="true"></div>
                <h1>"Choose a voice"</h1>
                <div aria-live="polite">
                    <h2>{move || voices.with_value(|v| v[cursor.get()].name.clone())}</h2>
                    <p>{move || voices.with_value(|v| {
                        let i = cursor.get();
                        format!("{} · {} of {}", v[i].lang, i + 1, count)
                    })}</p>
                </div>
                <nav aria-label="Browse voices">
                    <button disabled=playing on:click=move |_| cursor.update(|i| *i = (*i + count - 1) % count)>
                        "Previous"
                    </button>
                    <button disabled=playing on:click=move |_| cursor.update(|i| *i = (*i + 1) % count)>
                        "Next"
                    </button>
                </nav>
                <p hidden=move || available.get()>"Connect to your PC to listen to a preview. This choice is local until connected."</p>
                <button hidden=move || !available.get() on:click=move |_| {
                    voices.with_value(|v| preview(&v[cursor.get_untracked()].id));
                }>{move || if playing() { "Stop preview" } else { "Listen to preview" }}</button>
                <button disabled=playing class="primary" on:click=move |_| {
                    let index = cursor.get_untracked();
                    selected.set(index);
                    voices.with_value(|v| persist(CHOICE, &v[index].id));
                    page.set(Page::Chat);
                }>"Done"</button>
                <button disabled=playing on:click=move |_| page.set(Page::Chat)>"Cancel"</button>
            </section>
            <p role="alert">{move || warning.get()}</p>
        </main>
    }
}
