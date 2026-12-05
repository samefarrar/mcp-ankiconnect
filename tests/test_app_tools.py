"""Tests for the MCP Apps card-review page in `mcp_ankiconnect.app_tools`.

The page's JavaScript is checked in the official reference host (see the
module docstring in `app_tools.py`); these tests pin the server side: the
metadata that links the page, the result each audience gets (a short text for
the model, structured data for the page), the app-only decision log, and the
UI event log used to debug hosts that announce support but show nothing.
"""

import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from mcp.types import (
    CallToolResult,
    ClientCapabilities,
    Implementation,
    InitializeRequestParams,
)

from mcp_ankiconnect.ankiconnect_client import AnkiConnectClient
from mcp_ankiconnect.app_tools import (
    APP_MIME_TYPE,
    CARD_REVIEW_URI,
    host_page_support,
    open_card_review,
    record_card_decisions,
)

UI_CAPS = {"extensions": {"io.modelcontextprotocol/ui": {"mimeTypes": [APP_MIME_TYPE]}}}


@pytest.fixture
def anki():
    mock = MagicMock(spec=AnkiConnectClient)
    mock.notes_info = AsyncMock()
    return mock


@pytest.fixture(autouse=True)
def patch_client(anki):
    with patch("mcp_ankiconnect.app_tools.get_anki_client") as cm:
        cm.return_value.__aenter__.return_value = anki
        cm.return_value.__aexit__ = AsyncMock(return_value=None)
        yield cm


@pytest.fixture(autouse=True)
def decisions_file(tmp_path, monkeypatch):
    # Autouse: no test may write to the real ~/.mcp-ankiconnect.
    path = tmp_path / "decisions.jsonl"
    monkeypatch.setenv("ANKI_DECISIONS_FILE", str(path))
    return path


@pytest.fixture
def events(decisions_file):
    """Read back the UI event log that sits beside the decisions log."""
    path = decisions_file.parent / "ui-events.jsonl"
    return lambda: [json.loads(x) for x in path.read_text().splitlines()]


def _params(
    capabilities: dict, name: str = "claude-desktop"
) -> InitializeRequestParams:
    return InitializeRequestParams(
        protocolVersion="2025-06-18",
        capabilities=ClientCapabilities.model_validate(capabilities),
        clientInfo=Implementation(name=name, version="1"),
    )


@pytest.fixture
def ui_host(monkeypatch):
    """Pretend the connected app announced MCP Apps support."""
    monkeypatch.setattr(
        "mcp_ankiconnect.app_tools._client_params", lambda: _params(UI_CAPS)
    )


def _notes(*pairs: tuple[int, str]) -> list[dict]:
    return [
        {"noteId": nid, "modelName": "Basic", "tags": [],
         "fields": {"Front": {"value": front}, "Back": {"value": ""}}}
        for nid, front in pairs
    ]


async def _tools():
    import mcp_ankiconnect.main  # noqa: F401  # registers every tool module
    from mcp_ankiconnect.server import mcp

    return {t.name: t for t in await mcp.list_tools()}


# --- Linking the tool to its page ---


async def test_open_card_review_links_the_page():
    tool = (await _tools())["open_card_review"]
    assert tool.meta["ui"]["resourceUri"] == CARD_REVIEW_URI
    assert "model" in tool.meta["ui"]["visibility"]


async def test_open_card_review_also_sends_the_deprecated_link_key():
    # The spec keeps the flat key for hosts that still read it.
    tool = (await _tools())["open_card_review"]
    assert tool.meta["ui/resourceUri"] == CARD_REVIEW_URI


async def test_record_decisions_is_app_only():
    # Hidden from the model, so only a human click can record a verdict.
    tool = (await _tools())["record_card_decisions"]
    assert tool.meta["ui"]["visibility"] == ["app"]


