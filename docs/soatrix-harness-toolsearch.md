# Soatrix: harness ToolSearch and deferred tool schemas

Determination for SOAA-417 (2026-12-21): the empty `ToolSearch` results seen in
platform agent sessions are a harness (Claude Code) defect, not a defect in this
repository's tool catalog or search code. Recorded so the investigation is not
repeated and so agents know the working path.

## Symptom

Agent sessions declare deferred MCP tools (for example `mcp__Paperclip_projects__list_projects`,
`mcp__Paperclip_projects__create_task`, the `mcp__paperclip-assigned__*` gallery
tools) whose schemas are "NOT loaded" and "cannot be invoked" until `ToolSearch`
returns them. In affected sessions:

- `ToolSearch` returns empty output for every query: exact `select:` of listed
  deferred names and keyword searches alike.
- The same deferred tools are directly callable and succeed with full results,
  without any `ToolSearch` load having happened.

The declared deferral contract ("calling them directly will fail with
InputValidationError") therefore does not hold: schemas are available at call
time while `ToolSearch` surfaces nothing.

## Reproduction (live, 2026-12-21)

Inside a fresh platform session:

1. `ToolSearch` with `select:mcp__Paperclip_projects__list_projects,mcp__Paperclip_projects__create_task`
   — no output.
2. `ToolSearch` keyword queries (`list_projects`, `Paperclip projects`,
   `web search tavily`) — no output.
3. Direct call `mcp__Paperclip_projects__list_projects` — succeeded immediately
   with real data.

## Why this is not the assigned-tool catalog

Two different mechanisms are easy to conflate:

- The harness `ToolSearch` tool loads deferred tool schemas inside the Claude
  Code session. It matches against the harness's own deferred-tool registry.
- `paperclip_search_assigned_tools` (with `paperclip_call_assigned_tool`) is the
  runner-side app-tool search over the assigned MCP catalog
  (`server/src/services/native-runtime/assigned-mcp-tools.ts`,
  `live-assigned-mcp-tools.ts`, and `server/src/services/run-tool-search.ts`,
  tested by `server/src/__tests__/run-tool-search.test.ts`). It has its own schema
  pagination and tests and is not involved in this symptom.

The deferred tools above are served by host-level MCP connections whose
`tools/list` returns complete schemas — proven by step 3 succeeding. Nothing in
the gateway, catalog cache, or run-scoped search drops those schemas.

## Repository lever and policy

The repository's only deferral lever is the runner tool bridge marking
`set_task_title`, `paperclip_finish` and `paperclip_block` with
`_meta["anthropic/alwaysLoad"]: true`
(`packages/paperclip-runner/src/drivers/runner-tool-bridge.ts`), so the pinned
SDK includes them without a `ToolSearch` round trip
(`packages/paperclip-runner/docs/protocol-compatibility.md`). Everything else
keeps the SDK deferral policy by design. Host-level MCP connections are outside
this bridge, so no repository change can preload them.

## Impact and workaround

Impact is discovery friction, not data loss: an agent may spend a `ToolSearch`
round trip, see nothing, and wrongly conclude a tool is unavailable. Tools stay
usable.

Agent workaround: call a deferred tool directly by its exact name with
arguments inferred from the tool's name and description (parameter names match
the tool's purpose; optional fields can be omitted). Do not block on empty
`ToolSearch` output.

## Remediation

The fix belongs in the Claude Code harness (its ToolSearch registry/matching and
the deferral declaration) for the version the platform pins. Re-verify after any
harness upgrade: a healthy `ToolSearch` returns matched schemas in a
`<functions>` block, and only then is the declared deferral contract true.
