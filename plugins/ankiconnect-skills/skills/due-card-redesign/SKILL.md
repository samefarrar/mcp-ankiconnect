---
name: due-card-redesign
description: "Triage and redesign a batch of badly designed Anki cards, with the user's verdict on each and their scheduling carried over. Use when the user asks to fix their due cards, red flags or leeches, or to rework a redesign they sent back."
---

# Due-card triage and redesign

It needs the ankiconnect tools, subagents and a scratch working directory. Load
**card-judgement** before any triage or redesign, and make every subagent load it too. A personal
overlay skill may set the deck, tags, flag meanings, paths and exclusions; its settings replace the
defaults below.

**Write to Anki only from step 7, and only what the user approved.** Steps 1–6 read Anki and write
local files.

## Working directory and records

Use `WORK = <root>/<YYYY-MM-DD>/`, where `<root>` is the overlay's path or else `./anki-redesign/`.
Files, all JSON, written with the Write tool and validated by re-reading:

| File | Holds |
|---|---|
| `notes.json` | the gathered notes: `nid`, `model`, `tags`, `fields`, `card_ids`, `lapses`, `flag` |
| `chunk{i}.json` → `class{i}.json` | triage input and output (format in `rubric.md`) |
| `verdicts.json` | the user's triage verdicts: `{nid: {"verdict", "comment"}}` |
| `rd{i}.json` → `prop{i}.json` | redesign input and output (format in `redesign_brief.md`) |
| `decisions.json` | approval per note and per piece: approve, rework (with comment), keep_original, edit, exclude |
| `applied.json` | what was written, with the **original fields** of every in-place edit, for undo |
| `<root>/ledger.jsonl` | one line per note ever triaged (`nid`, date, verdict), so later sessions skip it |
| judgements log | one line per user verdict (below); the overlay names its path, else `<root>/judgements.jsonl` |

Judgements log record (append-only: add new lines and leave earlier ones as written):
`{"date", "stage": "triage"|"redesign"|"rework", "nid", "cycle", "claude": {verdict or proposal},
"user": {"verdict": "bad"|"ok"|"suspend"|"approve"|"rework"|"keep_original"|"edit"|"exclude", "comment"}, "issues": [codes]}`

## Steps

1. **Gather.** Build the set with `search_notes(query, limit=100, return_card_content=true)`, paging
   with narrower queries if needed:
   - due today: `is:due -is:suspended`
   - red flags (always included, due or not): `flag:1`
   - leeches or struggling cards: `tag:leech`, or `find_struggling_cards`
   - specific notes: `nid:123,456`

   Exclude notes tagged `redesigned::*`, notes already in `ledger.jsonl`, and Image Occlusion notes
   (the **image-occlusion** skill remakes those). Add `lapses`, `card_ids` and the flag with
   `inspect_cards(note_ids=[…], properties=["identity", "scheduling", "state"])`. Images appear as
   `[image: filename]`; `retrieve_media_file` shows one. Done when `notes.json` is written and the user
   has the count.
2. **Chunk** into files of about 35 notes, and write down the user's context for triage: their exam
   or course, level, specialty and any scope they set, from memory, preferences, the overlay and this
   conversation. If none of these says what they are studying for, ask once.
3. **Triage in parallel.** Launch one subagent per chunk in a single message (a fast model is
   enough). Prompt: "Load the card-judgement skill and follow `${CLAUDE_SKILL_DIR}/rubric.md`.
   The user's context: <their exam or course, level, specialty and any scope they set>. Classify
   `WORK/chunk{i}.json` and write `WORK/class{i}.json`." Done when the merged rows give
   every nid exactly one verdict. Red-flagged notes count as the user's own "bad" verdict.
4. **Verdicts, on the review page or in chat.** Show only the notes judged bad or suspend, in
   batches of about ten. **Review page** (preferred where the app displays it): call
   `open_card_review(note_ids, context, stage="triage")` with `"<verdict> · <issue codes>:
   <reason>"` per note, so the user sees whether you suggest redesigning or suspending. The buttons
   are Redesign / Keep / Suspend, recorded as `bad`, `ok` or `suspend`, and a comment of "delete" is
   that action. A note left undecided stays out of the ledger and comes back next session. The
   tool's text says whether the app announced page support, which is a hint rather than proof. If it
   did, wait for the submit message. If it did not, or the user says no page appeared, present the
   notes in chat for the rest of the session. **Chat:** number, the cleaned card text, your
   suggestion, the issue codes and the one-line reason. Print this legend with every batch:
   `bad` = redesign it · `ok` = keep it as it is · `suspend` · `delete`. Replies look like
   `1 ok · 2 bad · 3 suspend · 4 bad: also cut the dose`. A bare "go" accepts the batch as judged.
   Write `verdicts.json`, append every decided note to `ledger.jsonl`, and append each verdict to
   the judgements log. If the user says "you decide", record `"user": {"verdict": "delegated"}` so
   the log keeps Claude's verdicts apart from the user's.
