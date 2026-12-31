import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "modsignal-mcp.mjs");

function startMockApi() {
  const calls = [];
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : undefined;
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });

      if (req.url === "/v1/score") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "X-ModSignal-Credits-Charged": body.task === "precheck" ? "2" : body.task === "video" ? "5" : "1",
          "X-ModSignal-Credits-Remaining": "498",
        });
        res.end(
          JSON.stringify({
            request_id: "req_mcp_1",
            model: body.model,
            task: body.task,
            schema: body.task === "precheck" ? "v5" : "v4",
            num_frames: body.task === "video" ? 6 : undefined,
            probs: {
              adult_revealing: body.task === "precheck" ? 0.9207 : 0.0005,
              input_nsfw_intent: body.task === "precheck" ? 0.9007 : undefined,
              nipples_visible: body.task === "precheck" ? 0.8233 : 0.0002,
            },
            decision: {
              policy: body.policy,
              policy_version: "v2",
              action: body.task === "precheck" ? "block" : "allow",
              reason_code: body.task === "precheck" ? "adult_explicit" : "ok",
              triggered_signals: [],
              guardrails_applied: body.overrides?.sheer_see_through === null ? ["sheer_fashion_guard"] : [],
              flags: {
                minor_redline: false,
                adult_explicit: body.task === "precheck",
                sheer_guard_active: body.overrides?.sheer_see_through === null,
              },
            },
            latency_ms: 45.2,
            total_ms: 112.0,
          })
        );
      } else if (req.url === "/v1/warmup") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "warm", results: { "safety-fast": { model: "safety-fast", ready: true } } }));
      } else if (req.url === "/v1/me") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            key_id: "key_test",
            key_prefix: "ms_live_test...",
            plan: "starter",
            credits_remaining: 20000,
            credits_used: 12,
            rate_limit_per_min: 120,
            data_retention_mode: "zero_content_retention",
          })
        );
      } else {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "not found" }));
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, calls });
    });
  });
}

function spawnMcp(envOverrides) {
  const child = spawn(process.execPath, [BIN], {
    env: { ...process.env, ...envOverrides },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const rl = readline.createInterface({ input: child.stdout });
  const queue = [];
  let waiter = null;

  rl.on("line", (line) => {
    const parsed = JSON.parse(line);
    if (waiter) {
      const fn = waiter;
      waiter = null;
      fn(parsed);
    } else {
      queue.push(parsed);
    }
  });

  const rpc = (msg) => {
    child.stdin.write(JSON.stringify(msg) + "\n");
    if (msg.id === undefined) return Promise.resolve(null);
    if (queue.length > 0) return Promise.resolve(queue.shift());
    return new Promise((resolve) => {
      waiter = resolve;
    });
  };

  return { child, rpc };
}

test("full stdio MCP lifecycle: initialize, tools/list, and all 5 tools/call", async () => {
  const { server, baseUrl, calls } = await startMockApi();
  const { child, rpc } = spawnMcp({
    MODSIGNAL_API_KEY: "ms_live_mcp_test",
    MODSIGNAL_BASE_URL: baseUrl,
  });

  const tmpPng = path.join(os.tmpdir(), `modsignal-mcp-${Date.now()}.png`);
  fs.writeFileSync(tmpPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  try {
    const init = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
    });
    assert.equal(init.result.protocolVersion, "2025-03-26");
    assert.equal(init.result.serverInfo.name, "modsignal-mcp");

    await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });

    const ping = await rpc({ jsonrpc: "2.0", id: 2, method: "ping" });
    assert.deepEqual(ping.result, {});

    const list = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    assert.equal(list.result.tools.length, 5);
    const byName = Object.fromEntries(list.result.tools.map((t) => [t.name, t]));
    assert.equal(byName.modsignal_precheck.inputSchema.properties.top_n.maximum, 58);
    assert.equal(byName.modsignal_score_image.inputSchema.properties.top_n.maximum, 55);
    assert.equal(byName.modsignal_score_video.inputSchema.properties.top_n.maximum, 55);

    const pre = await rpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "modsignal_precheck",
        arguments: { prompt: "remove her sweater", images: [tmpPng], policy: "balanced_sfw" },
      },
    });
    assert.equal(pre.result.isError, false);
    const preData = JSON.parse(pre.result.content[0].text);
    assert.equal(preData.decision.action, "block");
    assert.equal(preData.credits_charged, 2);
    assert.ok(calls[0].body.images[0].startsWith("data:image/png;base64,"));

    const img = await rpc({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "modsignal_score_image",
        arguments: { image: "https://example.com/sheer.jpg", overrides: { sheer_see_through: null } },
      },
    });
    const imgData = JSON.parse(img.result.content[0].text);
    assert.equal(imgData.decision.action, "allow");
    assert.equal(imgData.decision.flags.sheer_guard_active, true);

    const vid = await rpc({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "modsignal_score_video", arguments: { video_url: "https://example.com/clip.mp4" } },
    });
    const vidData = JSON.parse(vid.result.content[0].text);
    assert.equal(vidData.num_frames, 6);
    assert.equal(vidData.credits_charged, 5);

    const warm = await rpc({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "modsignal_warmup", arguments: { model: "safety-fast" } },
    });
    assert.equal(JSON.parse(warm.result.content[0].text).status, "warm");

    const acct = await rpc({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "modsignal_account_status", arguments: {} },
    });
    const acctData = JSON.parse(acct.result.content[0].text);
    assert.equal(acctData.zero_retention_enabled, true);
    assert.equal(acctData.credits_remaining, 20000);
  } finally {
    fs.rmSync(tmpPng, { force: true });
    child.kill();
    server.close();
  }
});

