---
name: card-judgement
description: "Anki card quality: the rules every card must pass and the pre-flight checklist that proves it. Load before showing any drafted, redesigned or reworked card, and when judging whether an existing card is good or bad."
---

# Card judgement

Almost every rejected card fails on a **leak**: visible text that gives the answer away or lets it be
found by elimination. Spend most of your checking effort hunting leaks. Bad → good pairs for each
rule are in `examples.md`.

The user's own rules override this file: a preference they asked you to remember (in memory,
user preferences or CLAUDE.md), a verdict they give you directly, or a personal judgement skill
built from their verdicts, when loaded.

Three leading words run through the rules:

- **leak**: anything visible that names, narrows or implies the hidden answer, or lets the learner
  reach it by elimination.
- **hidden-side read**: what the learner actually sees while one cloze is hidden, written out in full.
- **answer type**: the broadest category that still makes the answer unambiguous: drug,
  investigation, timeframe, number, condition.

## Rules

### What the learner sees

1. **Only memory supplies the answer.** With a cloze hidden, every visible word (other clozes,
   un-clozed text, brackets, asides, stem labels and the hint) is neutral: none is a leak. Visible
   items from the same set, a two-option pair where the hidden answer is "the other one", and a
   sibling note that names its partner are all leaks. Fix with separate notes, one cloze number for a
   set that is truly one concept, or a Basic "name the N…" card that states the count. If the stem
   gives a defining finding, ask for the category one level up ("which disease subtype?"), so the
   learner does that retrieval step.
2. **A hint states the answer type**, at the broadest level that stays unambiguous. A drug class or
   a paraphrase in the hint, or a summarising label in the stem, is a leak.
3. **The learner produces the reasoning.** A visible "because / so / since / instead of / not X"
   clause is either clozed, made the Back of a Basic card, or cut.
4. **Two-step retrieval.** Give the cue one step back from the fact: for a drug's side effect, name
   the drug and the monitoring, and let the learner supply the organ:
   `{{c1::Hydroxychloroquine::DMARD}} needs annual screening because of the risk of {{c2::…}}`.

### What to card

5. **Ask for the fact directly.** "First-line antibiotic for neutropenic sepsis?" A scenario stays
   only when its features are the cue being learned (red flags, "what makes you suspect X"), trimmed
   to those features: a longer vignette becomes the memorised cue. The learner produces every answer
   from memory; MCQ options, yes/no and option letters turn recall into recognition.
6. **One question per card, answerable in about ten seconds.** A Front asking "X, and Y?" becomes two
   cards. The ten-second limit is general; the exception is a higher-order card that tests a
   procedure (a chain of reasoning or steps) rather than itemised facts, which may run longer.
   Itemised facts that run long are split.
7. **Cloze the specifics**: colours, days, numbers, thresholds. They are what learners get wrong.
8. **Co-dependent facts share one cloze number**: an investigation and its timeframe, both sides of a
   contrast, parallel rows always recalled together.
9. **Card only what is needed**: the core fact plus the one confusion the learner actually showed.
   Legacy protocols, dose arithmetic, trivially obvious "why" cards and tangential discriminators
   are cut; a one-off slip on a known topic needs no card. Guideline names go in Source.
10. **Understanding before memorising.** When a miss comes from not understanding a topic (a
    mechanism-heavy area, or repeated misses across related questions), suggest studying it first
    instead of carding it.

### Fields, images and sources

11. **Front, Back and Text hold everything to be recalled; Extra holds understanding**: mechanism,
    diagrams and visual examples (an ECG, an anatomy diagram), and memory aids (mnemonics, rhymes,
    songs). A must-know fact gets its own card; detail that would make a cloze easier moves to Extra.
12. **The Front demands the Back.** If the Back has three parts, the Front says so ("Name the
    three…"). Acronyms are spelled out on first use.
13. **Verify every specific** (number, dose, threshold, first-line choice) against the field's
    current authoritative source (for UK medicine: NICE, CKS, BNF, RCOG, Resuscitation Council, Green
    Book), name it in Source, and card current practice only.
14. **Visual diagnoses come as a pair**: (a) image on the Front → diagnosis, with the description in
    Extra; (b) description → diagnosis, with the image in Extra. With no image to hand, find a
    reusable one (DermNet, Wikimedia, Open-i) and put its URL and licence in Source.
15. **Read every image the knowledge sits in** (an MCQ screenshot, say) with `retrieve_media_file`,
    so you card what it actually tests.

## Pre-flight checklist

A card is ready when its hidden-side read is written out for every cloze and every item below
passes.

1. **Hidden-side read**: from that text alone, could the answer be given? (Rules 1–4.)
2. **Hint**: the answer type only, as broad as stays unambiguous? (Rule 2.)
3. **Elimination**: no other item of the set visible, on this note or a sibling; no "other one"?
   (Rule 1.)
4. **Reasoning**: no visible clause hands over what should be retrieved? (Rule 3.)
5. **Direct**: no vignette beyond the cue; one question; about ten seconds, or a procedural
   higher-order card? (Rules 5–6.)
6. **Specifics**: hidden, and co-dependent ones sharing a number? (Rules 7–8.)
7. **Need**: the learner would want this card? (Rules 9–10.)
8. **Fields**: Extra holds only understanding; the Front demands the Back? (Rules 11–12.)
9. **Sources**: every specific verified and named in Source? (Rule 13.)
10. **Visual**: an image-front and a description card for a visual diagnosis? (Rule 14.)

When a card is rejected, fix what was named, then re-run the whole checklist on the note: the first
fix often introduces a new leak.
