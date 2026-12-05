"""Checks that the Claude Code plugin wrapper stays in step with the server.

The repo doubles as a plugin: `.mcp.json` launches this package and the
skills in `skills/` tell the model which tools to call. Both drift silently
when a tool or entry point is renamed, so these tests pin them.
"""

import json
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILL_FILES = sorted((ROOT / "skills").rglob("*.md"))
# Backticked calls such as `copy_scheduling(target_card_ids, …)`.
TOOL_CALL = re.compile(r"`([a-z][a-z_]+)\(")
# Backticked words in the tool table, e.g. `list_tags`.
BACKTICKED_WORD = re.compile(r"`([a-z]+(?:_[a-z]+)+)`")


# Every tool the Node server registers (node/test/nodeTools.test.ts keeps it
# current). Skills may name a tool either server has, such as the Node-only
# image occlusion tools.
NODE_TOOLS = ROOT / "node/test/fixtures/node-tools.json"


async def _tool_names() -> set[str]:
    """Tools registered by the Python server or the Node server."""
    import mcp_ankiconnect.main  # noqa: F401  # registers every tool module
    from mcp_ankiconnect.server import mcp

    python_tools = {t.name for t in await mcp.list_tools()}
    return python_tools | set(json.loads(NODE_TOOLS.read_text()))


async def test_skills_only_call_registered_tools():
    tools = await _tool_names()
    unknown = {
        f"{path.relative_to(ROOT)}: {name}"
        for path in SKILL_FILES
        for name in TOOL_CALL.findall(path.read_text())
        if name not in tools
    }
    assert unknown == set()


async def test_card_writing_names_only_real_tools():
    """card-writing is the mechanics skill: every snake_case name it puts in
    backticks must be a tool, or one of the few parameters it explains."""
    tools = await _tool_names()
    parameters = {"today_only", "card_id"}
    text = (ROOT / "skills/card-writing/SKILL.md").read_text()
    named = set(BACKTICKED_WORD.findall(text)) - parameters
    assert named - tools == set()


def test_mcp_json_launches_the_package_entry_point():
    scripts = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["scripts"]
    server = json.loads((ROOT / ".mcp.json").read_text())["mcpServers"]["ankiconnect"]
    assert server["args"][-1] in scripts
    assert "${CLAUDE_PLUGIN_ROOT}" in server["args"]


def test_plugin_version_matches_package():
    package = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
    plugin = json.loads((ROOT / ".claude-plugin/plugin.json").read_text())
    assert plugin["version"] == package["version"]


def test_plugin_declares_no_user_settings():
    """Regression: the Claude desktop app (Cowork) refuses to start a plugin
    server that needs user settings, reporting `user_config_unsupported`.
    The server detects the AnkiConnect port and defaults auto-launch on, so
    the plugin must ask for nothing; overrides go through the environment."""
    plugin = json.loads((ROOT / ".claude-plugin/plugin.json").read_text())
    assert "userConfig" not in plugin
    assert "user_config" not in (ROOT / ".mcp.json").read_text()


def test_mcpb_manifest_matches_package():
    """The .mcpb bundle is built from this package; its version must match."""
    manifest = json.loads((ROOT / "mcpb/manifest.json").read_text())
    package = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
    assert manifest["version"] == package["version"]
    # Regression: Claude Code's bundle loader rejects type "uv" (MCPB 0.4):
    # "Expected 'python' | 'node' | 'binary'". Type "python" with an
    # mcp_config that runs uv keeps uv resolving the dependencies.
    assert manifest["server"]["type"] == "python"
    assert manifest["server"]["mcp_config"]["command"] == "uv"


def test_committed_bundle_holds_the_current_source():
    """Regression guard: a stale bundle ships old server code. Rebuild with
    scripts/build_mcpb.sh after changing anything under mcp_ankiconnect/."""
    import zipfile

    with zipfile.ZipFile(ROOT / "bundle/ankiconnect.mcpb") as bundle:
        names = set(bundle.namelist())
        for path in (ROOT / "mcp_ankiconnect").rglob("*"):
            if path.is_file() and "__pycache__" not in path.parts:
                rel = path.relative_to(ROOT).as_posix()
                assert rel in names, f"{rel} missing from bundle"
                assert bundle.read(rel) == path.read_bytes(), f"{rel} is stale"
        assert json.loads(bundle.read("manifest.json")) == json.loads(
            (ROOT / "mcpb/manifest.json").read_text()
        )


def test_redesign_chat_verdicts_spell_out_what_each_word_does():
    """Regression: in a chat fallback, Claude told the user "approve (keep
    as is), reject (redesign it)", the reverse of the review page. Chat uses
    its own words, each defined where it is asked for."""
    skill = (ROOT / "skills/due-card-redesign/SKILL.md").read_text()
    assert "`bad` = redesign it" in skill and "`ok` = keep it as it is" in skill
    assert "`approve` = apply the proposal" in skill
    assert "`rework` = redesign it again" in skill


SKILLS_PLUGIN = ROOT / "plugins/ankiconnect-skills"


def test_skills_plugin_mirrors_the_root_skills():
    """The skills-only plugin (for the Claude app, where the server comes from
    the .mcpb Desktop Extension) ships a copy of skills/, because a plugin is
    installed from its own folder. Rebuild with scripts/build_skills_plugin.sh."""
    root = {p.relative_to(ROOT / "skills"): p.read_bytes()
            for p in (ROOT / "skills").rglob("*") if p.is_file()}
    copy = {p.relative_to(SKILLS_PLUGIN / "skills"): p.read_bytes()
            for p in (SKILLS_PLUGIN / "skills").rglob("*") if p.is_file()}
    assert copy == root


def test_skills_plugin_has_no_server_and_matches_the_version():
    manifest = json.loads((SKILLS_PLUGIN / ".claude-plugin/plugin.json").read_text())
    package = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
    assert manifest["version"] == package["version"]
    assert "mcpServers" not in manifest
    assert not (SKILLS_PLUGIN / ".mcp.json").exists()
    marketplace = json.loads((ROOT / ".claude-plugin/marketplace.json").read_text())
    sources = {p["name"]: p["source"] for p in marketplace["plugins"]}
    assert sources["ankiconnect-skills"] == "./plugins/ankiconnect-skills"