async def test_page_resource_is_registered_as_mcp_app_html(events):
    from mcp_ankiconnect.server import mcp

    resources = {str(r.uri): r for r in await mcp.list_resources()}
    assert resources[CARD_REVIEW_URI].mimeType == APP_MIME_TYPE
    contents = list(await mcp.read_resource(CARD_REVIEW_URI))
    assert "ui/initialize" in contents[0].content
    # Regression aid: whether a host ever fetched the page is now on record.
    assert events()[-1]["event"] == "page_fetched"


# --- What each audience gets back ---


async def test_page_gets_clean_notes_in_order(anki):
    anki.notes_info.return_value = _notes((2, "<b>Q2</b>"), (1, "Q1"))
    result = await open_card_review(note_ids=[1, 2], context={"2": "leaks c1"})

    assert isinstance(result, CallToolResult)
    data = result.structuredContent
    assert [n["noteId"] for n in data["notes"]] == [1, 2]
    assert data["notes"][0]["fields"] == {"Front": "Q1"}
    # The shared cleaner keeps light formatting; the page strips it for display.
    assert data["notes"][1]["fields"]["Front"] == "<b>Q2</b>"
    assert data["notes"][1]["context"] == "leaks c1"
    assert data["missing"] == []


async def test_model_gets_a_one_line_summary_when_a_page_is_shown(anki, ui_host):
    anki.notes_info.return_value = _notes((1, "Q1"), (2, "Q2"))
    result = await open_card_review(note_ids=[1, 2, 3])

    text = result.content[0].text
    assert "2 notes" in text and "1 not found" in text
    assert "submit" in text
    assert "Q1" not in text  # the card text stays in structuredContent
    assert result.structuredContent["page_supported"] is True


async def test_model_gets_the_notes_when_support_was_not_announced(anki):
    # Regression: the official reference host renders the page without
    # announcing support, and Cowork announced support but drew nothing, so
    # an unannounced host only *may* lack the page. The model must still be
    # able to present the cards in chat from the text alone.
    anki.notes_info.return_value = _notes((1, "Q1"))
    result = await open_card_review(note_ids=[1])

    text = result.content[0].text
    assert "may not appear" in text
    assert "ask" in text.lower()
    assert "Q1" in text
    assert result.structuredContent["page_supported"] is False
    assert result.structuredContent["host"] == "unknown"


async def test_missing_notes_are_reported(anki):
    anki.notes_info.return_value = [{}]  # AnkiConnect's shape for an unknown id
    result = await open_card_review(note_ids=[99])
    assert result.structuredContent["notes"] == []
    assert result.structuredContent["missing"] == [99]


@pytest.mark.parametrize("note_ids", [[], list(range(51))])
async def test_bad_input_is_a_flagged_system_error(note_ids):
    result = await open_card_review(note_ids=note_ids)
    assert result.isError is True
    assert result.content[0].text.startswith("SYSTEM_ERROR")


async def test_opening_a_review_is_logged(anki, ui_host, events):
    anki.notes_info.return_value = _notes((1, "Q1"))
    await open_card_review(note_ids=[1])
    last = events()[-1]
    assert last["event"] == "review_opened"
    assert last["notes"] == 1 and last["page_supported"] is True
    assert last["host"] == "claude-desktop"


# --- The decision log ---


async def test_record_decisions_appends_jsonl(decisions_file, events):
    out = await record_card_decisions(
        decisions=[
            {"note_id": 1, "decision": "bad"},
            {"note_id": 2, "decision": "ok", "comment": "hint gives it away"},
        ]
    )
    await record_card_decisions(decisions=[{"note_id": 3, "decision": "skip"}])

    lines = [json.loads(x) for x in decisions_file.read_text().splitlines()]
    assert [x["note_id"] for x in lines] == [1, 2, 3]
    assert lines[1]["comment"] == "hint gives it away"
    assert all("recorded_at" in x for x in lines)
    assert "2 decisions" in out and "1 bad" in out and "1 ok" in out
    assert events()[-1] == {**events()[-1], "event": "decisions_recorded", "count": 1}


