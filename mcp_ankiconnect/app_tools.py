"""MCP Apps spike: a card-review page rendered inside the Claude conversation.

Why: the redesign pipeline needs a human verdict on many cards at once, and a
page with buttons is quicker than typing "1 ok, 2 reject: …" in chat. Hosts
that support MCP Apps (SEP-1865) render `ui://` HTML resources linked from a
tool's `_meta.ui.resourceUri`; other hosts just see the tool's text result.

The page only records decisions; it never writes to Anki. Applying them stays
with the model, after it reads the log, so the existing approval-then-apply
safeguards in the skills still hold.

The page speaks the MCP Apps postMessage protocol (spec 2026-01-26) by hand,
so it needs no SDK upgrade or external scripts. Check it in the official
reference host (`ext-apps/examples/basic-host`) against this server over
streamable HTTP. Every page fetch, review and submit is appended to
`ui-events.jsonl` beside the decisions log, so a host that announces support
but shows nothing can be told apart from one that never fetched the page.
"""

from __future__ import annotations

import json
import os
from collections import Counter
from datetime import UTC, datetime
from importlib.resources import files
from pathlib import Path
from typing import Any, Literal, NotRequired

from mcp.types import CallToolResult, InitializeRequestParams, TextContent
from typing_extensions import TypedDict

from mcp_ankiconnect.server import (
    ADDITIVE,
    READ_ONLY,
    _format_note_clean,
    get_anki_client,
    handle_anki_connection_error,
    mcp,
)

APP_MIME_TYPE = "text/html;profile=mcp-app"
CARD_REVIEW_URI = "ui://ankiconnect/card-review.html"
UI_EXTENSION = "io.modelcontextprotocol/ui"
DEFAULT_DECISIONS_FILE = Path.home() / ".mcp-ankiconnect" / "decisions.jsonl"
MAX_REVIEW_NOTES = 50
_INSTALL_ROOT = Path(__file__).resolve().parents[1]

# Triage asks "redesign, keep or suspend?" (bad/ok/suspend); approval asks "apply or redo the
# proposal?" (approve/rework). Distinct words per stage: "reject" once meant
# "keep" at triage and "redo" at approval, and a chat fallback inverted it.
Verdict = Literal["bad", "ok", "suspend", "approve", "rework", "skip"]
_VERDICTS: frozenset[str] = frozenset({"bad", "ok", "suspend", "approve", "rework", "skip"})
STAGES: frozenset[str] = frozenset({"triage", "approval"})


class CardDecision(TypedDict):
    """One verdict from the review page."""

    note_id: int
    decision: Verdict
    comment: NotRequired[str]


def _decisions_path() -> Path:
    """Where verdicts go; ANKI_DECISIONS_FILE lets an overlay choose the log."""
    override = os.getenv("ANKI_DECISIONS_FILE")
    return Path(override).expanduser() if override else DEFAULT_DECISIONS_FILE


@mcp.resource(
    CARD_REVIEW_URI,
    name="card-review",
    title="Card review",
    description="Interactive page for reviewing Anki notes one at a time.",
    mime_type=APP_MIME_TYPE,
    meta={
        "ui": {
            # The page loads Space Grotesk; hosts block undeclared origins.
            "csp": {
                "resourceDomains": [
                    "https://fonts.googleapis.com",
                    "https://fonts.gstatic.com",
                ]
            },
            # It draws its own bold border, so skip the host's card border.
            "prefersBorder": False,
        }
    },
)
def card_review_page() -> str:
    """Serve the self-contained review page (no external scripts, for CSP)."""
    log_ui_event("page_fetched", host=host_page_support(_client_params())[1])
    return files("mcp_ankiconnect").joinpath("ui/card_review.html").read_text()


def log_ui_event(event: str, **fields: Any) -> None:
    """Append one line to `ui-events.jsonl` beside the decisions log.

    Why: when a host announces MCP Apps support yet shows no page, this log
    says whether it ever fetched the page. Best effort: a logging failure
    must never break the tool that called it.
    """
    record = {
        "event": event,
        **fields,
        # Which installed copy wrote this: Settings, plugin and .mcpb installs
        # run from different folders and can share this log.
        "pid": os.getpid(),
        "server": str(_INSTALL_ROOT),
        "at": datetime.now(UTC).isoformat(),
    }
    path = _decisions_path().parent / "ui-events.jsonl"
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as log:
            log.write(json.dumps(record) + "\n")
    except OSError:
        pass


