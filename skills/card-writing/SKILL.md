---
name: card-writing
description: "Anki card mechanics with the ankiconnect tools: note types, adding cards, searching the collection and running a review. Use when making cards (from notes, lectures or questions) or reviewing due cards in chat."
---

# Writing and reviewing Anki cards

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
2. Show each question, wait for the user's answer, then reveal the answer and agree a rating
   (`wrong`, `hard`, `good`, `easy`).
3. Send `{card_id, rating}` pairs in batches with `submit_reviews`. Ratings reschedule cards, so
   send only ratings the user has agreed. Done when every card shown has a submitted rating or the
   user has stopped, and you have told them how many remain.

A badly designed card met in review goes to the **due-card-redesign** skill.

## Formatting

- Simple HTML: `<b>`, `<i>`, `<br>`, `<ul><li>`, `<ol><li>`, `<sup>`, `<sub>`, `<code>`;
  `<math>…</math>` becomes MathJax. Put two line breaks before and after a numbered list so it
  renders.
- Images: `add_note`'s `picture` parameter (a `filename`, one of `path`, `url` or `data`, and the
  `fields` that receive the `<img>` tag), or `store_media_file` and then `<img src="filename">`.
  For a file the user shares, use `path`.

Cards from a labelled diagram ("image occlude…") go to the **image-occlusion** skill.
