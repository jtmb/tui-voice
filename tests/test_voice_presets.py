"""The TypeScript and Python voice lists must not drift apart."""

import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "stack"))
import voices
from voice_samples import SAMPLES, synthesis_input


class VoicePresetTests(unittest.TestCase):
    def test_every_exposed_preset_has_a_kokoro_mapping(self):
        source = (ROOT / "voices.ts").read_text(encoding="utf-8")
        self.assertIn("./stack/voice-catalog.json", source)
        entries = json.loads(voices.CATALOG.read_text(encoding="utf-8"))
        self.assertEqual(list(voices.PRESETS), [entry["id"] for entry in entries])
        for entry in entries:
            preset = voices.PRESETS[entry["id"]]
            self.assertEqual(preset["name"], entry["name"])
            self.assertEqual(preset["lang"], entry["lang"])
            key = "mix" if "mix" in entry else "model"
            self.assertEqual(preset[key], entry[key])

    def test_the_original_four_voices_remain(self):
        for identifier in ("heart", "velvet", "english", "portuguese"):
            self.assertIn(identifier, voices.PRESETS)

    def test_catalog_exposes_every_kokoro_voice_once_plus_labeled_blends(self):
        singles = [p["model"] for p in voices.PRESETS.values() if p["kind"] == "kokoro"]
        blends = [p for p in voices.PRESETS.values() if p["kind"] == "blend"]
        self.assertEqual(len(singles), 54)
        self.assertEqual(len(set(singles)), 54)
        self.assertEqual(len(blends), 10)
        for blend in blends:
            self.assertIn("local blend", blend["description"])
            self.assertTrue(set(blend["mix"]) <= set(singles))
            self.assertNotIn("model", blend)

    def test_every_language_has_a_known_label(self):
        for preset in voices.PRESETS.values():
            self.assertIn(preset["lang"], voices.LANGUAGES)

    def test_auditions_cover_catalog_and_share_the_desktop_and_tui_manifest(self):
        assert_file = (ROOT / "voices.ts").read_text(encoding="utf-8")
        self.assertIn("./stack/voice-samples.json", assert_file)
        self.assertEqual(
            set(SAMPLES), {preset["lang"] for preset in voices.PRESETS.values()}
        )
        for lang, sample in SAMPLES.items():
            with self.subTest(lang=lang):
                self.assertEqual(sample["label"], voices.LANGUAGES[lang])
                self.assertGreater(len(sample["text"]), 5)

    def test_only_the_matching_fixed_sample_bypasses_phonemization(self):
        for lang, sample in SAMPLES.items():
            text = sample["text"]
            if lang in ("ja", "cmn"):
                phonemes = sample["phonemes"]
                self.assertNotEqual(phonemes, text)
                self.assertLess(len(phonemes), 510)
                self.assertEqual(synthesis_input(text, lang), (phonemes, True))
            else:
                self.assertEqual(synthesis_input(text, lang), (text, False))
            other = text + "!"
            self.assertEqual(synthesis_input(other, lang), (other, False))
            self.assertEqual(synthesis_input(text, "unknown-locale"), (text, False))

    def test_blend_style_is_the_mean_of_its_voices(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("NumPy is provided by the speech stack")

        styles = {
            "af_heart": np.ones((2, 3), np.float32),
            "af_bella": np.zeros((2, 3), np.float32),
        }

        class FakeKokoro:
            def get_voice_style(self, name):
                return styles[name]

        blend = {"mix": ["af_heart", "af_bella"]}
        self.assertTrue(np.allclose(voices.style(FakeKokoro(), blend), 0.5))
        self.assertEqual(voices.style(FakeKokoro(), {"model": "af_heart"}), "af_heart")


if __name__ == "__main__":
    unittest.main()
