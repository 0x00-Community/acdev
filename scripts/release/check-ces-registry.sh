#!/usr/bin/env bash
set -euo pipefail
cargo metadata --no-deps --format-version 1 | jq -er --arg version "$V" '
  [.packages[] | select(.name == "acdev" or .name == "acde-hostwin")] as $crates
  | if ($crates|length) != 2 or any($crates[]; .version != $version or .publish == []) then
      error("both CES packages must permit publishing at " + $version)
    elif any($crates[];
        all(.dependencies[]; .name != "libacde"
          or .source != "registry+https://github.com/rust-lang/crates.io-index"
          or (.req | test("^=1\\.1\\.1-ces\\.[1-9][0-9]*$") | not))) then
      error("both CES packages must pin a crates.io libacde CES release")
    elif ([$crates[].dependencies[] | select(.name == "libacde") | .req] | unique | length) != 1 then
      error("both CES packages must use the same libacde release")
    elif any($crates[].dependencies[]; (.source // "" | startswith("git+"))) then
      error("CES packages must use registry releases for external Cargo dependencies")
    else
      [$crates[] as $crate | $crate.dependencies[]
       | select((.kind != "dev") and (.path != null) and .req == "*")
       | ($crate.name + " -> " + .name)] as $missing
      | if ($missing|length) != 0 then error("missing crates.io versions: " + ($missing | join(", ")))
        else "Cargo manifests declare registry versions for CES dependencies" end
    end'
