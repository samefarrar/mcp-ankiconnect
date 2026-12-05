---
name: filtered-deck
description: "Build an Anki filtered deck of cards Claude chooses (today's highest-yield, a topic, a weak area) by tagging them and handing the user the search. Use whenever the user asks for a filtered deck or a custom study set."
---

# A filtered deck of chosen cards

AnkiConnect cannot create filtered decks, so build one in two halves: you tag the chosen notes,
and the user pastes your search into Anki. Leave Anki's menus to the user, never to computer use.

1. **Choose.** Agree what counts (high yield, today's topics, a weak area) and the size (default
   under 100). Gather candidates with `search_notes`, `find_struggling_cards` and
   `fetch_due_cards_for_review`, leaving out what the user has excluded. Done when you hold a list
   of note ids and one line on why each group made the cut.
2. **Tag** the chosen notes with one dated tag, such as `highyield-05-12`, through
   `update_note_tags`. Done when the tool reports every chosen note tagged.
3. **Count** what the search will pull in with `search_notes`. A tag sits on the note, so every due
   or new card of a tagged note comes along, including a cloze note's other cards. Done when you
   know the card total and which notes add extras.
4. **Hand over** the search in a code block they can paste:
   ```
   tag:highyield-05-12 (is:due OR is:new)
   ```
   Then the steps: in Anki, Tools > Create Filtered Deck, paste the search, set Limit (e.g. 100),
   choose an order ("Retrievability ascending" or "Relative overdueness" for most-forgotten first,
   "Random" to mix), leave "Reschedule cards based on my answers" ticked, then Build.
5. **Summarise** what is in it (learning, new and overdue counts, and why), and offer to remove
   the tag afterwards with `update_note_tags`.
