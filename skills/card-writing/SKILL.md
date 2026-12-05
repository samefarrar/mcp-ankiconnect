---
name: card-writing
description: "Anki card mechanics with the ankiconnect tools: making and adding cards, choosing Basic or Cloze, searching the collection, and running a review. Pair with card-judgement for card quality."
---

# Writing and reviewing Anki cards

This skill is the mechanics: note types, the approve-then-add workflow, formatting and reviews.
Card quality lives in **card-judgement**, the single checklist every card passes. A preference
the user asked you to remember, or a personal conventions skill when loaded, sets the deck, note
types and tags in place of the defaults here.

## Note types

Use the exact model and field names `list_decks_and_notes` returns. Without other instructions, use
two shapes:

- **Basic**: Front, Back, plus any explanation or source fields the model has.
- **Cloze**: Text with `{{c1::answer::hint}}` deletions, Extra, plus any source field.

| Basic | Cloze |
|---|---|
| A short explanation or reasoning chain ("why", "how") | A specific fact, term or number inside a sentence |
| A "name the N…" set | A fact whose surrounding sentence carries no leak (see card-judgement) |

When in doubt, choose Basic: a well-written Front is more forgiving than a cloze.

If the user has no preferred deck, ask once and reuse the answer for the session.

## Workflow: making cards

1. **Prepare.** `list_decks_and_notes` for model and field names; `search_notes` on each topic for
   cards that already exist; optionally `get_examples` to match the user's style. Done when you
   hold the field names, the deck, and the duplicates for every topic.
2. **Draft** every card, grouped by topic and numbered C1, C2, … . Reuse tag names from
   `list_tags`, in a `::` hierarchy for topic and source (`Neurology::Epilepsy`, `Source::Textbook`).
3. **Pre-flight.** Run the card-judgement checklist. Done when every card passes it, with a
   hidden-side read written out for every cloze.
4. **Approval.** Show the set and wait for the user's explicit approval. Apply their cuts, merges and
   rewording, re-run the pre-flight on every changed card, and show the revised set when the changes
   are extensive.
5. **Add** with `add_notes` (or `add_note` for one). Done when every approved card is either added
   or reported with its failure (a duplicate, a missing model, Anki unreachable). After a batch of
   writes, call `sync` so other devices see the change.

For "fix this card", `get_gui_context` returns the card on screen or the notes selected in the
browser.

## Workflow: reviewing

1. `num_cards_due_today` for the count; `fetch_due_cards_for_review` with a sensible `limit`
   (`today_only=false` pulls in cards due soon).
2. Show each question, wait for the user's answer, then reveal the answer.
3. Send `{card_id, rating}` pairs (`wrong`, `hard`, `good`, `easy`) in batches with
   `submit_reviews`. Ratings reschedule cards and cannot be undone here.

A badly designed card met in review goes to the **due-card-redesign** skill.

## Workflow: a filtered deck of chosen cards

For "make me a filtered deck of today's highest-yield cards" and the like. AnkiConnect cannot
create filtered decks, so do not drive Anki's menus or reach for computer use: tag the chosen
notes and let the user build the deck, which takes them a minute.

1. **Choose.** Agree what counts (high yield, today's topics, a weak area) and the size (default
   under 100). Gather candidates with `search_notes`, `find_struggling_cards` and
   `fetch_due_cards_for_review`; skip what the user has excluded.
2. **Tag** the chosen notes with one dated tag, such as `highyield-05-12`, through
   `update_note_tags`.
3. **Count** what the search will pull in with `search_notes` before replying. A tag sits on the
   note, so every due or new card of a tagged note comes along, including a cloze note's other
   cards; say which notes add extras.
4. **Hand over** the search, the limit and the steps, in a code block they can paste:
   ```
   tag:highyield-05-12 (is:due OR is:new)
   ```
   In Anki: Tools > Create Filtered Deck, paste the search, set Limit (e.g. 100), choose an order
   ("Retrievability ascending" or "Relative overdueness" for most-forgotten first, "Random" to
   mix), leave "Reschedule cards based on my answers" ticked, then Build.
5. **Summarise** what is in it (learning, new and overdue counts, and why), and offer to remove
   the tag afterwards with `update_note_tags`.

## Formatting

- Simple HTML: `<b>`, `<i>`, `<br>`, `<ul><li>`, `<ol><li>`, `<sup>`, `<sub>`, `<code>`;
  `<math>…</math>` becomes MathJax. Put two line breaks before and after a numbered list so it
  renders.
- Images: `add_note`'s `picture` parameter (a `filename`, one of `path`, `url` or `data`, and the
  `fields` that receive the `<img>` tag), or `store_media_file` and then `<img src="filename">`.
  For a file the user shares, use `path`.

## Image occlusion

Use it when the user shares a labelled diagram and wants the labels learnt in place (anatomy,
maps, apparatus): one native Image Occlusion note, one card per tested label. It needs the image
occlusion tools (the Node server has them) and Anki 23.10 or later; without them, say so rather
than writing the Occlusion field by hand.

1. **Choose.** Sort every label into tested (worth a card at the level the user asked for),
   removed (painted out, so it neither leaks an answer nor clutters) and kept (shown as context,
   such as a title or a landmark). Labels that only make sense together share a `group`, one card.
2. **Place.** Call `preview_image_occlusion` with an empty `tested` list to read the image's pixel
   size. Then place boxes by eye in those pixels, `[x0, y0, x1, y1]`, each covering the whole
   label text and nothing of its neighbours; `pad` adds a margin.
3. **Check.** Preview again and look: every tested label fully inside its numbered box, no box
   clipping another label, every removed label gone. Adjust and preview until it is right.
4. **Approval.** Show the user the preview with the card list and wait for their approval.
5. **Add** with `add_image_occlusion`, with the same boxes. It reports the note id and the card
   count; a count that differs from the number of cards in the preview means something is wrong.

Keep hide-all-guess-one on (the default): the other masks stay covered on each question, so a
neighbouring label cannot give the answer away. Turn it off only when the user wants the other
labels visible as cues.
