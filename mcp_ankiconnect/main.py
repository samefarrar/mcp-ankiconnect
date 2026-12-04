import logging
import os

import mcp_ankiconnect.app_tools  # registers the MCP Apps review page
import mcp_ankiconnect.collection_tools  # registers parity tools
import mcp_ankiconnect.edit_tools  # noqa: F401  # registers edit/inspect tools
from mcp_ankiconnect.server import mcp

logger = logging.getLogger(__name__)


# Dropped in `safe` mode: deleting notes is the one write that the journal cannot undo.
ASK_TIER = {"delete_notes"}


def apply_tool_mode(mode: str | None = None) -> None:
    """ANKI_TOOLS: `all` (default), `safe` (all but delete_notes) or `read` (read-only plus sync).

    A filter for honest agents, not a security boundary: whoever holds the
    AnkiConnect key can still call it directly.
    """
    mode = mode or os.environ.get("ANKI_TOOLS", "all")
    if mode == "all":
        return
    if mode not in ("safe", "read"):
        raise ValueError(f"ANKI_TOOLS must be all, safe or read, not {mode!r}")
    manager = mcp._tool_manager
    for tool in manager.list_tools():
        read_only = bool(tool.annotations and tool.annotations.readOnlyHint)
        keep = tool.name not in ASK_TIER if mode == "safe" else read_only or tool.name == "sync"
        if not keep:
            manager.remove_tool(tool.name)


def configure_http() -> None:
    """Serve over streamable HTTP (for agents in other containers) on ANKI_MCP_HOST:ANKI_MCP_PORT.

    ANKI_MCP_ALLOWED_HOSTS (comma-separated host:port patterns) extends the
    DNS-rebinding allowlist, which otherwise accepts only localhost.
    """
    mcp.settings.host = os.environ.get("ANKI_MCP_HOST", "127.0.0.1")
    mcp.settings.port = int(os.environ.get("ANKI_MCP_PORT", "8000"))
    extra = [h for h in os.environ.get("ANKI_MCP_ALLOWED_HOSTS", "").split(",") if h]
    security = mcp.settings.transport_security
    if security is not None and extra:
        security.allowed_hosts = [*security.allowed_hosts, *extra]


def main():
    """Main entry point for the package."""
    logger.info("Starting MCP-AnkiConnect server")
    apply_tool_mode()
    if os.environ.get("ANKI_MCP_TRANSPORT") == "http":
        configure_http()
        mcp.run(transport="streamable-http")
    else:
        mcp.run()


if __name__ == "__main__":
    main()
