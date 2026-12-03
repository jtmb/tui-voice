"""Owned local Kokoro voices used by the tui-voice read-aloud worker.

The catalog lives in voice-catalog.json beside this module: every one of the
54 voices in Kokoro v1.0's voices-v1.0.bin, plus local blends that average two
of those voices' style vectors. Blends are labeled as such; they are not
official Kokoro voices. Nothing here downloads anything.

PRESETS maps a stable id to {name, description, lang, speed} and either
`model` (one Kokoro voice) or `mix` (the Kokoro voices a blend averages).
Saved ids from earlier releases (heart, velvet, english, portuguese, ...) keep
their meaning.
"""

import json
from pathlib import Path

LANGUAGES = {
    "en-us": "American English",
    "en-gb": "British English",
    "es": "Spanish",
    "fr-fr": "French",
    "hi": "Hindi",
    "it": "Italian",
    "ja": "Japanese",
    "pt-br": "Brazilian Portuguese",
    "cmn": "Mandarin Chinese",
}

CATALOG = Path(__file__).resolve().with_name("voice-catalog.json")


def _gender(model):
    # Kokoro voice ids are <language><f|m>_<name>.
    return {"f": "female", "m": "male"}.get(model[1:2], "voice")


def _load():
    entries = json.loads(CATALOG.read_text(encoding="utf-8"))
    presets = {}
    for entry in entries:
        identifier = entry["id"]
        if identifier in presets:
            raise ValueError(f"Duplicate voice id {identifier}")
        lang = entry["lang"]
        language = LANGUAGES.get(lang, lang)
        preset = {
            "name": entry["name"],
            "lang": lang,
            "language": language,
            "speed": float(entry.get("speed", 1.0)),
        }
        if "mix" in entry:
            mix = list(entry["mix"])
            if len(mix) < 2 or any(not isinstance(m, str) for m in mix):
                raise ValueError(f"Blend {identifier} needs two or more voices")
            preset["mix"] = mix
            preset["kind"] = "blend"
            preset["description"] = f"{language} · local blend of {' and '.join(mix)}"
        else:
            preset["model"] = entry["model"]
            preset["kind"] = "kokoro"
            preset["description"] = (
                f"{language} {_gender(entry['model'])} · Kokoro {entry['model']}"
            )
        presets[identifier] = preset
    return presets


PRESETS = _load()


def style(kokoro, preset):
    """The `voice` argument for Kokoro.create: a voice name or a blended style."""
    if "mix" not in preset:
        return preset["model"]
    import numpy as np

    styles = [
        np.asarray(kokoro.get_voice_style(name), dtype=np.float32)
        for name in preset["mix"]
    ]
    return np.mean(np.stack(styles), axis=0).astype(np.float32)
