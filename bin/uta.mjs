#!/usr/bin/env node
// Runs UTA from any folder: `uta <command>` is the CLI, `uta mcp` the MCP server on stdio.
import { setFlagsFromString } from "node:v8"

// The Swift grammar crashes the optimizing wasm compiler on Node 24. Set in-process: a wrapper
// around a child process would leave the child driving a device when the wrapper is killed.
setFlagsFromString("--liftoff-only")
await import("tsx")
await import(process.argv[2] === "mcp" ? "../apps/mcp/src/main.ts" : "../apps/cli/src/main.ts")
