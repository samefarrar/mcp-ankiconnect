# mcp-ankiconnect

This gives Claude access to your Anki collection. It can make cards from your notes, lectures
and question banks, edit the cards you already have, tell you what you keep getting wrong, and
clean up a deck you inherited from someone else. It works through the AnkiConnect add-on, on your
real collection, and can ask before it changes anything (or, run things for you!).

## What you can ask

- "Make cards from these lecture notes." (Slides and screenshots work too.)
- "Turn the questions I got wrong in this mock into cards."
- "Fix the typo on the card I'm looking at."
- "Which subjects do I keep failing?"
- "This deck came from a friend. Find the bad cards and fix them."
- "Let's go through today's reviews."
- "Make me a filtered deck of today's highest-yield cards, under 100."
- "Tag everything about AKI with Renal and move it into my Finals deck."

Claude looks at your existing cards first (you can point out or green flag good ones!), so new ones
match your note types and style. The default rules were built on supermemo's 20 rules of memory,
various flashcard guidelines, and 20,000+ reviews of my personal deck.

![Claude turning three missed mock questions into cards and adding them after a yes](docs/images/chat-writing-cards.png)

It can also read your review history, so it can see where your gaps are as well as which cards
you fail.

![Claude grouping the cards you fail most by tag](docs/images/chat-struggling-subjects.png)

## A filtered deck for today

Ask for a session built around what you're studying, and Claude picks the cards: learning cards
about to slip, new cards on today's topics, and the overdue reviews you're most likely to have
forgotten. AnkiConnect can't create filtered decks, so Claude tags the cards it chose and gives
you the search to paste into Tools > Create Filtered Deck. That takes about a minute.

