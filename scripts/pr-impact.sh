#!/usr/bin/env bash
set -euo pipefail

# Compare both sides of the PR, including removed paths and shared schema edits.
BASE=$(git merge-base "${BASE_SHA:?}" "${HEAD_SHA:?}")
export BASE
git diff --no-renames --name-only -z "$BASE" "$HEAD_SHA" -- ':(glob)services/*/openapi.yaml' |
  node -e '
const { execFileSync } = require("node:child_process");
const { isDeepStrictEqual } = require("node:util");
const YAML = require("yaml");

function operations(ref, file) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  if (!git("ls-tree", ref, "--", file)) return {};
  const spec = YAML.parse(git("show", ref + ":" + file));
  const result = {};
  for (const [path, item] of Object.entries(spec.paths)) {
    const { parameters, servers } = item;
    for (const [method, operation] of Object.entries(item)) {
      if (!/^(get|post|put|patch|delete|head|options|trace)$/.test(method)) continue;
      const refs = {};
      function visit(value) {
        if (!value || typeof value !== "object") return;
        const ref = value.$ref;
        if (typeof ref === "string" && ref.startsWith("#/") && !(ref in refs)) {
          refs[ref] = ref.slice(2).split("/").reduce((obj, key) => obj?.[key], spec);
          visit(refs[ref]);
        }
        Object.values(value).forEach(visit);
      }
      visit([operation, parameters, servers]);
      result[method.toUpperCase() + " " + path] = { operation, parameters, servers, refs };
    }
  }
  return result;
}

const changed = new Set();
for (const file of require("node:fs").readFileSync(0, "utf8").split("\0").filter(Boolean)) {
  const before = operations(process.env.BASE, file);
  const after = operations(process.env.HEAD_SHA, file);
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!isDeepStrictEqual(before[key], after[key])) changed.add(key);
  }
}
// Keep the GitHub environment file entry on one line.
console.log([...changed].sort().join(", ").replace(/[\r\n]/g, " "));
'
