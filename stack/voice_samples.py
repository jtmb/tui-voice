"""Kokoro v1.0 inputs for the fixed, locally synthesized voice auditions."""

import json
from pathlib import Path


SAMPLES = json.loads(
    Path(__file__).with_name("voice-samples.json").read_text(encoding="utf-8")
)


def synthesis_input(text, language):
    """Use vetted phonemes only for an exact catalog sample in its own locale.

    Normal reply text still goes to the installed phonemizer. Both warm and
    cold synthesis use the same fixed samples without importing dictionaries
    or a second model in the user's runtime.
    """
    sample = SAMPLES.get(language)
    if sample and text == sample["text"] and sample.get("phonemes"):
        return sample["phonemes"], True
    return text, False
