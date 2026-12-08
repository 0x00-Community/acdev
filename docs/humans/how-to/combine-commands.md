# How to combine the session commands

> acdev 1.x only. acdev 2.x (2.1.1) has no dev session and none of the session commands on this page.

Synced with docs/agents on 2026-11-24

All of these work against a running `acdev dev` (found by the current directory) or, with `--session vm`, against the guest. Exact options are in each command's `--help` and in [devtools-driver-mcp.md](../../agents/devtools-driver-mcp.md).

## Find an element and click it

1. `acdev inspect --find <text>`: only the elements whose name or value contains the text, with refs.
2. `acdev act <ref> click` (or `type <text>`, `key "ctrl+a backspace"`).
3. `acdev wait <condition>` instead of sleeping until the result shows.

## Find out why something looks wrong

1. `acdev shot <web>` or `acdev screen` for the pixels.
2. `acdev hit <x> <y>`: what lies under that point.
3. `acdev render`: which path each page draws on.
4. `acdev console` and `acdev network` for errors and failed requests.

## Keep what went wrong

1. `acdev evidence <label>`: screen, webs, element tree, console and network in one folder.
2. `acdev timeline`: one time-ordered list from every source; in the guest it merges the journal too.
3. `acdev explain <audit id>`: why the system agent decided an operation as it did.

## Drive it from an agent

`acdev mcp` serves the same tools over MCP; `acdev skills install` puts the acdev skill where coding agents look for it. See [skills.md](../../agents/skills.md).
