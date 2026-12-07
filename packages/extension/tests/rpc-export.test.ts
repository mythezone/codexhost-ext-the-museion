import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { sanitizeExportedHtml } from "../src/backend/export.ts";
import { createBackendEngine } from "../src/backend/rpc.ts";
import { activate } from "../src/backend/index.mjs";
import { RpcClient } from "../src/frontend/rpc-client.ts";
import { z } from "zod";

const jsonLiteral = z.union([z.string(), z.number().finite(), z.boolean(), z.null()]);
type JsonVal = z.infer<typeof jsonLiteral> | JsonVal[] | { [k: string]: JsonVal };
const strictJsonValue: z.ZodType<JsonVal> = z.lazy(() =>
  z.union([jsonLiteral, z.array(strictJsonValue), z.record(z.string(), strictJsonValue)]),
);

test("RPC engine handles meeting lifecycle, slide import, chunked reads, traversal guards, and exports", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "museion-rpc-"));
  const stubServer = http.createServer((req, res) => {
    if (req.url === "/v1/host/info") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ platform: "darwin" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ harnesses: [] }));
  });
  await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  const stubPort = (stubServer.address() as { port: number }).port;

  let savedSettings: Record<string, unknown> = {
    externalEndpoint: "http://127.0.0.1:1",
    clientToken: "offline-initial",
  };
  const engine = await createBackendEngine({
    dataDir: tmp,
    readSettings: async () => savedSettings,
    writeSettings: async (next) => {
      savedSettings = next;
      return savedSettings;
    },
  });

  try {
    const caps = (await engine.call("museion/capabilities", {})) as {
      version: string;
      windowsAvailable: boolean;
    };
    assert.equal(caps.version, "0.1.4");
    assert.equal(caps.windowsAvailable, false);

    const { card } = (await engine.call("museion/meetings/create", {
      title: "RPC Demo",
      presetId: "lecture",
      projectCwd: tmp,
      captureMode: "imported",
    })) as { card: { id: string } };

    // Import 1x1 PNG slide
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const imported = (await engine.call("museion/meetings/import-slide", {
      meetingId: card.id,
      imageBase64: pngBase64,
      ocrTitle: "Theorem 1",
      ocrText: "Theorem 1: Convergence bound O(1/sqrt(T))",
      ocrTerms: ["Convergence"],
    })) as { page: { id: string } };

    await engine.call("museion/meetings/import-transcript", {
      meetingId: card.id,
      text: "这个定理给出了 O(1/sqrt(T)) 的收敛界。",
      t0Ms: 500,
      t1Ms: 2500,
    });

    const chunk = (await engine.call("museion/media/slide-chunk", {
      meetingId: card.id,
      pageId: imported.page.id,
      offset: 0,
      limit: 2048,
    })) as { base64: string; eof: boolean };
    assert.equal(chunk.base64, pngBase64);
    assert.equal(chunk.eof, true);

    await assert.rejects(
      engine.call("museion/media/slide-chunk", {
        meetingId: card.id,
        pageId: "../../etc/passwd",
      }),
      /Slide page not found/,
    );

    const md = (await engine.call("museion/export/markdown", {
      meetingId: card.id,
    })) as { content: string };
    assert.ok(md.content.includes("Theorem 1"));

    const html = (await engine.call("museion/export/html", {
      meetingId: card.id,
    })) as { content: string };
    assert.ok(html.content.includes("<h1>RPC Demo</h1>"));

    // Updating extension settings dynamically propagates to CodexHostBridge
    const initialStatus = (await engine.call("museion/codexhost/status", {})) as {
      connected: boolean;
    };
    assert.equal(initialStatus.connected, false);
    const offlineProjects = (await engine.call("museion/codexhost/projects", {})) as {
      projects: { cwd: string; name: string }[];
    };
    assert.ok(offlineProjects.projects.length >= 1);

    savedSettings = {
      externalEndpoint: `http://127.0.0.1:${stubPort}`,
      clientToken: "stub-token",
    };
    const stubStatus = (await engine.call("museion/codexhost/status", {})) as {
      connected: boolean;
    };
    assert.equal(stubStatus.connected, true);

    savedSettings = {
      externalEndpoint: "http://127.0.0.1:1",
      clientToken: "offline-test-token",
    };
    const offlineStatus = (await engine.call("museion/codexhost/status", {})) as {
      connected: boolean;
    };
    assert.equal(offlineStatus.connected, false);
    const report = (await engine.call("museion/meetings/generate-report", {
      meetingId: card.id,
    })) as { fallbackSaved?: boolean };
    assert.equal(report.fallbackSaved, true);
  } finally {
    await engine.dispose();
    await new Promise<void>((resolve) => stubServer.close(() => resolve()));
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("RpcClient and backend activate omit undefined keys so strict Host JSON schemas accept all calls", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "museion-strict-json-"));
  const handlers = new Map<string, (params?: unknown) => Promise<unknown>>();
  const handle = await activate({
    dataDir: tmp,
    readSettings: async () => ({
      externalEndpoint: "http://127.0.0.1:1",
      clientToken: "offline-token",
    }),
    writeSettings: async (next: Record<string, unknown>) => next,
    handle: (method: string, fn: (params?: unknown) => Promise<unknown>) => {
      handlers.set(method, fn);
    },
  });

  const strictStringify = (val: unknown) =>
    JSON.stringify(val, (_k, v) => {
      if (
        v === undefined ||
        typeof v === "function" ||
        typeof v === "symbol" ||
        (typeof v === "number" && !Number.isFinite(v))
      ) {
        throw new TypeError("Not a JSON value");
      }
      return v;
    });

  const rpc = new RpcClient({
    invoke: async (method: string, params?: unknown) => {
      strictJsonValue.parse(params);
      const handler = handlers.get(method);
      assert.ok(handler, `missing handler for ${method}`);
      const res = await handler(params);
      strictStringify(res);
      strictJsonValue.parse(res);
      return res;
    },
  });

  try {
    const { card } = await rpc.call<{ card: { id: string } }>("meetings/create", {
      title: undefined,
      presetId: "lab-meeting",
      projectCwd: tmp,
      captureMode: "mic_only",
      sourceWindowTitle: undefined,
      micEnabled: true,
      keepAudio: false,
      locale: "zh-CN",
    });
    assert.ok(card.id);

    const cap = await rpc.call<{ started: boolean }>("meetings/start-capture", {
      meetingId: card.id,
      windowId: undefined,
      micEnabled: true,
      keepAudio: false,
    });
    assert.equal(typeof cap.started, "boolean");
  } finally {
    await handle.dispose();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("security hardening: HTML export sanitizes XSS with CSP and RPC enforces meetingId and image magic bytes", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "museion-sec-"));
  const engine = await createBackendEngine({
    dataDir: tmp,
    readSettings: async () => ({
      externalEndpoint: "http://127.0.0.1:1",
      clientToken: "offline-token",
    }),
    writeSettings: async (next) => next,
  });

  try {
    const { card } = (await engine.call("museion/meetings/create", {
      title: "Security <script>alert(1)</script> Review",
      presetId: "lab-meeting",
      projectCwd: tmp,
      captureMode: "imported",
    })) as { card: { id: string } };

    // 1. Standalone HTML export sanitizes unsafe Markdown/HTML & adds CSP
    engine.store.saveReport(
      card.id,
      card.id,
      [
        "## Safe Section",
        "",
        "| Metric | Value |",
        "| --- | --- |",
        "| Latency | 12ms |",
        "",
        "- [x] Verify [Trusted](https://example.com)",
        "- [ ] Strip [JS Link](javascript:alert(1)) and [Encoded](&#x6a;avascript:alert(1))",
        "",
        "<script>alert(1)</script>",
        "",
        '<img src=x onerror="alert(1)" />',
        "",
        '<svg onload="alert(1)"><circle /></svg>',
        "",
        "![svg-xss](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)",
        "",
        "![ok-png](data:image/png;base64,iVBORw0KGgo=)",
      ].join("\n"),
    );

    const exported = (await engine.call("museion/export/html", {
      meetingId: card.id,
    })) as { content: string };

    assert.match(exported.content, /<meta http-equiv="Content-Security-Policy"/);
    assert.match(exported.content, /script-src 'none'/);
    assert.match(exported.content, /<h2>Safe Section<\/h2>/);
    assert.match(exported.content, /<table>/);
    assert.match(
      exported.content,
      /<a href="https:\/\/example\.com" rel="noopener noreferrer">Trusted<\/a>/,
    );
    assert.match(exported.content, /<input type="checkbox" disabled checked \/>/);
    assert.match(exported.content, /<img src="data:image\/png;base64,iVBORw0KGgo="/);
    assert.equal(/<script/i.test(exported.content), false);
    assert.equal(/onerror=/i.test(exported.content), false);
    assert.equal(/onload=/i.test(exported.content), false);
    assert.equal(/<svg/i.test(exported.content), false);
    assert.equal(/javascript:/i.test(exported.content), false);
    assert.equal(/image\/svg\+xml/i.test(exported.content), false);

    // Direct HTML sanitizer handles nested tags and legacy vectors
    const nested = sanitizeExportedHtml(
      '<scr<script>alert(1)</script>ipt>x</script><iframe src="https://evil"></iframe><a href="vbscript:x">bad</a><p onclick="evil()">hi</p>',
    );
    assert.equal(/<script|<iframe|vbscript:|onclick=/i.test(nested), false);
    assert.match(nested, /<p>hi<\/p>/);

    // 2. delete-audio rejects traversal & nonexistent meetingId
    await assert.rejects(
      engine.call("museion/meetings/delete-audio", { meetingId: "../outside" }),
      /Invalid meetingId/,
    );
    await assert.rejects(
      engine.call("museion/meetings/delete-audio", { meetingId: "missing-1234" }),
      /Meeting not found/,
    );

    // 3. import-slide checks meetingId, DB existence, and image magic bytes before writing
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    await assert.rejects(
      engine.call("museion/meetings/import-slide", {
        meetingId: "../escape",
        imageBase64: pngBase64,
      }),
      /Invalid meetingId/,
    );
    await assert.rejects(
      engine.call("museion/meetings/import-slide", {
        meetingId: "nonexistent-001",
        imageBase64: pngBase64,
      }),
      /Meeting not found/,
    );
    assert.equal(existsSync(path.join(tmp, "meetings", "nonexistent-001")), false);

    // Reject spoofed non-image bytes even when ext='.png' is supplied
    await assert.rejects(
      engine.call("museion/meetings/import-slide", {
        meetingId: card.id,
        ext: ".png",
        imageBase64: Buffer.from("<script>alert(1)</script>").toString("base64"),
      }),
      /Invalid slide image/,
    );

    // Accept genuine PNG, JPEG, and WebP magic headers (canonicalizing extension by content)
    const jpegBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const webpBuf = Buffer.concat([
      Buffer.from("RIFF", "ascii"),
      Buffer.from([0x04, 0x00, 0x00, 0x00]),
      Buffer.from("WEBP", "ascii"),
    ]);

    const jpgPage = (await engine.call("museion/meetings/import-slide", {
      meetingId: card.id,
      ext: ".png",
      imageBase64: jpegBuf.toString("base64"),
      ocrTitle: "JPEG Slide",
    })) as { page: { slideRelPath: string } };
    assert.ok(jpgPage.page.slideRelPath.endsWith(".jpg"));

    const webpPage = (await engine.call("museion/meetings/import-slide", {
      meetingId: card.id,
      imageBase64: webpBuf.toString("base64"),
      ocrTitle: "WebP Slide",
    })) as { page: { slideRelPath: string } };
    assert.ok(webpPage.page.slideRelPath.endsWith(".webp"));
  } finally {
    await engine.dispose();
    rmSync(tmp, { recursive: true, force: true });
  }
});
