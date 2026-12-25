"""Read-aloud text shaping: block endings, list markers and a short opening chunk.

Owner report 2026-12-07: read-aloud sounded flat and slow to start. Headings and
list items ran together into one sentence, and the first audio waited for a
420-character paragraph to be synthesized. Pure text checks; no audio.
"""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import voice_helper as helper  # noqa: E402


def shaped(text):
    return helper.chunks(text, shape=True)


class SpokenTextTests(unittest.TestCase):
    def test_headings_and_list_items_end_as_sentences(self):
        reply = (
            "## Summary\nThe fix works.\n\n- Faster start\n- Clearer pauses\n1. Done"
        )
        self.assertEqual(
            shaped(reply),
            ["Summary. The fix works. Faster start. Clearer pauses. Done"],
        )

    def test_existing_punctuation_is_kept(self):
        self.assertEqual(
            shaped("Here is what changed:\n- One!\n- Two?"),
            ["Here is what changed: One! Two?"],
        )

    def test_a_wrapped_paragraph_gets_no_mark_inside_its_sentence(self):
        self.assertEqual(
            shaped("This sentence wraps\nacross one line.\n\nNext paragraph"),
            ["This sentence wraps across one line. Next paragraph"],
        )

    def test_a_number_starting_a_wrapped_line_stays_in_the_sentence(self):
        # Only `1.` (or a number after a blank line or another item) opens an
        # ordered list; `2.` here continues the paragraph.
        self.assertEqual(
            shaped("We compared version\n2. It worked."),
            ["We compared version 2. It worked."],
        )
        self.assertEqual(shaped("Steps:\n1. Build\n2. Test"), ["Steps: Build. Test"])
        self.assertEqual(
            shaped(
                "We compared versions\n2. It was stable in version\n3. It is also stable there."
            ),
            [
                "We compared versions 2. It was stable in version 3. It is also stable there."
            ],
        )

    def test_single_phrases_on_the_ordinary_path_are_not_reshaped(self):
        # Terminal Live and an older Desktop main send one settled phrase with
        # `say --stdin`, which reaches speech_parts(str).
        self.assertEqual(helper.speech_parts("- 5 is not."), ["- 5 is not."])
        self.assertEqual(
            helper.speech_parts("this continues later"), ["this continues later"]
        )

    def test_the_opening_chunk_skips_abbreviations_and_keeps_closing_quotes(self):
        self.assertEqual(
            helper.speech_parts("Dr. Rivera is here. She fixed it."),
            ["Dr. Rivera is here.", "She fixed it."],
        )
        self.assertEqual(
            helper.speech_parts("“Done.” It works."), ["“Done.”", "It works."]
        )
        self.assertEqual(
            helper.speech_parts("See e.g. the log. Then rerun."),
            ["See e.g. the log.", "Then rerun."],
        )
        # A standalone "No." is an answer; "No. 5" is an abbreviation.
        self.assertEqual(
            helper.speech_parts("No. That is not right."), ["No.", "That is not right."]
        )
        self.assertEqual(
            helper.speech_parts("See No. 5 first. Then rerun."),
            ["See No. 5 first.", "Then rerun."],
        )

    def test_a_settled_live_phrase_is_never_reshaped(self):
        # A leading `-` may be a minus sign; a cut phrase may end mid-sentence.
        self.assertEqual(helper.chunks("- 5 is not."), ["- 5 is not."])
        self.assertEqual(
            helper.speech_parts(["- 5 is not.", "Next."]), ["- 5 is not.", "Next."]
        )
        self.assertEqual(
            helper.chunks("this sentence continues later"),
            ["this sentence continues later"],
        )

    def test_whole_reply_starts_with_its_first_sentence_however_short(self):
        self.assertEqual(
            helper.speech_parts("Yes. That works now."), ["Yes.", "That works now."]
        )
        sentences = [
            f"Sentence number {n} explains one more detail here." for n in range(20)
        ]
        parts = helper.speech_parts(" ".join(sentences))
        self.assertEqual(parts[0], sentences[0])
        # Each part is prepared while the previous one plays: it grows by at
        # most RAMP_FACTOR (plus slack) over the part before it.
        for before, after in zip(parts, parts[1:]):
            self.assertLessEqual(len(after), helper.RAMP_FACTOR * len(before) + helper.RAMP_SLACK)
        self.assertTrue(all(len(part) <= 420 for part in parts))
        self.assertEqual(" ".join(parts), " ".join(sentences))
        # Deterministic, so resuming by chunk index lands on the same words.
        self.assertEqual(parts, helper.speech_parts(" ".join(sentences)))

    def test_a_short_heading_is_followed_by_a_short_part_not_a_long_wait(self):
        # Measured 2026-12-07 on real speakers: after "Summary." a 102-character
        # second part left a 2-second silence while it was being synthesized.
        reply = "## Summary\nThe fix is in and it works\n\n- Faster start\n- Clearer pauses between sentences\n\nLet me know how it sounds."
        parts = helper.speech_parts(reply)
        self.assertEqual(parts[0], "Summary.")
        self.assertLessEqual(len(parts[1]), helper.RAMP_FACTOR * len("Summary.") + helper.RAMP_SLACK)
        self.assertTrue(parts[1].endswith("."), "a ramp part ends at a sentence when one fits")
        self.assertEqual(" ".join(parts), "Summary. The fix is in and it works. Faster start. Clearer pauses between sentences. Let me know how it sounds.")

    def test_no_chunk_ends_inside_a_sentence(self):
        # Owner report 2026-12-07: after "I've stopped." the next chunk was cut
        # at "copy of", so "Desktop ..." started a new clip and paused like a
        # period before a capitalised word.
        reply = ("I've stopped. Your interruption landed while I was giving the private test copy of "
                 "Desktop its Voice settings, so that step may be only partly done.\n\nTwo things are "
                 "still running from the test:\n- **The private copy of Desktop** (process 4240). "
                 "It's separate from your own OpenCode window and service, but it's still open.")
        parts = helper.speech_parts(reply)
        self.assertEqual(parts[0], "I've stopped.")
        for part in parts[:-1]:
            self.assertRegex(part, r"[.!?,;:\u2014][\"'\u201d\u2019)\]]*$", f"cut mid-sentence: {part!r}")
        self.assertFalse(any(part.endswith("copy of") for part in parts))

    def test_a_long_sentence_after_a_short_opening_breaks_at_a_comma(self):
        reply = "Done. Here is one clause, here is another clause, and here is a third one, which finally ends."
        parts = helper.speech_parts(reply)
        self.assertEqual(parts[0], "Done.")
        self.assertTrue(parts[1].endswith(","), parts[1])

    def test_a_first_sentence_that_fits_is_never_cut_at_an_early_comma(self):
        # Reviewer 2026-12-09: a comma before FIRST_SPEECH_CHARS split a first
        # sentence that fitted the limit.
        first = ("When you turn Live on, it opens the microphone straight away, " * 4).strip()
        first = first.rstrip(",") + " and then it listens."
        self.assertGreater(len(first), helper.FIRST_SPEECH_CHARS)
        self.assertLessEqual(len(first), 420)
        parts = helper.speech_parts(first + " Then it answers.")
        self.assertEqual(parts[0], first)

    def test_plain_chunks_skip_abbreviations_and_prefer_a_clause_to_a_word(self):
        # Reviewer 2026-12-09: without `first`, raw ". " search cut after "Dr."
        # and ignored a usable comma.
        head = "we looked at " + "many small parts of the build " * 8
        text = (head + "with Dr. Smith " + "and many more parts of the build " * 3
                + ", then " + "more words " * 40 + "end. Done.")
        self.assertGreater(text.index("Dr.") , 420 // 2)
        self.assertLess(text.index(", then"), 420)
        self.assertGreater(len(text), 420)
        parts = helper.chunks(text)
        for part in parts[:-1]:
            self.assertFalse(part.endswith("Dr."), part)
        self.assertTrue(parts[0].endswith(","), f"cut at the clause mark: {parts[0][-30:]!r}")

    def test_a_sentence_ending_exactly_at_the_limit_is_kept_whole(self):
        # Reviewer 2026-12-09: the search stopped at the limit, so the space
        # after a sentence ending at character 420 was not seen.
        words = "many small parts of the build fit here "
        body = (words * 11)[: 420 - len("Start ") - 1].rstrip()
        first = "Start " + body + "."
        first = first[:419].rstrip() + "." if len(first) > 420 else first
        pad = 420 - len(first)
        first = first[:-1] + "x" * pad + "." if pad else first
        self.assertEqual(len(first), 420)
        self.assertEqual(helper.speech_parts(first + " Then more.")[0], first)

    def test_a_clause_mark_exactly_at_the_limit_is_used(self):
        # Reviewer 2026-12-09: the comma at character 420 was not seen, so the
        # opening chunk fell back to a word cut near 200.
        text = ("word " * 83) + "done, then more."
        self.assertEqual(text.index(",") + 1, 420)
        self.assertEqual(helper.speech_parts(text)[0], text[:420])

    def test_long_opening_sentence_is_cut_at_a_word(self):
        text = "word " * 120
        first = helper.speech_parts(text)[0]
        self.assertLessEqual(len(first), helper.FIRST_SPEECH_CHARS)
        self.assertFalse(first.endswith("wor"))


if __name__ == "__main__":
    unittest.main()
