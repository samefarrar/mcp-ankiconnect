# mcp-ankiconnect

Anki is very good at keeping facts in your head, and very bad at telling you why a card keeps
failing. This connects Claude to your own Anki collection, so you can review in chat, turn your
notes into cards, and fix the cards you keep getting wrong.

![A flagged leech on the review page, with Redesign, Keep and Skip](docs/images/review-triage.png)

## Why your leeches keep coming back

A card you fail every week is usually a badly built card: a cloze whose hint gives the answer
away, a card asking for three things at once, or a fact cut off from anything that would help you
understand it. You fail it, it comes back tomorrow, and you fail it again. Rewriting them one at a
time in Anki's browser is a job that never quite gets done.

## What you can ask

You talk to Claude in plain English, and it works on your real collection.

- "What's due today?" Claude shows you each card in chat, you answer, and it records your rating in
  Anki.
- "Make cards from these lecture notes." Claude drafts them, reads every cloze from the hidden side
  to check nothing visible gives the answer away, and adds them once you say yes.
- "Find my worst leeches and help me fix them." Claude pulls the cards you fail most, says what is
  wrong with each, and redesigns the ones you agree are bad.

## Fixing bad cards on one page

In the Claude app, the redesign runs on a small review page inside the chat. Each card shows why it
was flagged, and you press Redesign, Keep or Skip (or 1, 2 and 3 on the keyboard). The squares at the
top fill red or green as you go, and Send passes your decisions back to Claude.

![Two cards decided, the third open](docs/images/review-progress.png)

Claude then redesigns the cards you marked, and the same page comes back with each proposal to
Apply, Rework or Skip. Applied redesigns take over the original card's scheduling, so a card you had
nearly learnt does not start again from zero.

![A proposed redesign waiting for approval, in dark mode](docs/images/review-approval-dark.png)

The rules Claude judges cards by were distilled from thousands of real approve and reject verdicts
on flashcards, and you can add your own on top (see [Personal overlays](#personal-overlays)).

## What it will not do

- Change a card without your say-so. The review page never writes to Anki: your decisions go back to
  Claude, which applies only the ones you approved.
- Delete anything unless you confirm it in the conversation.
- Make you start Anki first. If Anki is closed, it opens in the background, and the server finds
  AnkiConnect's port by itself.

## Set it up

You need the Claude desktop app and Anki on the same computer.

1. In Anki, go to Tools > Add-ons > Get Add-ons, enter `2055492159` (AnkiConnect) and restart Anki.
2. Install [uv](https://docs.astral.sh/uv/getting-started/installation/), which runs the server. On
   a Mac, paste this into Terminal:
   ```bash
   curl -LsSf https://astral.sh/uv/install.sh | sh
   ```
3. Download
   [`ankiconnect.mcpb`](https://github.com/samefarrar/mcp-ankiconnect/raw/master/bundle/ankiconnect.mcpb)
   and open it with Claude, which installs it as an extension.
4. Add the skills, which teach Claude how to write and judge cards: add the marketplace
   `samefarrar/mcp-ankiconnect` and install `ankiconnect-skills`. With Claude Code, that's:
   ```
   /plugin marketplace add samefarrar/mcp-ankiconnect
   /plugin install ankiconnect-skills@mcp-ankiconnect
   ```
5. Quit Claude completely and open it again. Then ask it what's due today.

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

The skills are generic on purpose. To teach them your own
conventions (default deck, note types, tags, flag meanings) and your own
verdicts, write a small plugin of your own that depends on `ankiconnect` (or
`ankiconnect-skills`) and adds skills such as `my-card-judgement`. The generic skills defer to a loaded
personal skill wherever the two conflict.

### Claude Code plugin

This repository is also a Claude Code plugin, `ankiconnect`, and its own
marketplace. Installing it gives you the MCP server (run from the plugin's own
copy with `uv`, so tools and skills always match) plus three skills:

- `card-writing`: note types, cloze engineering, the approve-then-add workflow
  and the review cycle.
- `card-judgement`: the quality bar every card must clear, distilled from
  thousands of real approve/reject verdicts, with a pre-flight checklist.
- `due-card-redesign`: triage a batch of due, red-flagged or leech cards with
  parallel subagents, agree verdicts and redesigns in chat, apply them, carry
  scheduling over with `copy_scheduling`, and log verdicts so the rules improve.

```
/plugin marketplace add samefarrar/mcp-ankiconnect
/plugin install ankiconnect@mcp-ankiconnect
```

You need [uv](https://docs.astral.sh/uv/) on your `PATH`, and Anki running with
AnkiConnect. The plugin asks for no settings: the server reads AnkiConnect's
port from the add-on's own settings, and opens Anki in the background when a
tool needs it. To override either, set `ANKI_CONNECT_URL` or
`ANKI_AUTO_LAUNCH=false` in the environment Claude runs in.

### Other MCP clients

1. Install the AnkiConnect plugin in Anki:
   - Tools > Add-ons > Get Add-ons...
   - Enter code: `2055492159`
   - Restart Anki

2. Add the server to your client's config. For Claude Desktop:

   On MacOS: `~/Library/Application\ Support/Claude/claude_desktop_config.json`
   On Windows: `%APPDATA%/Claude/claude_desktop_config.json`

   Add this configuration:
   ```json
   {
     "mcpServers": {
       "mcp-ankiconnect": {
         "command": "uv",
         "args": ["run", "--with", "mcp-ankiconnect", "mcp-ankiconnect"]
       }
     }
   }
   ```

3. Restart Anki and the client.

#### Debugging

Since MCP servers run over stdio, debugging can be challenging. For the best debugging
experience, we strongly recommend using the [MCP Inspector](https://github.com/modelcontextprotocol/inspector).
First, clone the repository and install the dependencies:

```bash
git clone https://github.com/samefarrar/mcp-ankiconnect.git
cd mcp-ankiconnect
uv sync
```
You can launch the MCP Inspector via the mcp CLI:

```bash
uv run mcp dev mcp_ankiconnect/server.py
```

Upon launching, the Inspector will display a URL you can access in your browser to begin debugging.
