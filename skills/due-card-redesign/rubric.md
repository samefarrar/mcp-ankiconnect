# Triage rubric

Before classifying, load the **card-judgement** skill (and any personal judgement skill, whose
calibration wins over the one below).

For each note, decide `"bad"` (worth redesigning), `"ok"` (leave alone) or `"suspend"` (not worth
reviewing at all). Mark "bad" only when the
design genuinely harms recall: it takes more than ten seconds, it is ambiguous, it tests recognition
rather than recall, or it is wrong. A terse but clear card is ok. Lapses support a verdict but are
never the verdict on their own. Learners agree with about 95% of well-calibrated "bad" flags; when in
doubt about a short card, mark it "ok".

## Suspend: judged against the user's context

Suspend asks whether the card earns its place in this user's reviews, whatever its design. Judge it
from what you were told about the user: their exam or course and its level, their specialty, the
scope they set this session, and any preference from memory or their overlay. Mark "suspend" when
the card falls outside that scope (a research-level detail for someone revising for finals), when it
duplicates a better card already in the collection (name it), or when its fact is obsolete and not
worth relearning. With no context about the user, suspend only duplicates. When a card is worth
keeping but badly built, it is "bad", not "suspend".

## Issue codes (use any that apply)

- OVERLOAD: more than about three discrete facts, or a long paragraph answer.
- SET / ENUM: an unordered set or long list recalled as one block (fine if it is one known concept).
- AMBIGUOUS: the front doesn't specify what the back should contain, or several answers are valid.
- HIDDEN_EXPECT: the back contains content the front never asks for.
- CLOZE_LEAK: visible text gives away a hidden cloze: other clozes, brackets, clauses, semantic hints,
  a dichotomy split across c1/c2, or a list solvable by elimination.
- NO_HINT: a hidden cloze with no hint where the expected answer type is unclear.
- RECOGNITION: an MCQ, true/false or option-letter answer.
- NO_CONTEXT: an orphan fact without the context to cue it.
- ACRONYM: an unexplained acronym is the testable content.
- IMAGE_ONLY: only an image or link, with no question.
- FORMAT: formatting junk that hurts readability.
- INTERFERENCE: easily confused with a sibling card that has no disambiguating cue.
- EXTRA_STORAGE: must-know content parked in Extra, where it is never tested.
- COMPOUND: the Front asks two questions.
- FAKE_RECALL: answerable by recognising the wording rather than retrieving the fact (a vignette or
  long stem that becomes the memorised cue). Not a flaw when the scenario's features are the cue being
  learned, but flag padding beyond them.
- OUTDATED: likely wrong or superseded by current guidance. Flag only if confident; it is verified at
  redesign.
- TYPO: a spelling error in the testable content.
- OUT_OF_SCOPE: beyond what the user's exam, level or stated goals need (a suspend reason).
- DUPLICATE: another card in the collection tests the same fact (a suspend reason).

Severity: 1 minor, 2 a clear design flaw, 3 badly broken (leech-prone, unanswerable or wrong). Mark
"bad" only for severity ≥ 2, or severity 1 with OUTDATED or TYPO in the testable content.

## Calibration

Learners override "bad" flags almost always towards **ok**, for:

- **A short one- or two-cloze card with a mild leak** the learner already knows (`{{c1::Fasting}}
  plasma glucose < {{c2::7}}`; `A {{c1::stye}} is {{c2::an inflammatory lid swelling}}`). Flag it only
  if the leak makes the card unanswerable.
- **A set the learner treats as one well-known list** (the MS risk factors).
- **A card in the learner's own specialist area** (research, work).
- **A higher-order card that tests a procedure** rather than itemised facts (capacity-assessment
  domains): the ten-second limit does not bind it.
- **Anything the personal overlay lists as exempt** (by tag or deck).

Agree "bad" without hesitation for MCQ, letter or yes/no answers; image-only cards with no question;
wrong or outdated facts; long paragraph answers; and unhinted clozes hiding whole clauses. Image
Occlusion notes are skipped.

## Output

A JSON array, one object per note in input order, written to the file you are given:
`{"nid": <int>, "verdict": "bad"|"ok"|"suspend", "severity": 0-3, "issues": [codes], "reason": "<one sentence
naming the specific problem, citing the card's content>"}`. Re-read the file and check that the count
matches the input.