![Claude choosing 95 cards for today's topics and giving the filtered deck search](docs/images/chat-filtered-deck.png)

Once you've done them, ask Claude to remove the tag, or leave it as a record of the session.

## Fixing bad cards

A card you fail every week can be a badly built one: a hint that gives the answer away, three
facts in one card, or a fact with nothing around it to help you understand it. Ask Claude to fix
your leeches, or a deck you inherited, and in the Claude app the cards come up one at a time on a
small page inside the chat. You press Redesign, Keep or Suspend. Claude suggests suspending
cards that go beyond what you are studying for, or that repeat a better card you already have.

![A flagged leech on the review page, with Redesign, Keep and Suspend](docs/images/review-triage.png)

Claude then redesigns the ones you marked, and the same page comes back with each proposal to
Apply, Rework or Skip. Applied redesigns take over the original card's scheduling, so a card you
had nearly learnt does not start again from zero. The rules Claude judges cards by were distilled
from thousands of real approve and reject verdicts, and you can add your own on top (see
[Your own rules](#your-own-rules)).

![A proposed redesign waiting for approval, in dark mode](docs/images/review-approval-dark.png)

## Image occlusion from a labelled diagram

Share a labelled diagram and say "image occlude what I need for finals, hide the rest". Claude
decides which labels are worth a card, paints out the ones that aren't, and boxes the rest. It
checks its own boxes on a preview before showing you, and once you approve, it adds one native
Anki Image Occlusion note with a card per label.

<p>
<img src="docs/images/io-before.png" width="32%" alt="The original labelled diagram of the brainstem and cranial nerves">
<img src="docs/images/io-preview.png" width="32%" alt="Claude's preview: removed labels painted out, sixteen tested labels boxed and numbered">
<img src="docs/images/io-front.png" width="32%" alt="The facial nerve card's question side, every other label still covered">
</p>

From this diagram it made sixteen cards (the twelve cranial nerves, the optic chiasm, midbrain, pons
and medulla), removed labels like the choroid plexus and the intermediate nerve, and kept the
cerebellum and spinal cord as landmarks. Image occlusion needs Anki 23.10 or later.

## Your own rules

The rules Claude follows are generic on purpose. To add your own (a default deck, your note types
and tags, what your flags mean, or something like "no more than three items in a list"), just ask
Claude to remember it. What you've asked it to remember wins over the built-in rules.

![Asking Claude to remember a rule for your cards](docs/images/chat-remember-rule.png)

Each time Claude gets a card wrong for you, tell it why and ask it to remember. For a longer set of
rules you want to version or share, see [Personal overlays](#personal-overlays).

## What it changes

Nothing without your say-so. Claude shows you new cards and edits before it makes them, the review
page never writes to Anki itself, and deleting a note needs a separate confirmation. If Anki is
closed when Claude needs it, the server opens it in the background.

## Set it up

You need the Claude desktop app and Anki on the same computer.

1. In Anki, go to Tools > Add-ons > Get Add-ons, enter `2055492159` (AnkiConnect) and restart Anki.
2. Download
   [`ankiconnect.mcpb`](https://github.com/samefarrar/mcp-ankiconnect/raw/master/bundle/ankiconnect.mcpb)
   and open it with Claude, which installs it as an extension.
3. Add the skills, which teach Claude how to write and judge cards: add the marketplace
   `samefarrar/mcp-ankiconnect` and install `ankiconnect-skills`. With Claude Code, that's:
   ```
   /plugin marketplace add samefarrar/mcp-ankiconnect
   /plugin install ankiconnect-skills@mcp-ankiconnect
   ```
4. Quit Claude completely and open it again. Then ask it what's due today.

On a Mac, if Claude seems slow to reach Anki, see the AppSleep fix under
[Prerequisites](#prerequisites).

## For developers

### Components

#### Tools

The server implements the following tools:

- `num_cards_due_today`: Get the number of cards due today
  - Optional `deck` argument to filter by specific deck
  - Returns count of due cards across all decks or specified deck

- `fetch_due_cards_for_review`: Get cards that are due for review
  - Optional `limit` argument (default: 5) to control number of cards
  - Optional `deck` argument to filter by specific deck
  - Optional `today_only` argument (default: true) to show only today's cards
  - Returns cards in XML format with questions and answers

- `submit_reviews`: Submit answers for reviewed cards
  - Takes list of `reviews` with `card_id` and `rating`
  - Ratings: "wrong", "hard", "good", "easy"
  - Returns confirmation of submitted reviews

- `search_notes`: Find notes by AnkiConnect query. Returns IDs + a short Front preview by default (cheap); pass `return_card_content=true` to receive cleaned field content inline.
- `inspect_cards`: View per-card state (including the flag colour) for given card IDs or note IDs. Sparse-fieldset selection via the `properties` list: any of `identity`, `state`, `scheduling`, `timestamps`, `history`, `fields`, or `all` (default: `["identity", "state", "scheduling"]`). The legacy `include_history=true` flag is still accepted as an alias.
- `update_note_fields`: Modify the text content of one note's fields. Uses the same MathJax/code conversions as `add_note`.
- `update_note_tags`: Add and/or remove tags on one or more notes.
- `set_suspended`: Suspend or unsuspend one or more cards.
- `change_deck`: Move cards (by card ID) into a different deck.
- `reschedule_cards`: Set due date, forget, or relearn one or more cards.
- `add_notes`: Add up to 100 notes in one request. Each note succeeds or fails
  on its own, and failures such as duplicates are reported per index, so one
  bad note never sinks the batch.
- `delete_notes`: Permanently delete notes. Requires `confirm=true`, which the
  assistant should set only after the user approves.
- `list_tags`: List existing tags, with an optional substring filter, so new
  cards reuse consistent tag names.
- `create_deck`: Create a deck or nested deck (`Parent::Child`).
- `sync`: Sync the collection with AnkiWeb.
- `get_review_stats`: Today's review count, daily series, average and current
  streak. Days follow Anki's rollover hour; set `ANKI_DAY_ROLLOVER_HOUR` if
  yours is not the default of 4am.
- `find_struggling_cards`: Cards with the most lapses and lowest ease, for
  targeted rewriting.
- `retrieve_media_file`: Return an image from Anki's media folder as image
  content, so the assistant can see card images.
- `get_gui_context`: The card shown in the reviewer and the notes selected in
  the browser, for requests like "fix this card".
- `set_card_flag`: Set or clear a card's coloured flag (red, orange, green and
  so on). Each card is re-read afterwards and reported as set or unchanged.
- `open_card_review`: Show notes on the review page (Claude app and claude.ai,
  when the server is a Desktop Extension or added in Settings), with a `stage`
  of `triage` or `approval`. Decisions go to a log and back to Claude, never
  straight into Anki.
- `copy_scheduling`: Give redesigned cards the interval and ease of the
  original card or note. It refuses targets that already have reviews unless
  `overwrite_history=true`, and re-reads every target to confirm the copy.

Every tool declares MCP annotations (`readOnlyHint`, `destructiveHint` and so
on), so clients can auto-approve reads and gate destructive calls.

#### Resources and instructions

- `anki://docs/search-syntax`: a cheat sheet for Anki search queries. It
  links to the [official manual](https://docs.ankiweb.net/searching.html).
- On connect, the server sends instructions that explain note IDs versus card
  IDs and the recommended authoring and review flows.

### Configuration

#### Prerequisites

- Anki must be running with [AnkiConnect plugin](https://ankiweb.net/shared/info/2055492159) installed (plugin id 2055492159)
  AnkiConnect can be slow on Macs due to the AppSleep feature, so disable it for Anki. To do so run the following in your terminal.
  ```bash
  defaults write net.ankiweb.dtop NSAppSleepDisabled -bool true
  defaults write net.ichi2.anki NSAppSleepDisabled -bool true
  defaults write org.qt-project.Qt.QtWebEngineCore NSAppSleepDisabled -bool true
  ```

#### Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `ANKI_CONNECT_URL` | detected | Where AnkiConnect listens. Leave unset to read the port from the AnkiConnect add-on's own settings (`addons21/2055492159`, falling back to `http://localhost:8765`). |
| `ANKI_AUTO_LAUNCH` | `true` | Open Anki in the background when a tool needs it and nothing is listening. `0`, `false`, `no` or `off` turn it off. |
| `ANKI_APP_PATH` | `Anki` (macOS), `anki` (Linux) | App name, `.app` path or executable used to open Anki. |
| `ANKI_LAUNCH_TIMEOUT` | `30` | Seconds to wait for AnkiConnect to answer after opening Anki. |
| `ANKI_DAY_ROLLOVER_HOUR` | `4` | Hour at which Anki starts a new day. |
| `ANKI_CONNECT_API_KEY` | unset | Sent as AnkiConnect's `key`; set it when AnkiConnect has an `apiKey`. |
| `ANKI_TOOLS` | `all` | `safe` drops `delete_notes`; `read` keeps read-only tools plus `sync`. A filter for honest agents, not a security boundary. |
| `ANKI_WRITE_LOG` | unset | JSONL file that records the old note or card state before field edits, tag changes, answered cards, rescheduling, deck moves and flag or scheduling copies, so they can be put back. |
| `ANKI_SYNC_COOLDOWN` | `0` | Seconds during which a second `sync` call is skipped (per server process). |

**Anki on another machine.** Set `ANKI_CONNECT_URL` to its address (for example
`http://172.17.0.1:8811`) and `ANKI_CONNECT_API_KEY` to the add-on's `apiKey`. Auto-launch is
skipped for non-local URLs. Never expose AnkiConnect to the internet: bind it to a private
interface and keep the key set.

**Opening Anki automatically.** When Anki is closed, the first tool call opens
it without taking focus (`open -g -a Anki` on macOS, a detached `anki` on
Linux; Windows tries `%LOCALAPPDATA%\Programs\Anki\anki.exe`), waits for
AnkiConnect, and carries on. The result then starts with a line such as
`NOTE: Anki was closed, so I opened it in the background (took 7 s).` Only a
refused connection to a local AnkiConnect triggers this; a busy Anki that times
out is never launched again. If AnkiConnect does not answer in time, Anki is
usually waiting at the profile picker or the add-on is missing, and the server
will not try again for 60 s.

### Personal overlays

An overlay is a small plugin of your own that layers rules on the generic skills. It holds a
`.claude-plugin/plugin.json` that depends on `ankiconnect-skills@mcp-ankiconnect`, a
`marketplace.json` that lists it and allows dependencies on `mcp-ankiconnect`, and a skill such
as `skills/my-card-judgement/SKILL.md`. The generic skills defer to it wherever the two disagree.
Install it with `/plugin marketplace add ./my-anki` and `/plugin install my-anki@my-anki`, or put
it on GitHub and add that repository as a marketplace in the Claude app.

### Claude Code plugin

This repository is also a Claude Code plugin, `ankiconnect`, and its own
marketplace. Installing it gives you the MCP server (the committed Node build
in `node/dist`, so tools and skills always match) plus five skills:

- `card-writing`: note types, cloze engineering, the approve-then-add workflow
  and the review cycle.
- `card-judgement`: the quality bar every card must clear, distilled from
  thousands of real approve/reject verdicts, with a pre-flight checklist.
- `due-card-redesign`: triage a batch of due, red-flagged or leech cards with
  parallel subagents, agree verdicts and redesigns in chat, apply them, carry
  scheduling over with `copy_scheduling`, and log verdicts so the rules improve.
- `filtered-deck`: choose cards for a session, tag them, and hand over the search
  for Tools > Create Filtered Deck (AnkiConnect cannot create filtered decks).
- `image-occlusion`: turn a labelled diagram into one native Image Occlusion
  note, placing boxes by eye and checking them on a preview first.

```
/plugin marketplace add samefarrar/mcp-ankiconnect
/plugin install ankiconnect@mcp-ankiconnect
```

You need Node 18 or later on your `PATH`, and Anki running with AnkiConnect. The plugin asks for no settings: the server reads AnkiConnect's
port from the add-on's own settings, and opens Anki in the background when a
tool needs it. To override either, set `ANKI_CONNECT_URL` or
`ANKI_AUTO_LAUNCH=false` in the environment Claude runs in.

### Other MCP clients

1. Install the AnkiConnect plugin in Anki:
   - Tools > Add-ons > Get Add-ons...
   - Enter code: `2055492159`
   - Restart Anki

2. Clone this repository and point your client at the committed Node build:
   ```json
   {
     "mcpServers": {
       "ankiconnect": {
         "command": "node",
         "args": ["/path/to/mcp-ankiconnect/node/dist/server.js"]
       }
     }
   }
   ```
   The original Python server still runs with
   `uv run --with mcp-ankiconnect mcp-ankiconnect`, but it lacks the image occlusion tools.

3. Restart Anki and the client.

#### Debugging

The server lives in `node/` (TypeScript, see `node/README.md`). Build and test it with:

```bash
cd node && npm install && npm test
../scripts/build_mcpb.sh   # rebuilds node/dist and bundle/ankiconnect.mcpb
```

`node/dist` is committed because the plugin runs it straight from the repo, and a test fails if it
is stale. To poke at the tools by hand, use the
[MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
npx @modelcontextprotocol/inspector node node/dist/server.js
```
