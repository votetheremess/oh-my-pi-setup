---
name: supabase-edge-function-deploy-via-mcp
description: Use when deploying Supabase Edge Functions via `mcp__supabase__deploy_edge_function`, especially when deploys return opaque `InternalServerErrorException: Function deploy failed due to an internal error` with no useful detail. The cause is almost always a missing `import_map_path` argument that the schema marks as optional but the backend requires.
---

# Supabase Edge Function Deploy via MCP

## Overview

The Supabase MCP tool `mcp__supabase__deploy_edge_function` marks `import_map_path` as optional in its JSON schema. **In practice it is required** whenever the deploy bundle includes a `deno.json` with an `imports` map. Without it, Supabase's deploy backend returns an opaque 500 with no useful diagnostic.

**Always pass `import_map_path: "deno.json"`** when your bundle has a `deno.json` with imports. This is the single most common cause of MCP edge function deploy failures.

## When to Use

- About to call `mcp__supabase__deploy_edge_function`
- Edge function deploy is returning `InternalServerErrorException` with no detail
- Deploys fail repeatedly across reauth / reconnect / restart with identical error
- Bundle includes a `deno.json` with `imports` (`npm:`, `jsr:`, `https://` specifiers)

## Correct Usage

```ts
mcp__supabase__deploy_edge_function({
  name: "my-function",
  entrypoint_path: "index.ts",
  import_map_path: "deno.json",   // ← REQUIRED when bundle has deno.json with imports
  verify_jwt: false,
  files: [
    { name: "deno.json", content: '{"imports":{"zod":"npm:zod@^4"}}' },
    { name: "index.ts", content: "..." },
    // ... including any subdirectories like { name: "_shared/util.ts", content: "..." }
  ],
});
```

## What the failure looks like

Calling without `import_map_path` when the bundle has a `deno.json` with imports returns:

```json
{
  "error": {
    "name": "InternalServerErrorException",
    "message": "Function deploy failed due to an internal error"
  }
}
```

The error is **identical** across every other variation people try as workarounds: stripped `deno.json`, flat file structure (no subdirectories), fresh sessions, reauth, reconnect, payload size minimization. **Only the missing `import_map_path` matters.**

A particularly insidious detail: creating a *new* function (first-ever deploy) sometimes succeeds without it, which makes people think the missing argument can't be the issue. The update path (deploying a new version of an existing function) consistently requires it.

## Quick diagnostic

If you're hitting this and unsure:

1. `mcp__supabase__list_edge_functions` — does the existing function show `"import_map": true` and a non-null `import_map_path`?
2. If yes, your update deploy needs `import_map_path` set to match. Pass `"deno.json"`.
3. If you have `mcp__supabase__get_edge_function`, inspect the existing bundle to confirm it has a `deno.json` with imports.

## Common mistakes

| Mistake | Result | Fix |
|---|---|---|
| Omit `import_map_path` entirely | `InternalServerErrorException` | Pass `import_map_path: "deno.json"` |
| Pass `import_map_path: "./deno.json"` | May fail (path resolution) | Use `"deno.json"` (relative to function root) |
| Pass `entrypoint_path` but not `import_map_path` | Same opaque 500 | Pass both — they're a pair when import maps exist |
| Chase reauth / payload size / file structure | Wastes hours | None of those fix it — only `import_map_path` does |
| Assume schema is authoritative | Believe the argument is optional, skip it | The schema lies. Backend requires it. |

## Red flags — STOP and check `import_map_path`

If you're about to do any of these:

- Retry the deploy a 3rd time without changing the arguments
- Reauth the MCP server because the deploy keeps failing
- Restructure files to remove a subdirectory (e.g., move `_shared/util.ts` to top level)
- Switch to Supabase dashboard / CLI as a workaround
- Try to bisect which file is causing the failure
- Strip `compilerOptions` from `deno.json` to "simplify"

**STOP.** Check whether `import_map_path` is in your tool call arguments. It's a one-line fix that resolves the entire class of opaque MCP deploy failures.

## When the argument is NOT required

If your bundle has no `deno.json` at all, or has a `deno.json` with only `compilerOptions` (no `imports`), the argument isn't strictly needed. But it's harmless to pass `"deno.json"` as a safe default whenever a `deno.json` file is present in the bundle.

## Why this happens

The Supabase MCP server delegates deploys to Supabase's Management API. The Management API requires `import_map_path` to be set when the bundle includes an import-map file. The MCP tool's JSON schema doesn't propagate that requirement, so callers treat the argument as truly optional and omit it. Schema-optional + backend-required = silent failure surface with the most generic possible error message.
