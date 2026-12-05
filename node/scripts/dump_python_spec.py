"""Dump the Python server's MCP surface as JSON: the port's parity oracle.

Run from the repo root: uv run python node/scripts/dump_python_spec.py
Writes node/test/fixtures/python-spec.json. Re-run when the Python changes.
"""

import asyncio
import json
from pathlib import Path

import mcp_ankiconnect.main as main_mod
from mcp_ankiconnect import server_prompts


async def dump() -> dict:
    mcp = main_mod.mcp
    tools = await mcp.list_tools()
    resources = await mcp.list_resources()
    return {
        "instructions": mcp.instructions,
        "tools": [
            t.model_dump(mode="json", by_alias=True, exclude_none=True) for t in tools
        ],
        "resources": [
            r.model_dump(mode="json", by_alias=True, exclude_none=True)
            for r in resources
        ],
        "prompts": {
            name: getattr(server_prompts, name)
            for name in (
                "claude_review_instructions",
                "flashcard_guidelines",
                "server_instructions",
                "search_syntax_guide",
            )
        },
        "ask_tier": sorted(main_mod.ASK_TIER),
    }


out = Path(__file__).resolve().parents[1] / "test" / "fixtures" / "python-spec.json"
out.write_text(json.dumps(asyncio.run(dump()), indent=2, ensure_ascii=False) + "\n")
print(f"wrote {out}")
