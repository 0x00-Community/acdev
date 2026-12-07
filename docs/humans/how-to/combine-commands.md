# How to combine the session commands

Synced with docs/agents on 2026-12-07

All of these work against a running `acde dev` (found by the current directory) or, with `--session vm`, against the guest. Exact options are in each command's `--help` and in [devtools-driver-mcp.md](../../agents/devtools-driver-mcp.md).

## Find an element and click it

1. `acde inspect --find <text>`: only the elements whose name or value contains the text, with refs.
2. `acde act <ref> click` (or `type <text>`, `key "ctrl+a backspace"`).
3. `acde wait <condition>` instead of sleeping until the result shows.

## Find out why something looks wrong

1. `acde shot <web>` or `acde screen` for the pixels.
2. `acde hit <x> <y>`: what lies under that point.
3. `acde render`: which path each page draws on.
4. `acde console` and `acde network` for errors and failed requests.

## Keep what went wrong

1. `acde evidence <label>`: screen, webs, element tree, console and network in one folder.
2. `acde timeline`: one time-ordered list from every source; in the guest it merges the journal too.
3. `acde explain <audit id>`: why the system agent decided an operation as it did.

## Drive it from an agent

`acde mcp` serves the same tools over MCP; `acde skills install` puts the acdev skill where coding agents look for it. See [skills.md](../../agents/skills.md).