@pytest.mark.parametrize("word", ["bad", "ok", "suspend", "approve", "rework", "skip"])
async def test_record_decisions_accepts_both_stages_words(decisions_file, word):
    out = await record_card_decisions(decisions=[{"note_id": 1, "decision": word}])
    assert not out.startswith("SYSTEM_ERROR")


@pytest.mark.parametrize("word", ["maybe", "reject"])
async def test_record_decisions_refuses_unknown_verdicts(decisions_file, word):
    # Regression: "reject" meant "keep" at triage and "redo" at approval.
    out = await record_card_decisions(decisions=[{"note_id": 1, "decision": word}])
    assert out.startswith("SYSTEM_ERROR")
    assert not decisions_file.exists()


async def test_every_event_names_the_server_that_wrote_it(anki, events):
    # Regression: a page_fetched line appeared minutes before a review and
    # nothing said which installed copy (plugin, bundle, Settings) wrote it.
    import os
    from pathlib import Path

    from mcp_ankiconnect import app_tools
    from mcp_ankiconnect.server import mcp

    list(await mcp.read_resource(CARD_REVIEW_URI))
    anki.notes_info.return_value = _notes((1, "Q1"))
    await open_card_review(note_ids=[1])
    fetched, opened = events()[-2:]
    for line in (fetched, opened):
        assert line["pid"] == os.getpid()
        assert line["server"] == str(Path(app_tools.__file__).resolve().parents[1])
        assert "host" in line
    assert fetched["event"] == "page_fetched" and fetched["host"] == "unknown"


def test_event_log_failure_never_breaks_a_tool(monkeypatch, tmp_path):
    from mcp_ankiconnect.app_tools import log_ui_event

    blocker = tmp_path / "a-file"
    blocker.write_text("x")
    monkeypatch.setenv("ANKI_DECISIONS_FILE", str(blocker / "decisions.jsonl"))
    log_ui_event("page_fetched")  # parent is a file: must not raise


# --- Does the connected app say it can display the page? ---


def test_host_that_advertises_mcp_apps_is_supported():
    assert host_page_support(_params(UI_CAPS)) == (True, "claude-desktop")


@pytest.mark.parametrize(
    "caps",
    [
        {},
        {"extensions": {}},
        {"extensions": {"io.modelcontextprotocol/ui": {"mimeTypes": ["text/plain"]}}},
        {"extensions": {"io.modelcontextprotocol/ui": "yes"}},
    ],
)
def test_host_without_the_extension_is_not_supported(caps):
    assert host_page_support(_params(caps, "cowork"))[0] is False


def test_unknown_host_is_not_supported():
    # Called outside a client session (e.g. directly in tests).
    assert host_page_support(None) == (False, "unknown")


@pytest.mark.parametrize("stage", ["triage", "approval"])
async def test_stage_reaches_the_page(anki, stage):
    # The page labels its buttons per stage (Redesign/Keep vs Apply/Rework),
    # so one word never means opposite things at the two stages.
    anki.notes_info.return_value = _notes((1, "Q1"))
    result = await open_card_review(note_ids=[1], stage=stage)
    assert result.structuredContent["stage"] == stage


async def test_unknown_stage_is_an_error():
    result = await open_card_review(note_ids=[1], stage="vibes")
    assert result.isError is True


async def test_page_declares_its_font_origins_and_border():
    # The page loads Space Grotesk; hosts block undeclared origins (CSP
    # default-src 'none'). It draws its own bold border, so it opts out of
    # the host's card border.
    from mcp_ankiconnect.server import mcp

    resource = {str(r.uri): r for r in await mcp.list_resources()}[CARD_REVIEW_URI]
    ui = resource.meta["ui"]
    assert set(ui["csp"]["resourceDomains"]) == {
        "https://fonts.googleapis.com",
        "https://fonts.gstatic.com",
    }
    assert ui["prefersBorder"] is False
