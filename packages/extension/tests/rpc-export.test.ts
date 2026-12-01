import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createBackendEngine } from "../src/backend/rpc.ts";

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
    assert.equal(caps.version, "0.1.0");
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
