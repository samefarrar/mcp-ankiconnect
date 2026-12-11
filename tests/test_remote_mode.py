import json

import httpx
import pytest

import mcp_ankiconnect.collection_tools as ct
import mcp_ankiconnect.main as main_mod
from mcp_ankiconnect.ankiconnect_client import AnkiAction, AnkiConnectClient


def _kept(monkeypatch, mode):
    manager = main_mod.mcp._tool_manager
    monkeypatch.setattr(manager, "_tools", dict(manager._tools))  # restored after the test
    main_mod.apply_tool_mode(mode)
    return {t.name for t in manager.list_tools()}


def test_ask_tier_names_are_real_tools():
    names = {t.name for t in main_mod.mcp._tool_manager.list_tools()}
    assert main_mod.ASK_TIER <= names


def test_read_mode_keeps_read_only_tools_and_sync(monkeypatch):
    kept = _kept(monkeypatch, "read")
    assert {"num_cards_due_today", "sync"} <= kept
    assert not kept & {"add_note", "submit_reviews", "delete_notes"}


def test_safe_mode_allows_edits_but_not_the_ask_tier(monkeypatch):
    kept = _kept(monkeypatch, "safe")
    assert {"submit_reviews", "update_note_fields", "reschedule_cards", "create_deck", "change_deck", "copy_scheduling"} <= kept
    assert "delete_notes" not in kept


def test_unknown_mode_fails_loudly():
    with pytest.raises(ValueError):
        main_mod.apply_tool_mode("readonly")


def _client(handler):
    anki = AnkiConnectClient()
    anki.client = httpx.AsyncClient(
        base_url="http://anki.test", transport=httpx.MockTransport(handler)
    )
    return anki


@pytest.mark.asyncio
async def test_api_key_is_sent(monkeypatch):
    monkeypatch.setenv("ANKI_CONNECT_API_KEY", "s3cret")
    seen = {}

    def handler(request):
        seen.update(json.loads(request.content))
        return httpx.Response(200, json={"result": [], "error": None})

    await _client(handler).invoke(AnkiAction.DECK_NAMES)
    assert seen["key"] == "s3cret"


@pytest.mark.asyncio
async def test_field_edit_journals_the_old_note(monkeypatch, tmp_path):
    log = tmp_path / "writes.jsonl"
    monkeypatch.setenv("ANKI_WRITE_LOG", str(log))
    calls = []

    def handler(request):
        body = json.loads(request.content)
        calls.append(body["action"])
        result = [{"noteId": 7, "fields": {"Front": {"value": "old"}}}]
        return httpx.Response(200, json={"result": result if body["action"] == "notesInfo" else None, "error": None})

    await _client(handler).update_note_fields({"id": 7, "fields": {"Front": "new"}})
    assert calls == ["notesInfo", "updateNoteFields"]  # read first, then write
    entry = json.loads(log.read_text())
    assert entry["tool"] == "update_note_fields"
    assert entry["before"][0]["fields"]["Front"]["value"] == "old"


@pytest.mark.asyncio
async def test_sync_cooldown_skips_a_second_sync(monkeypatch):
    monkeypatch.setenv("ANKI_SYNC_COOLDOWN", "300")
    monkeypatch.setattr(ct, "_last_sync", float("-inf"))
    count = []

    class Fake:
        async def __aenter__(self):
            return self
        async def __aexit__(self, *a):
            return None
        async def sync(self):
            count.append(1)
        async def deck_names(self):
            return []

    monkeypatch.setattr(ct, "get_anki_client", lambda: Fake())
    await ct.sync()
    assert "skipped" in await ct.sync()
    assert len(count) == 1


def test_http_settings_extend_allowed_hosts(monkeypatch):
    settings = main_mod.mcp.settings
    monkeypatch.setattr(settings, "host", settings.host)
    monkeypatch.setattr(settings, "port", settings.port)
    sec = settings.transport_security
    monkeypatch.setattr(sec, "allowed_hosts", list(sec.allowed_hosts))
    monkeypatch.setenv("ANKI_MCP_HOST", "0.0.0.0")
    monkeypatch.setenv("ANKI_MCP_PORT", "9123")
    monkeypatch.setenv("ANKI_MCP_ALLOWED_HOSTS", "172.17.0.1:*")
    main_mod.configure_http()
    assert (settings.host, settings.port) == ("0.0.0.0", 9123)
    assert "172.17.0.1:*" in sec.allowed_hosts and "localhost:*" in sec.allowed_hosts


@pytest.mark.asyncio
async def test_reschedule_journals_the_old_cards(monkeypatch, tmp_path):
    log = tmp_path / "writes.jsonl"
    monkeypatch.setenv("ANKI_WRITE_LOG", str(log))
    calls = []

    def handler(request):
        body = json.loads(request.content)
        calls.append(body["action"])
        result = [{"cardId": 5, "due": 10, "interval": 3}] if body["action"] == "cardsInfo" else True
        return httpx.Response(200, json={"result": result, "error": None})

    await _client(handler).set_due_date([5], "0")
    assert calls == ["cardsInfo", "setDueDate"]
    assert json.loads(log.read_text())["before"][0]["due"] == 10
