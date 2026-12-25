"""Use actual helper CLI and cold models without starting persistent workers."""

from pathlib import Path
import sys
import os
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import voice_helper as helper

if __name__ == "__main__":

    def synthetic_speak(text, identifier):
        if os.getenv("VOICE_TEST_CLONE") == "1" and identifier == "clone:demo-123abc":
            entry = helper.clone_store.load()["demo-123abc"]
            assert entry["name"] == "Studio demo"
            return helper.cold_voice().speak(text, entry["base"])
        return None

    with (
        patch.object(helper, "warm_speak", side_effect=synthetic_speak),
        patch.object(helper, "warm_speech_soon"),
        # Live requires the worker interface. Keep this test process private:
        # use the installed cold recognizer behind it, not a persistent worker.
        patch.object(helper.ModelLoader, "ensure", return_value="listen" in sys.argv),
        patch.object(
            helper,
            "warm_transcribe",
            side_effect=lambda encoded, **kw: helper.cold_voice().transcribe(encoded),
        ),
        patch.object(helper, "play", side_effect=AssertionError),
        patch.object(helper, "choose_mic", side_effect=AssertionError),
        patch.object(helper, "start_recorder", side_effect=AssertionError),
    ):
        try:
            helper.main()
        except Exception as error:
            # Report only exception type and source line; never log audio or text.
            trace = error.__traceback__
            while trace.tb_next:
                trace = trace.tb_next
            # The capture pipe may close after another child failed.
            # Preserve the first diagnostic rather than overwriting it with EOF.
            with Path(os.environ["VOICE_FIXTURE_STATUS"]).open(
                "a", encoding="utf8"
            ) as report:
                kind = "speech" if "say" in sys.argv else "capture"
                report.write(
                    f"{kind} {type(error).__name__} {Path(trace.tb_frame.f_code.co_filename).name}:{trace.tb_lineno}\n"
                )
            raise