@mcp.tool(
    annotations=READ_ONLY,
    meta={
        "ui": {"resourceUri": CARD_REVIEW_URI, "visibility": ["model", "app"]},
        # Deprecated flat key, kept for hosts that still read it (spec 2026-01-26).
        "ui/resourceUri": CARD_REVIEW_URI,
    },
)
@handle_anki_connection_error
async def open_card_review(
    note_ids: list[int],
    context: dict[str, str] | None = None,
    stage: str = "triage",
) -> CallToolResult:
    """Show notes on a one-card-at-a-time review page, in MCP Apps hosts.

    The user's verdicts are written to the decisions log (not to Anki), and the
    page posts a summary message into the conversation when they submit. The
    text result says whether the connected app announced MCP Apps support.
    Announcement is only a hint (some hosts draw pages without it, some
    announce it and draw nothing): if the user can't see the page, present the
    notes in chat. When support was not announced, the text carries the notes.

    Args:
        note_ids: Notes to review, in display order (at most 50).
        context: Optional note ID (as a string) -> text shown under the card,
            e.g. the triage reason or a proposed redesign.
        stage: "triage" (buttons Redesign / Keep / Suspend, recorded as bad /
            ok / suspend) or "approval" (Apply / Rework / Skip, recorded as approve /
            rework / skip).
    """
    if stage not in STAGES:
        return _error(f"`stage` must be one of {sorted(STAGES)}.")
    if not note_ids:
        return _error("`note_ids` must not be empty.")
    if len(note_ids) > MAX_REVIEW_NOTES:
        return _error(f"at most {MAX_REVIEW_NOTES} notes per page.")

    async with get_anki_client() as anki:
        found = {n["noteId"]: n for n in await anki.notes_info(note_ids) if n}
    notes = [
        {**_format_note_clean(found[nid]), "context": (context or {}).get(str(nid))}
        for nid in note_ids
        if nid in found
    ]
    missing = [n for n in note_ids if n not in found]
    supported, host = host_page_support(_client_params())
    log_ui_event(
        "review_opened", notes=len(notes), page_supported=supported, host=host
    )
    data = {
        "stage": stage,
        "page_supported": supported,
        "host": host,
        "notes": notes,
        "missing": missing,
    }
    return CallToolResult(
        content=[TextContent(type="text", text=_summary(data))],
        structuredContent=data,
    )


def _error(message: str) -> CallToolResult:
    """A SYSTEM_ERROR result, flagged as an error to the host."""
    text = TextContent(type="text", text=f"SYSTEM_ERROR: {message}")
    return CallToolResult(content=[text], isError=True)


def _summary(data: dict[str, Any]) -> str:
    """The model's view of a review: one line if a page shows, else the notes.

    Why: structuredContent feeds the page; repeating every card in the text
    would put the whole batch in the model's context twice.
    """
    gone = f", {len(data['missing'])} not found" if data["missing"] else ""
    head = f"{len(data['notes'])} notes{gone}"
    if data["page_supported"]:
        return (
            f"Opened the review page for {head} in {data['host']}. Wait for the "
            "user's submit message; if they say no page appeared, use chat."
        )
    return (
        f"{data['host']} did not announce MCP Apps support, so the review page "
        f"may not appear ({head}). Ask the user whether they can see it; if not, "
        "present these notes in chat:\n"
        + json.dumps(data["notes"], ensure_ascii=False)
    )


def host_page_support(params: InitializeRequestParams | None) -> tuple[bool, str]:
    """Whether the connected app announced MCP Apps support, and its name.

    Why: the model gets the tool's data whether or not a page rendered, so it
    cannot tell by looking. The spec has hosts advertise the
    `io.modelcontextprotocol/ui` extension, with our MIME type, when they
    connect (SEP-1724). It is a hint, not proof: the official reference host
    renders pages without advertising, and Cowork advertised yet drew nothing.
    """
    if params is None:
        return False, "unknown"
    extensions = (params.capabilities.model_extra or {}).get("extensions")
    ui = extensions.get(UI_EXTENSION) if isinstance(extensions, dict) else None
    mime_types = ui.get("mimeTypes") if isinstance(ui, dict) else None
    supported = isinstance(mime_types, list) and APP_MIME_TYPE in mime_types
    return supported, params.clientInfo.name


def _client_params() -> InitializeRequestParams | None:
    """The current client's initialize parameters, or None outside a session."""
    try:
        return mcp.get_context().session.client_params
    except (ValueError, LookupError, AttributeError):
        return None


@mcp.tool(annotations=ADDITIVE, meta={"ui": {"visibility": ["app"]}})
@handle_anki_connection_error
async def record_card_decisions(decisions: list[CardDecision]) -> str:
    """Append the review page's verdicts to the decisions log (JSONL).

    App-only: hosts hide it from the model, so a verdict in the log always
    came from a human click. Nothing in Anki changes.

    Args:
        decisions: One entry per note: note_id, decision (bad/ok/suspend
            at triage, approve/rework/skip at approval) and an optional comment.
    """
    bad = [d for d in decisions if d.get("decision") not in _VERDICTS]
    if bad:
        return f"SYSTEM_ERROR: unknown decision(s) {bad}; use {sorted(_VERDICTS)}."

    path = _decisions_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).isoformat(timespec="seconds")
    with path.open("a", encoding="utf-8") as log:
        for d in decisions:
            log.write(json.dumps({**d, "recorded_at": stamp}) + "\n")

    log_ui_event("decisions_recorded", count=len(decisions))
    counts = Counter(d["decision"] for d in decisions)
    tally = ", ".join(f"{n} {verdict}" for verdict, n in sorted(counts.items()))
    return f"Recorded {len(decisions)} decisions ({tally}) in {path}."