5. **Redesign in parallel.** Queue `suspend` verdicts and "delete" comments for step 7. Chunk the remaining bad notes with their triage reason and the user's comment, then
   launch one subagent per chunk: "Load card-judgement and follow `${CLAUDE_SKILL_DIR}/
   redesign_brief.md`. Redesign `WORK/rd{i}.json` and write `WORK/prop{i}.json`." Merge, then check
   every proposal yourself: field names match the model (from `list_decks_and_notes`), the in-place
   piece's model equals the original's, no image was lost without a reason, and no cloze number is
   dropped on an in-place edit. Re-run the pre-flight checklist on anything that looks
   borderline. Done when every bad note has a proposal that passes these checks.
6. **Approval, on the review page or in chat.** For each note show the original, then every
   proposed piece labelled `2a`, `2b`… with its cloze hidden-side view when it is a cloze.
   **Review page:** `open_card_review(note_ids, context, stage="approval")` shows the original
   card; put the proposed pieces in its `context` as plain text (`2a [Cloze] …`, `2b [Basic] Front
   … / Back …`). The buttons are Apply / Rework / Keep original, reported as `approve` (apply
   the whole proposal), `rework` (the comment says why) or `keep_original` (drop the proposal and
   leave the card as it is). A comment such as "exclude 2b" or "edit 2a: <text>" applies to that
   piece, and a note left undecided waits for the next round. **Chat:** print this legend with
   every batch: `approve` = apply the proposal · `rework` = redesign it again (say why) ·
   `keep_original` = leave the card as it is · `exclude 2b` · `edit 2a: <text>`. Replies look like
   `2 approve · 3 rework: hint gives it away · 4b exclude · 5a edit: <text>`. Write
   `decisions.json` and append each decision to the judgements log.
7. **Apply, approved items only.** Record each original's fields in `applied.json` first.
   - In-place piece: `update_note_fields(note_id, fields)`, keeping the note's history.
   - New pieces: `add_notes([…])`, tagged with the original's tags plus `redesigned::<date>`; store
     any approved, newly found images first with `store_media_file`.
   - Replaced originals (no in-place piece): `set_suspended(card_ids, true)` and
     `update_note_tags(add=["redesigned::replaced"])`.
   - In-place originals: `update_note_tags(add=["redesigned::<date>"])`.
   - Queued actions: `set_suspended` for suspend verdicts, and `delete_notes(confirm=true)` only
     for notes the user said to delete in this session.
   - Clear handled red flags with `set_card_flag(card_ids, "none")`.
8. **Scheduling transfer.** New cards would otherwise start from scratch. Get their card IDs
   with `inspect_cards(note_ids=[new nids])`, show a dry-run table (original → new cards, interval,
   ease), and after the user agrees, call `copy_scheduling(target_card_ids, source_note_id=original)`.
   Skip notes whose issues include OUTDATED or TYPO: corrected facts are relearned from new. Redo
   any "mismatch" rows; log results in `applied.json`.
9. **Rework.** Archive each proposal sent back in `decisions.json` under `rework_v<cycle>`, then
   send those notes to one subagent with `redesign_brief.md` in rework mode (the proposal, the
   user's comment and earlier reworks). Repeat steps 6–9 until nothing is sent back.
10. **Distil.** Always the final step. Read this session's lines in the judgements log, and look for
    repeated rework reasons, overrides of "bad" flags, edits and excluded pieces. Propose changes
    to the user's personal judgement skill (or, if there is none, offer to start one) as a diff, and
    apply only what they approve.

## Gotchas

- **Writes can fail silently.** `set_card_flag` and `copy_scheduling` re-read cards and report each
  as set, copied, unchanged or mismatch; read those reports rather than assuming success.
- **Filtered decks.** A card sitting in a filtered deck reports that deck; new notes go to the home
  deck (ask, or use the overlay's default).
- **Orphan clozes.** An in-place cloze edit that drops a number leaves an empty card. Keep the
  numbering, or make the piece a new note instead.
- **Undo** an in-place edit with `update_note_fields` and the original in `applied.json`.
- **Guideline sites.** Some (nice.org.uk, for one) block automated fetches; fall back to mirrors or
  formularies and name the source used.
