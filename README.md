# ModSignal MCP Server (`modsignal-mcp`)

Official **zero-dependency** Model Context Protocol (MCP) server for [ModSignal](https://modsignal.dev/?ref=npm-mcp) — giving AI agents, Claude Desktop, Claude Code, Cursor, and Windsurf direct access to 58-signal cross-modal pre-generation safety checks and 55-signal visual image/video content moderation.

[![Glama MCP Server](https://glama.ai/mcp/servers/modsignal-dev/modsignal-mcp/badge)](https://glama.ai/mcp/servers/modsignal-dev/modsignal-mcp)

- **Zero runtime dependencies** — launches directly on Node.js 18+ with no heavy transitive packages.
- **5 calibrated tools (`policy_version: "v3"`)**:
  - `modsignal_precheck` — Evaluate a prompt (up to 8,000 chars w/ sliding-window coverage) + up to 6 reference images (URL, data URI, or local path) and optional `ref_video_url` across 58 signals *before* burning GPU compute.
  - `modsignal_score_image` — Screen finished images across 55 visual signals (~32–65ms warm on `safety-fast`, 1 credit) with swimwear/beach/medical shields and **Sheer Fashion Guard** (`overrides: { sheer_see_through: null }`).
  - `modsignal_score_video` — Screen MP4 video URLs (auto-sampled 6 frames at 2fps, 5 credits) across 55 signals with no FFmpeg needed.
  - `modsignal_warmup` — Free (`0` credits) GPU worker pre-warming.
  - `modsignal_account_status` — Inspect remaining credits, plan tier, and verify `zero_content_retention`.

## Quick Setup

Get a free API key (**500 sandbox credits**, pay-as-you-go from $19 with free Zero Content Retention on paid packs) at [modsignal.dev/dashboard](https://modsignal.dev/dashboard/?ref=npm-mcp).

### Claude Desktop / Cursor / Windsurf (`mcpServers`)

```json
{
  "mcpServers": {
    "modsignal": {
      "command": "npx",
      "args": ["-y", "modsignal-mcp"],
      "env": {
        "MODSIGNAL_API_KEY": "ms_live_your_key"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add modsignal -e MODSIGNAL_API_KEY=ms_live_your_key -- npx -y modsignal-mcp
```

## Glama MCP Listing

You can inspect `modsignal-mcp` on [Glama](https://glama.ai/mcp/servers/modsignal-dev/modsignal-mcp) before installing to:

- browse all 5 exposed moderation tools and check the server's quality score
- test the server interactively online using [MCP Inspector](https://glama.ai/mcp/inspector)

## Example Prompts for Your Agent

- *"Before sending this image-to-image prompt and local portrait `/tmp/portrait.jpg` to Flux, run `modsignal_precheck` with `balanced_sfw`."*
- *"Screen `https://example.com/beach-look.jpg` with `modsignal_score_image` and Sheer Fashion Guard enabled (`overrides: { sheer_see_through: null }`)."*
- *"Check whether my ModSignal key has `zero_content_retention` enabled via `modsignal_account_status`."*

## Links

- **Live 58-Signal Playground (no signup)**: https://modsignal.dev/playground/
- **API Docs**: https://modsignal.dev/docs/
- **npm Package**: https://www.npmjs.com/package/modsignal-mcp
- **Glama Listing**: https://glama.ai/mcp/servers/modsignal-dev/modsignal-mcp
- **JavaScript / TypeScript SDK (npm)**: https://www.npmjs.com/package/modsignal · https://github.com/modsignal-dev/modsignal-js
- **Python SDK**: https://pypi.org/project/modsignal/
- **ComfyUI Guard Nodes**: https://github.com/modsignal-dev/ComfyUI-ModSignal-Guard

## License

MIT © Astra Works
