import { z } from 'zod';
import type { EngineLevel, GateCategory } from './protocol.js';

export interface BrowserToolDefinition<TSchema extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  minEngineLevel: EngineLevel;
  gateCategory: GateCategory;
  schema: TSchema;
  jsonSchema: Record<string, unknown>;
}

const targetFilterProps = {
  browser: z
    .enum(['chrome', 'edge', 'chromium'])
    .optional()
    .describe('Optional target browser brand when both Edge and Chrome are connected.'),
  tabId: z
    .number()
    .int()
    .optional()
    .describe('Optional specific tabId; omit to target the session-locked or active tab.'),
};

export const BROWSER_TOOLS: BrowserToolDefinition[] = [
  {
    name: 'browser_get_page_context',
    description:
      'Read the active or locked browser tab metadata, readable text excerpt, selection/lasso state, and current cursor position without triggering the F12 debugger banner.',
    minEngineLevel: 'LEVEL_0_CS',
    gateCategory: 'READ_ONLY',
    schema: z.object({
      ...targetFilterProps,
      maxTextChars: z.number().int().min(500).max(50000).default(12000).optional(),
      includeAxTree: z
        .boolean()
        .default(false)
        .optional()
        .describe('Set true to attach CDP on-demand and fetch full Accessibility Tree.'),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        maxTextChars: { type: 'INTEGER' },
        includeAxTree: { type: 'BOOLEAN' },
      },
    },
  },
  {
    name: 'browser_capture_visual_context',
    description:
      'Capture high-resolution viewport/region screenshots paired with spatially aligned DOM element manifest [E1..En] and Set-of-Mark visual labels.',
    minEngineLevel: 'LEVEL_0_CS',
    gateCategory: 'READ_ONLY',
    schema: z.object({
      ...targetFilterProps,
      region: z
        .object({
          x: z.number(),
          y: z.number(),
          width: z.number(),
          height: z.number(),
        })
        .optional()
        .describe('Optional CSS viewport bounding box to crop and analyze.'),
      annotateElements: z.boolean().default(true).optional(),
      pierceIframesViaCdp: z
        .boolean()
        .default(false)
        .optional()
        .describe('Attach on-demand F12 CDP if cross-origin iframes or closed shadow DOM must be pierced.'),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        region: {
          type: 'OBJECT',
          properties: {
            x: { type: 'NUMBER' },
            y: { type: 'NUMBER' },
            width: { type: 'NUMBER' },
            height: { type: 'NUMBER' },
          },
        },
        annotateElements: { type: 'BOOLEAN' },
        pierceIframesViaCdp: { type: 'BOOLEAN' },
      },
    },
  },
  {
    name: 'browser_query_elements',
    description:
      'Query webpage elements by CSS selector, text keyword, ARIA role, or viewport bounding box, returning [E1..En] element handles and computed style summaries.',
    minEngineLevel: 'LEVEL_0_CS',
    gateCategory: 'READ_ONLY',
    schema: z.object({
      ...targetFilterProps,
      selector: z.string().optional(),
      textQuery: z.string().optional(),
      role: z.string().optional(),
      limit: z.number().int().min(1).max(60).default(20).optional(),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        selector: { type: 'STRING' },
        textQuery: { type: 'STRING' },
        role: { type: 'STRING' },
        limit: { type: 'INTEGER' },
      },
    },
  },
  {
    name: 'browser_highlight_elements',
    description:
      'Visually highlight one or more webpage elements by refId (e.g. "E1") or CSS selector with optional explanatory callout badges/notes.',
    minEngineLevel: 'LEVEL_0_CS',
    gateCategory: 'READ_ONLY',
    schema: z.object({
      ...targetFilterProps,
      items: z
        .array(
          z.object({
            refId: z.string().optional(),
            selector: z.string().optional(),
            label: z.string().optional(),
            note: z.string().optional(),
            color: z.string().optional(),
          })
        )
        .min(1),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        items: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              refId: { type: 'STRING' },
              selector: { type: 'STRING' },
              label: { type: 'STRING' },
              note: { type: 'STRING' },
              color: { type: 'STRING' },
            },
          },
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'browser_jump_to_element',
    description:
      'Smoothly scroll the webpage to center a target element (by refId, selector, or text quote) and pulse a focus ring.',
    minEngineLevel: 'LEVEL_0_CS',
    gateCategory: 'READ_ONLY',
    schema: z.object({
      ...targetFilterProps,
      refId: z.string().optional(),
      selector: z.string().optional(),
      textQuote: z.string().optional(),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        refId: { type: 'STRING' },
        selector: { type: 'STRING' },
        textQuote: { type: 'STRING' },
      },
    },
  },
  {
    name: 'browser_clear_annotations',
    description: 'Clear all AI highlight boxes, badges, and floating explanation notes on the page.',
    minEngineLevel: 'LEVEL_0_CS',
    gateCategory: 'READ_ONLY',
    schema: z.object({
      ...targetFilterProps,
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
      },
    },
  },
  {
    name: 'browser_modify_element',
    description:
      'Reversibly edit a webpage element (replace text, inline translation, style tweak, or reading annotation). Automatically recorded in UndoStack.',
    minEngineLevel: 'LEVEL_0_CS',
    gateCategory: 'REVERSIBLE_EDIT',
    schema: z.object({
      ...targetFilterProps,
      refId: z.string().optional(),
      selector: z.string().optional(),
      newText: z.string().optional(),
      newHtml: z.string().optional(),
      setStyles: z.record(z.string()).optional(),
      setAttributes: z.record(z.string()).optional(),
      reason: z.string().optional(),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        refId: { type: 'STRING' },
        selector: { type: 'STRING' },
        newText: { type: 'STRING' },
        newHtml: { type: 'STRING' },
        setStyles: { type: 'OBJECT' },
        setAttributes: { type: 'OBJECT' },
        reason: { type: 'STRING' },
      },
    },
  },
  {
    name: 'browser_undo_modification',
    description:
      'Undo the most recent DOM modification (or a specific mutationId / all modifications) on the target tab.',
    minEngineLevel: 'LEVEL_0_CS',
    gateCategory: 'READ_ONLY',
    schema: z.object({
      ...targetFilterProps,
      mutationId: z.string().optional(),
      undoAll: z.boolean().default(false).optional(),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        mutationId: { type: 'STRING' },
        undoAll: { type: 'BOOLEAN' },
      },
    },
  },
  {
    name: 'browser_simulate_mouse',
    description:
      'Dispatch hardware-trusted mouse interactions (click, dblclick, move, wheel) via on-demand F12 CDP Input.dispatchMouseEvent. Gated by user approval.',
    minEngineLevel: 'LEVEL_1_CDP',
    gateCategory: 'CONFIRM_INTERACTION',
    schema: z.object({
      ...targetFilterProps,
      action: z.enum(['click', 'dblclick', 'move', 'wheel']),
      refId: z.string().optional(),
      selector: z.string().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      deltaY: z.number().optional(),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        action: { type: 'STRING', enum: ['click', 'dblclick', 'move', 'wheel'] },
        refId: { type: 'STRING' },
        selector: { type: 'STRING' },
        x: { type: 'NUMBER' },
        y: { type: 'NUMBER' },
        deltaY: { type: 'NUMBER' },
      },
      required: ['action'],
    },
  },
  {
    name: 'browser_simulate_keyboard',
    description:
      'Dispatch hardware-trusted keyboard text or key press via on-demand F12 CDP Input.dispatchKeyEvent. Blocked on password/payment fields.',
    minEngineLevel: 'LEVEL_1_CDP',
    gateCategory: 'CONFIRM_INTERACTION',
    schema: z.object({
      ...targetFilterProps,
      refId: z.string().optional(),
      selector: z.string().optional(),
      text: z.string().optional(),
      key: z.string().optional(),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        refId: { type: 'STRING' },
        selector: { type: 'STRING' },
        text: { type: 'STRING' },
        key: { type: 'STRING' },
      },
    },
  },
  {
    name: 'browser_capture_snapshot',
    description:
      'Capture a full archival snapshot of the current page (MHTML archive via on-demand CDP + PNG screenshot + structured DOM JSON) saved to local disk.',
    minEngineLevel: 'LEVEL_1_CDP',
    gateCategory: 'READ_ONLY',
    schema: z.object({
      ...targetFilterProps,
      label: z.string().optional(),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        label: { type: 'STRING' },
      },
    },
  },
  {
    name: 'browser_render_mindmap',
    description:
      'Render an interactive Mind Map in the right SidePanel with nodes linked to webpage refIds so clicking any node jumps and highlights the source text.',
    minEngineLevel: 'LEVEL_0_CS',
    gateCategory: 'READ_ONLY',
    schema: z.object({
      ...targetFilterProps,
      root: z.object({
        id: z.string(),
        label: z.string(),
        summary: z.string().optional(),
        sourceRefs: z
          .array(
            z.object({
              refId: z.string(),
              selector: z.string().optional(),
              textQuote: z.string().optional(),
            })
          )
          .optional(),
        children: z.array(z.any()).optional(),
      }),
    }),
    jsonSchema: {
      type: 'OBJECT',
      properties: {
        browser: { type: 'STRING', enum: ['chrome', 'edge', 'chromium'] },
        tabId: { type: 'INTEGER' },
        root: {
          type: 'OBJECT',
          properties: {
            id: { type: 'STRING' },
            label: { type: 'STRING' },
            summary: { type: 'STRING' },
          },
          required: ['id', 'label'],
        },
      },
      required: ['root'],
    },
  },
];

export function getBrowserToolByName(name: string): BrowserToolDefinition | undefined {
  return BROWSER_TOOLS.find((t) => t.name === name);
}
