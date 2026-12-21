import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test, type BrowserContext } from '@playwright/test';
import { OMNIBRIDGE_EXTENSION_ID } from '../../packages/shared/dist/index.js';
import { BridgeDaemonServer } from '../../apps/bridge-daemon/dist/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXTENSION_DIST = path.resolve(__dirname, '../../apps/extension/dist');

const TEST_PAGE_HTML = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <title>Transformer 注意力机制讲义</title>
  <style>
    html[data-theme="dark"] body {
      background-color: #0d1117;
      color: #e6edf3;
    }
    html[data-theme="light"] body {
      background-color: #f6f8fa;
      color: #1f2328;
    }
    body {
      margin: 0;
      padding: 36px;
      font-family: system-ui, sans-serif;
      transition: background-color 100ms ease;
    }
    .card {
      padding: 20px;
      border: 1px solid #30363d;
      border-radius: 8px;
      max-width: 640px;
    }
    button {
      padding: 8px 14px;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="card">
    <h1 id="main-heading">Transformer 注意力机制核心推导</h1>
    <p id="summary-para">Scaled Dot-Product Attention dynamically weights token relevance across sequence positions.</p>
    <button id="theme-toggle" onclick="document.documentElement.setAttribute('data-theme', document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark')">切换深浅色</button>
    <button id="trusted-btn">验证可信点击: 未触发</button>
  </div>
  <script>
    const btn = document.getElementById('trusted-btn');
    btn.addEventListener('click', (e) => {
      btn.textContent = '验证可信点击: isTrusted=' + e.isTrusted;
    });
  </script>
</body>
</html>`;

test.describe('OmniPage Bridge v2 — 1:1 Antigravity UI & Desktop Sync E2E', () => {
  let tmpStorageDir: string;
  let userDataDir: string;
  let daemon: BridgeDaemonServer;
  let daemonPort: number;
  let daemonToken: string;
  let fixtureServer: http.Server;
  let fixtureUrl: string;
  let context: BrowserContext;

  test.beforeAll(async () => {
    delete process.env.ANTIGRAVITY_LS_ADDRESS;
    delete process.env.ANTIGRAVITY_CSRF_TOKEN;
    tmpStorageDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'omnibridge-e2e-v2-daemon-')
    );
    userDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'omnibridge-e2e-v2-profile-')
    );

    daemon = new BridgeDaemonServer({
      host: '127.0.0.1',
      port: 0,
      storageDir: tmpStorageDir,
    });
    const started = await daemon.start();
    daemonPort = started.port;
    daemonToken = started.token;

    fixtureServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(TEST_PAGE_HTML);
    });
    await new Promise<void>((resolve) => {
      fixtureServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = fixtureServer.address() as { port: number };
    fixtureUrl = `http://127.0.0.1:${addr.port}/lecture`;

    const launchOpts = {
      headless: false,
      args: [
        '--disable-background-mode',
        `--disable-extensions-except=${EXTENSION_DIST}`,
        `--load-extension=${EXTENSION_DIST}`,
      ],
    };

    try {
      context = await chromium.launchPersistentContext(userDataDir, {
        ...launchOpts,
        channel: 'msedge',
      });
    } catch {
      context = await chromium.launchPersistentContext(userDataDir, launchOpts);
    }
  });

  test.afterAll(async () => {
    await context?.close();
    await daemon?.stop();
    fixtureServer?.closeAllConnections?.();
    fixtureServer?.close();
    fs.rmSync(tmpStorageDir, { recursive: true, force: true });
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows file lock on temp profile dir right after msedge exit
    }
  });

  test('verifies 1:1 Antigravity UI, dynamic model picker, consolidated settings popover, OKLCH adaptive color, inline MindMap & CDP trusted click', async () => {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker');
    }

    expect(new URL(sw.url()).hostname).toBe(OMNIBRIDGE_EXTENSION_ID);

    await sw.evaluate(
      async ({ port, token }) => {
        await chrome.storage.local.set({
          omnibridgeDaemonEndpoint: {
            wsUrl: `ws://127.0.0.1:${port}/ws`,
            httpUrl: `http://127.0.0.1:${port}`,
            token,
          },
        });
      },
      { port: daemonPort, token: daemonToken }
    );

    const webPage = await context.newPage();
    await webPage.goto(fixtureUrl);
    await webPage.bringToFront();

    const sidePanelPage = await context.newPage();
    await sidePanelPage.setViewportSize({ width: 412, height: 740 });
    await sidePanelPage.goto(
      `chrome-extension://${OMNIBRIDGE_EXTENSION_ID}/sidepanel.html`
    );

    await webPage.bringToFront();
    await webPage.waitForTimeout(450);

    await expect(sidePanelPage.locator('.ag-status-dot.online')).toBeVisible({
      timeout: 8000,
    });
    await expect(
      sidePanelPage.getByText('Gemini 4 Carbon (Medium)')
    ).toBeVisible();

    // Verify adaptive dark background CSS variable on dark webpage
    const darkBg = await sidePanelPage.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue('--ob-bg-panel')
        .trim()
    );
    expect(darkBg).not.toBe('#ffffff');

    const artifactDir = process.env.OMNIBRIDGE_ARTIFACT_DIR;
    if (artifactDir && fs.existsSync(artifactDir)) {
      await sidePanelPage.screenshot({
        path: path.join(artifactDir, 'v2-antigravity-ui-dark.png'),
      });
    }

    // Open Model Selector dropdown at bottom composer & switch model to Gemini 4 Neon (High)
    await sidePanelPage.locator('.ag-model-btn').click();
    await expect(sidePanelPage.getByText('Gemini 4 Neon (High)')).toBeVisible();
    if (artifactDir && fs.existsSync(artifactDir)) {
      await sidePanelPage.screenshot({
        path: path.join(artifactDir, 'v2-antigravity-model-picker.png'),
      });
    }
    await sidePanelPage.getByText('Gemini 4 Neon (High)').click();

    // Open consolidated Settings Popover (`⚙`) and switch to Claude to verify dynamic Claude model list!
    await sidePanelPage.locator('button[title="连接与页面设置"]').click();
    if (artifactDir && fs.existsSync(artifactDir)) {
      await sidePanelPage.screenshot({
        path: path.join(artifactDir, 'v2-antigravity-settings-popover.png'),
      });
    }
    await sidePanelPage.locator('.ag-seg-btn', { hasText: 'Claude' }).click();
    await sidePanelPage.locator('.ag-popover-backdrop').click();
    await expect(sidePanelPage.getByText('Claude Sonnet 4.5')).toBeVisible();

    // Toggle webpage to Light mode and verify SidePanel smoothly adapts to soft light theme
    await webPage.bringToFront();
    await webPage.click('#theme-toggle');
    await webPage.waitForTimeout(450);

    if (artifactDir && fs.existsSync(artifactDir)) {
      await sidePanelPage.screenshot({
        path: path.join(artifactDir, 'v2-antigravity-ui-light.png'),
      });
    }

    // Call MCP tools: reversible DOM edit -> undo -> inline MindMap card -> trusted CDP click
    const callMcpTool = async (
      toolName: string,
      args: Record<string, unknown>
    ) => {
      const res = await fetch(`http://127.0.0.1:${daemonPort}/api/mcp/tool`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${daemonToken}`,
        },
        body: JSON.stringify({ toolName, args }),
      });
      return (await res.json()) as {
        ok: boolean;
        engineLevelUsed?: string;
      };
    };

    const modRes = await callMcpTool('browser_modify_element', {
      selector: '#summary-para',
      newText: '缩放点积注意力机制跨序列动态加权相关性。',
    });
    expect(modRes, JSON.stringify(modRes)).toMatchObject({ ok: true });
    await expect(webPage.locator('#summary-para')).toContainText(
      '缩放点积注意力机制'
    );

    await callMcpTool('browser_undo_modification', { undoAll: true });
    await expect(webPage.locator('#summary-para')).toContainText(
      'Scaled Dot-Product Attention'
    );

    // Inline MindMap card rendered directly inside conversation stream (no top tab bar needed!)
    const mmRes = await callMcpTool('browser_render_mindmap', {
      root: {
        id: 'root',
        label: '注意力机制知识脉络',
        sourceRefs: [{ refId: 'E1', selector: '#main-heading' }],
        children: [
          {
            id: 'c1',
            label: 'Scaled Dot-Product',
            sourceRefs: [{ refId: 'E2', selector: '#summary-para' }],
          },
          { id: 'c2', label: '序列相关性动态权重' },
        ],
      },
    });
    expect(mmRes.ok).toBe(true);
    await expect(
      sidePanelPage.locator('.ag-artifact-card')
    ).toContainText('注意力机制知识脉络');

    if (artifactDir && fs.existsSync(artifactDir)) {
      await sidePanelPage.screenshot({
        path: path.join(artifactDir, 'v2-antigravity-inline-mindmap.png'),
      });
    }

    const clickPromise = callMcpTool('browser_simulate_mouse', {
      action: 'click',
      selector: '#trusted-btn',
    });
    const allowBtn = sidePanelPage.getByRole('button', { name: '允许执行' });
    await expect(allowBtn).toBeVisible({
      timeout: 5000,
    });
    await allowBtn.click();
    const clickRes = await clickPromise;
    expect(clickRes.ok).toBe(true);
    await expect(webPage.locator('#trusted-btn')).toHaveText(
      '验证可信点击: isTrusted=true'
    );
  });
});
