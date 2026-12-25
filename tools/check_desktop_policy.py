"""Exercise Rust fragments from the proposed patches without building or editing Desktop."""

from pathlib import Path
import os
import re
import subprocess
import tempfile


def added(name):
    patch = Path(__file__).resolve().parents[1] / "native" / f"desktop-{name}.patch"
    return "\n".join(
        line[1:]
        for line in patch.read_text(encoding="utf8").splitlines()
        if line.startswith("+") and not line.startswith("+++")
    )


def main():
    toolbar = added("composer")
    # Rune uses linear RGB. Require both the circle and its white glyph
    # to clear the control contrast threshold on the Desktop composer.
    fill = re.search(
        r"const BLUE: Color = Color \{ r: ([\d.]+), g: ([\d.]+), b: ([\d.]+), a: 1\.0 \}",
        toolbar,
    )
    if not fill:
        raise RuntimeError("Cannot verify waveform fill")
    red, green, blue = map(float, fill.groups())
    luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue
    dark = ((36 / 255 + 0.055) / 1.055) ** 2.4
    ratios = ((luminance + 0.05) / (dark + 0.05), 1.05 / (luminance + 0.05))
    if min(ratios) < 3:
        raise RuntimeError(f"Waveform contrast below 3:1: {ratios}")
    print("Waveform contrast against dark and white:", *ratios)
    focus = added("return")
    arm = focus[focus.index("WindowAction::Focus") :]
    # The phases, how they are read from the plugin's hidden commands, and the
    # room a call takes, exactly as the patch adds them.
    voice = (
        toolbar[toolbar.index("const ROOM: f32") : toolbar.index("    pub(super) fn mic(")]
        .replace("pub(in crate::shell::view) ", "pub ")
        .replace("pub(super) ", "pub ")
        .replace("    fn ", "    pub fn ")
        .replace("    muted: bool,", "    pub muted: bool,")
        + "}\n"
    )
    clearance = toolbar.split("let voice_room = ", 1)[1].split(";", 1)[0]
    if 'key("voice-live-space").w_full().h(voice_room)' not in toolbar:
        raise RuntimeError("The dock must open exactly the room of the call")
    if "-super::super::composer::voice::room(s)" not in toolbar:
        raise RuntimeError("The tabs must move back down by the room of the call")
    anchor = toolbar[toolbar.index('if plugin_id == "tui-voice"') :].split(
        "    slot_with_orders", 1
    )[0]
    reserve = float(
        re.search(r"const ROOM: f32 = ([\d.]+);", toolbar).group(1)
    )
    if reserve < 79.2 + 14 + 20 + 36:
        raise RuntimeError("Live space must cover disc, gap, status and Return")
    defer_location = (
        toolbar.split("let cycle = crate::keymap::Bind::LocationCycle;", 1)[1]
        .split("{", 1)[0]
        .strip()
        .removeprefix("if ")
    )
    placement = toolbar[
        toolbar.index("    if !shell && !ready && !stop") : toolbar.index(
            "                let mut trailing_items"
        )
    ]
    source = (
        r"""
use std::{rc::Rc,cell::Cell};
enum WindowAction { Focus { id:String } }
struct Phase(bool);
impl Phase { fn is_focused(&self)->bool { self.0 } }
struct Entry { withdrawn:bool, phase:Phase }
struct Plugins(bool);
impl Plugins { fn half(&self,_:&str)->Option<()> { self.0.then_some(()) } }
struct Window { id:String }
struct Handle(Rc<Cell<usize>>);
impl Clone for Handle { fn clone(&self)->Self { Self(self.0.clone()) } }
impl Handle { fn focus(&self) { self.0.set(self.0.get()+1) } }
struct Open { id:String, app:Handle }
thread_local! { static OPEN:std::cell::RefCell<Vec<Open>> = Default::default(); }
struct App { plugins:Plugins, entry:Entry, window:Window }
impl App {
    fn app_handle(&self)->Option<Handle> {
        // Desktop 2.6.6 workspace/windows/adapter.rs, app_handle_any.
        let id = &self.window.id;
        OPEN.with(|o| o.borrow().iter().find(|w| &w.id == id).map(|w| w.app.clone()))
    }
}
fn entry_key(p:&str,id:&str)->String { format!("{p}:{id}") }
fn entry_ref<'a>(app:&'a App,key:&str)->Option<&'a Entry> {
    (key=="tui-voice:voice-call").then_some(&app.entry)
}
fn dispatch(app:&mut App,plugin:&Rc<str>,action:WindowAction) {
    match action {
        ARM
        _=>{}
    }
}
#[test] fn only_own_focused_call_can_return() {
    let raised=Rc::new(Cell::new(0));
    OPEN.with(|o| o.borrow_mut().push(Open{id:"a".into(),app:Handle(raised.clone())}));
    for flags in 0..32 {
        let mut app=App { plugins:Plugins(flags&1!=0), entry:Entry {
            withdrawn:flags&2==0,phase:Phase(flags&4!=0) },window:Window{id:"a".into()} };
        let plugin=if flags&8!=0 {"tui-voice"} else {"other"};
        let id=if flags&16!=0 {"@voice-parent"} else {"other"};
        dispatch(&mut app,&Rc::from(plugin),WindowAction::Focus{id:id.into()});
        assert_eq!(raised.get(),usize::from(flags==31),"flags {flags}");
    }
}
#[test] fn return_targets_original_window_or_none() {
    let a=Rc::new(Cell::new(0));
    let b=Rc::new(Cell::new(0));
    OPEN.with(|o| *o.borrow_mut()=vec![
        Open{id:"b".into(),app:Handle(b.clone())},
        Open{id:"a".into(),app:Handle(a.clone())},
    ]);
    let activate=|id:&str| {
        let mut app=App{plugins:Plugins(true),entry:Entry{withdrawn:false,phase:Phase(true)},
            window:Window{id:id.into()}};
        dispatch(&mut app,&Rc::from("tui-voice"),WindowAction::Focus{id:"@voice-parent".into()});
    };
    activate("a");
    assert_eq!((a.get(),b.get()),(1,0));
    OPEN.with(|o| o.borrow_mut().reverse());
    activate("b");
    assert_eq!((a.get(),b.get()),(1,1));
    OPEN.with(|o| o.borrow_mut().retain(|w|w.id!="a"));
    activate("a");
    assert_eq!((a.get(),b.get()),(1,1));
}
mod voice {
    use super::Commands as App;
VOICE}
pub struct Commands(Vec<(&'static str, String)>);
fn commands(said: &[(&'static str, &str)]) -> Commands {
    Commands(["tui-voice.toolbar-mic", "tui-voice.toolbar-live"].into_iter().map(|id| (id, String::new()))
        .chain(said.iter().map(|(id, title)| (*id, title.to_string()))).collect())
}
#[test] fn every_phase_is_read_and_only_a_running_call_takes_room() {
    use voice::Phase::*;
    for (said, phase, dictating, call) in [
        ("opening", Opening, true, false), ("recording", Recording, true, false),
        ("writing", Writing, true, false), ("starting", Starting, false, false),
        ("listening", Listening, false, true), ("listening muted", Listening, false, true),
        ("thinking", Thinking, false, true), ("speaking muted", Speaking, false, true),
        ("stopping", Stopping, false, false), ("unknown", Idle, false, false),
    ] {
        let s = commands(&[("tui-voice.toolbar-state", said)]);
        let read = voice::Voice::read(&s).unwrap();
        assert!(read.phase == phase, "{said}");
        assert_eq!((read.dictating(), read.call(), read.muted), (dictating, call, said.ends_with("muted")));
        for missing in [false, true] {
            assert_eq!(room(&s, missing) > 0.0, call && !missing);
        }
    }
    // Without the plugin there is nothing to draw, and an older window half
    // still gets its recording and call looks.
    assert!(voice::Voice::read(&Commands(vec![])).is_none());
    assert!(voice::Voice::read(&commands(&[])).unwrap().phase == Idle);
    assert!(voice::Voice::read(&commands(&[("tui-voice.toolbar-finish", "")])).unwrap().phase == Recording);
    assert!(voice::Voice::read(&commands(&[("tui-voice.toolbar-end", "")])).unwrap().phase == Listening);
    assert_eq!(room(&commands(&[("other.toolbar-end", "")]), false), 0.0);
}
fn room(s: &Commands, missing: bool) -> f32 {
    CLEARANCE
}
mod plugin_host {
    pub fn live_key_matches(live: &bool, _: (), _: ()) -> bool { *live }
    pub struct Command { pub id: &'static str, pub title: String }
    pub fn commands(s: &super::Commands, hidden: bool) -> Vec<((), Command)> {
        assert!(hidden);
        s.0.iter().map(|(id, title)| ((), Command {id, title: title.clone()})).collect()
    }
}
mod keymap {
    pub mod overrides {
        pub fn get(cycle: super::Cycle) -> Option<()> { cycle.1.then_some(()) }
    }
    #[derive(Copy,Clone)]
    pub struct Cycle(pub bool,pub bool);
    impl Cycle { pub fn matches_tx(self, _: (), _: ()) -> bool { self.0 } }
}
trait Draft {
    fn yields(&self, cycle: keymap::Cycle) -> bool;
}
impl Draft for bool {
    fn yields(&self, cycle: keymap::Cycle) -> bool {
        let (ev,tx) = ((),());
        DEFER_LOCATION
    }
}
#[test] fn only_matching_live_defers_an_unmodified_location_default() {
    for flags in 0..8 {
        let cycle = keymap::Cycle(flags&1!=0,flags&2!=0);
        assert_eq!((flags&4!=0).yields(cycle),flags==5);
    }
}
#[derive(Debug, PartialEq)]
enum Action { Start, End, Send, Stop, Disabled }
#[derive(Default,Debug,PartialEq)]
struct Layer([Option<f32>;4]);
fn el() -> Layer { Layer::default() }
impl Layer {
    fn key(self, _: String) -> Self { self }
    fn pin(self, l:Option<f32>, t:Option<f32>, r:Option<f32>, b:Option<f32>) -> Self {
        Layer([l,t,r,b])
    }
    fn child(self, _: ()) -> Self { self }
}
fn with_stack_key_parts(parts:&[&str], build:impl FnOnce(String)->Layer) -> Layer {
    build(parts.concat())
}
fn layer(plugin_id:&str, id:&str, composer:Option<[f32;4]>) -> Layer {
    let dims = [1280.0,800.0];
    let built = ();
    ANCHOR
    Layer::default()
}
#[test] fn only_voice_follows_the_composer_when_sidebar_or_draft_grows() {
    for rect in [[280.0,690.0,720.0,90.0],[400.0,690.0,720.0,90.0],[400.0,600.0,720.0,180.0]] {
        let [left,_,right,bottom] = layer("tui-voice","live-orb",Some(rect)).0;
        assert_eq!((left.unwrap()+1280.0-right.unwrap())/2.0,rect[0]+rect[2]/2.0);
        assert_eq!(800.0-bottom.unwrap()-128.0,rect[1]-14.0);
        assert_eq!(layer("other","live-orb",Some(rect)),Layer::default());
        assert_eq!(layer("tui-voice","other",Some(rect)),Layer::default());
    }
    assert_eq!(layer("tui-voice","live-orb",None),Layer::default());
    for rect in [[0.,0.,720.,90.],[0.,650.,0.,90.],[600.,650.,720.,90.],[-1.,650.,720.,90.]] {
        assert_eq!(layer("tui-voice","live-orb",Some(rect)),Layer::default());
    }
}
struct Host { busy:bool, recording:bool, active:bool }
impl Host {
    fn composer_busy(&self)->bool { self.busy }
    fn composer_dictating(&self)->bool { self.recording }
    fn composer_voice(&self, _:())->Option<((),Option<Action>)> {
        Some(((),(!self.recording).then_some(if self.active {Action::End} else {Action::Start})))
    }
}
fn submit(s:&Host, p:(), shell:bool, ready:bool, stop:bool) -> Action {
    PLACEMENT
    if stop {Action::Stop} else if ready {Action::Send} else {Action::Disabled}
}
#[test] fn waveform_never_shares_the_composer_with_send_or_stop() {
    for flags in 0..64 {
        let on=|bit:i32| flags&bit!=0;
        let (ready,stop,shell)=(on(1),on(2),on(32));
        let host=Host { busy:on(4), active:on(8), recording:on(16) };
        let expected=if stop {Action::Stop} else if ready {Action::Send}
            else if host.busy || host.recording || shell {Action::Disabled}
            else if host.active {Action::End} else {Action::Start};
        assert_eq!(submit(&host,(),shell,ready,stop),expected,"flags {flags}");
    }
}
""".replace("ARM", arm)
        .replace("VOICE}", voice + "}")
        .replace("CLEARANCE", clearance.replace("super::voice", "voice"))
        .replace("ANCHOR", anchor)
        .replace("DEFER_LOCATION", defer_location)
        .replace("PLACEMENT", placement)
    )
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    with tempfile.TemporaryDirectory(prefix="voice-policy-") as folder:
        exe = Path(folder) / ("policy.exe" if os.name == "nt" else "policy")
        subprocess.run(
            ["rustc", "--edition=2024", "--test", "-", "-o", str(exe)],
            input=source.encode(),
            cwd=folder,
            creationflags=flags,
            check=True,
        )
        result = subprocess.run(
            [str(exe)],
            cwd=folder,
            creationflags=flags,
            check=True,
            stdout=subprocess.PIPE,
            text=True,
        )
        print(result.stdout)
        if "6 passed; 0 failed" not in result.stdout:
            raise RuntimeError("Expected all six Rust policy tests to run")


if __name__ == "__main__":
    main()