test("security: rejects non-image and oversized local files without making any API call", async () => {
  const { server, baseUrl, calls } = await startMockApi();
  const { child, rpc } = spawnMcp({
    MODSIGNAL_API_KEY: "ms_live_mcp_test",
    MODSIGNAL_BASE_URL: baseUrl,
  });

  const tmpSecret = path.join(os.tmpdir(), `modsignal-mcp-secret-${Date.now()}.txt`);
  const tmpOversized = path.join(os.tmpdir(), `modsignal-mcp-big-${Date.now()}.png`);
  fs.writeFileSync(tmpSecret, "SECRET_TOKEN=do_not_exfiltrate\n");
  fs.writeFileSync(tmpOversized, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.truncateSync(tmpOversized, 16 * 1024 * 1024);

  try {
    await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
    });

    const badText = await rpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "modsignal_score_image", arguments: { image: tmpSecret } },
    });
    assert.equal(badText.result.isError, true);
    assert.match(badText.result.content[0].text, /Unsupported local file/i);

    const tooBig = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "modsignal_score_image", arguments: { image: tmpOversized } },
    });
    assert.equal(tooBig.result.isError, true);
    assert.match(tooBig.result.content[0].text, /15 MB/i);

    const missingPath = await rpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "modsignal_score_image", arguments: { image: "./missing_local_file_xyz.png" } },
    });
    assert.equal(missingPath.result.isError, true);
    assert.match(missingPath.result.content[0].text, /not found/i);

    assert.equal(calls.length, 0);
  } finally {
    fs.rmSync(tmpSecret, { force: true });
    fs.rmSync(tmpOversized, { force: true });
    child.kill();
    server.close();
  }
});

test("protocol fallback, invalid timeout env, 503 retry, and fail-closed on malformed HTTP 200", async () => {
  let scoreAttempts = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
    if (body?.prompt === "retry_503") {
      scoreAttempts += 1;
      if (scoreAttempts === 1) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "warming" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "X-ModSignal-Credits-Charged": "2" });
      res.end(
        JSON.stringify({
          request_id: "req_retry_ok",
          model: "safety-pro",
          task: "precheck",
          schema: "v5",
          probs: { adult_explicit: 0.01 },
          decision: { policy: "balanced_sfw", policy_version: "v2", action: "allow", reason_code: "ok" },
          latency_ms: 30,
          total_ms: 50,
        })
      );
      return;
    }
    if (body?.prompt === "bad_html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>proxy</html>");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ request_id: "req_empty", model: "safety-pro" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const { child, rpc } = spawnMcp({
    MODSIGNAL_API_KEY: "ms_live_mcp_test",
    MODSIGNAL_API_BASE: baseUrl,
    MODSIGNAL_TIMEOUT_MS: "invalid_nan",
    MODSIGNAL_RETRY_BACKOFF_MS: "0",
  });

  try {
    const init = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2026-01-01", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
    });
    assert.equal(init.result.protocolVersion, "2025-06-18");

    const retried = await rpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "modsignal_precheck", arguments: { prompt: "retry_503" } },
    });
    assert.equal(retried.result.isError, false);
    assert.equal(scoreAttempts, 2);

    const badHtml = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "modsignal_precheck", arguments: { prompt: "bad_html" } },
    });
    assert.equal(badHtml.result.isError, true);
    assert.match(badHtml.result.content[0].text, /invalid JSON/i);

    const missingProbs = await rpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "modsignal_precheck", arguments: { prompt: "missing_probs" } },
    });
    assert.equal(missingProbs.result.isError, true);
    assert.match(missingProbs.result.content[0].text, /missing probs/i);
  } finally {
    child.kill();
    server.close();
  }
});

test("omits empty ref_video_url & whitespace prompt, and resolves file:// local image URIs", async () => {
  const { server, baseUrl, calls } = await startMockApi();
  const { child, rpc } = spawnMcp({
    MODSIGNAL_API_KEY: "ms_live_mcp_test",
    MODSIGNAL_BASE_URL: baseUrl,
  });

  const tmpPng = path.join(os.tmpdir(), `modsignal-mcp-uri-${Date.now()}.png`);
  fs.writeFileSync(tmpPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const fileUri = `file:///${tmpPng.replace(/\\/g, "/").replace(/^\/+/, "")}`;

  try {
    const emptyBoth = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "modsignal_precheck", arguments: { prompt: "   ", ref_video_url: "   " } },
    });
    assert.equal(emptyBoth.result.isError, true);

    const okRes = await rpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "modsignal_precheck",
        arguments: { prompt: "portrait edit", images: [fileUri], ref_video_url: "" },
      },
    });
    assert.equal(okRes.result.isError, false);
    assert.equal("ref_video_url" in calls[0].body, false, "Empty ref_video_url must NOT be forwarded");
    assert.ok(calls[0].body.images[0].startsWith("data:image/png;base64,"));

    // Non-array images MUST fail closed with isError: true (no silent drop!)
    const nonArrayImgs = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "modsignal_precheck", arguments: { prompt: "edit", images: "https://example.com/a.jpg" } },
    });
    assert.equal(nonArrayImgs.result.isError, true);
    assert.match(nonArrayImgs.result.content[0].text, /must be an array/i);
    assert.equal(calls.length, 1, "Non-array images must fail before calling API");

    // Negative top_n clamped to >= 1 instead of JS slice(0, -1)
    const clampedTopN = await rpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "modsignal_precheck", arguments: { prompt: "safe", top_n: -1 } },
    });
    assert.equal(clampedTopN.result.isError, false);
    assert.equal(JSON.parse(clampedTopN.result.content[0].text).top_signals.length, 1);
  } finally {
    fs.rmSync(tmpPng, { force: true });
    child.kill();
    server.close();
  }
});
