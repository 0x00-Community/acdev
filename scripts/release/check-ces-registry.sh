#!/usr/bin/env bash
set -euo pipefail
cargo metadata --no-deps --format-version 1 | jq -er --arg version "$V" '
  [.packages[] | select(.name == "acdev" or .name == "acde-hostwin")] as $crates
  | if ($crates|length) != 2 or any($crates[]; .version != $version or .publish == []) then
      error("both CES packages must permit publishing at " + $version)
    else
      [$crates[] as $crate | $crate.dependencies[]
       | select((.kind != "dev") and ((.source // "" | startswith("git+")) or (.path != null)) and .req == "*")
       | ($crate.name + " -> " + .name)] as $missing
      | if ($missing|length) != 0 then error("missing crates.io versions: " + ($missing | join(", ")))
        else "Cargo manifests declare registry versions for CES dependencies" end
    end'
