"""Entry point for the .mcpb bundle (server type "uv").

The host runs `uv run --directory <bundle> server.py`; uv installs this
project from the bundled pyproject.toml and uv.lock, then this starts the
same stdio server as the `mcp-ankiconnect` console script.
"""

from mcp_ankiconnect.main import main

if __name__ == "__main__":
    main()
