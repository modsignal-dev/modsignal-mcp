#!/usr/bin/env node
import { runStdioServer, SERVER_INFO } from "../src/server.mjs";

const args = process.argv.slice(2);
if (args.includes("--version") || args.includes("-v")) {
  process.stdout.write(`${SERVER_INFO.name} ${SERVER_INFO.version}\n`);
  process.exit(0);
}
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(
    [
      `${SERVER_INFO.name} v${SERVER_INFO.version} — Official MCP server for ModSignal`,
      "",
      "Usage:",
      "  MODSIGNAL_API_KEY=ms_live_... npx -y github:modsignal-dev/modsignal-mcp",
      "",
      "Environment variables:",
      "  MODSIGNAL_API_KEY   Required. API key from https://modsignal.dev/dashboard/",
      "  MODSIGNAL_BASE_URL  Optional. Defaults to https://api.modsignal.dev (also accepts MODSIGNAL_API_BASE)",
      "  MODSIGNAL_TIMEOUT_MS Optional. Request timeout in ms (default: 75000)",
      "",
      "Docs: https://modsignal.dev/docs/",
    ].join("\n") + "\n"
  );
  process.exit(0);
}

runStdioServer();
