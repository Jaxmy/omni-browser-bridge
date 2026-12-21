import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { z } from 'zod';
import { BROWSER_TOOLS } from '@omnibridge/shared';
import type { BrowserHub } from '../browser-hub.js';

export interface McpBackendDispatcher {
  callTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<{ ok: boolean; result?: unknown; error?: string }>;
  readResource(uri: string): Promise<string>;
}

export function createHubDispatcher(hub: BrowserHub): McpBackendDispatcher {
  return {
    async callTool(toolName, args) {
      return hub.executeBrowserTool(toolName, args, { sessionId: 'mcp-live' });
    },
    async readResource(uri) {
      if (uri === 'browser://active-tab/summary') {
        return JSON.stringify(
          {
            connectedBrowsers: hub.getConnectedSummary(),
            latestBundleTarget: hub.getLatestBundle()?.target ?? null,
          },
          null,
          2
        );
      }
      if (uri === 'browser://active-tab/last-lasso') {
        const bundle = hub.getLatestBundle();
        if (!bundle) {
          return JSON.stringify({ message: 'No lasso/selection captured yet.' });
        }
        return JSON.stringify(
          {
            bundleId: bundle.bundleId,
            target: bundle.target,
            selection: bundle.selection,
            bundleDiskDir: bundle.bundleDiskDir,
            elements: bundle.elements.slice(0, 30),
          },
          null,
          2
        );
      }
      if (uri === 'browser://active-tab/mutations') {
        const res = await hub.executeBrowserTool('browser_get_page_context', {});
        return JSON.stringify(res.result ?? {}, null, 2);
      }
      return JSON.stringify({ error: `Unknown resource URI: ${uri}` });
    },
  };
}

/**
 * Builds an `@modelcontextprotocol/sdk` McpServer wired to all 12 `browser_*` tools
 * and 3 dynamic browser resources. Can be attached to either StreamableHTTP or Stdio transport.
 */
export function buildOmniBridgeMcpServer(dispatcher: McpBackendDispatcher): McpServer {
  const server = new McpServer({
    name: 'omni-browser-bridge',
    version: '0.1.0',
  });

  for (const tool of BROWSER_TOOLS) {
    const shape = (tool.schema as z.AnyZodObject).shape;
    server.tool(
      tool.name,
      tool.description,
      shape,
      async (args: Record<string, unknown>) => {
        const res = await dispatcher.callTool(tool.name, args);
        if (!res.ok) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: res.error ?? 'Tool execution failed' }],
          };
        }

        const contentBlocks: Array<
          | { type: 'text'; text: string }
          | { type: 'image'; data: string; mimeType: string }
        > = [];

        // If visual capture returned base64 PNG screenshots, attach real MCP image blocks
        const resultObj = (res.result ?? {}) as Record<string, unknown>;
        const annotated =
          typeof resultObj.annotatedOverlayBase64 === 'string'
            ? resultObj.annotatedOverlayBase64
            : typeof resultObj.regionCropBase64 === 'string'
              ? resultObj.regionCropBase64
              : typeof resultObj.overviewImageBase64 === 'string'
                ? resultObj.overviewImageBase64
                : undefined;

        if (annotated) {
          const cleanB64 = annotated.replace(/^data:image\/\w+;base64,/, '');
          contentBlocks.push({
            type: 'image',
            data: cleanB64,
            mimeType: 'image/png',
          });
        }

        const sanitizedJson = { ...resultObj };
        delete sanitizedJson.overviewImageBase64;
        delete sanitizedJson.regionCropBase64;
        delete sanitizedJson.annotatedOverlayBase64;

        contentBlocks.push({
          type: 'text',
          text: JSON.stringify(sanitizedJson, null, 2),
        });

        return { content: contentBlocks };
      }
    );
  }

  server.resource(
    'active-tab-summary',
    'browser://active-tab/summary',
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: await dispatcher.readResource(uri.href),
        },
      ],
    })
  );

  server.resource(
    'active-tab-last-lasso',
    'browser://active-tab/last-lasso',
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: await dispatcher.readResource(uri.href),
        },
      ],
    })
  );

  server.resource(
    'active-tab-mutations',
    'browser://active-tab/mutations',
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: await dispatcher.readResource(uri.href),
        },
      ],
    })
  );

  return server;
}
