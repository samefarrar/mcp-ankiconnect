---
name: filtered-deck
description: "Build an Anki filtered deck of cards Claude chooses (today's highest-yield, a topic, a weak area) by tagging them and handing the user the search. Use whenever the user asks for a filtered deck, a custom study session or a set of cards to do today."
---

# A filtered deck of chosen cards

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
