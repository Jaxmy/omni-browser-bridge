import React, { useMemo, useState } from 'react';
import type { MindMapNode } from '@omnibridge/shared';

interface LayoutNode {
  node: MindMapNode;
  x: number;
  y: number;
  depth: number;
}

interface LayoutEdge {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

function computeTreeLayout(root: MindMapNode): {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  width: number;
  height: number;
} {
  const nodes: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];
  const colWidth = 198;
  const rowHeight = 52;
  let leafCursor = 0;

  function traverse(n: MindMapNode, depth: number): number {
    const children = n.children ?? [];
    let y: number;
    if (children.length === 0) {
      y = leafCursor * rowHeight + 38;
      leafCursor++;
    } else {
      const childYs = children.map((c) => traverse(c, depth + 1));
      y = (childYs[0] + childYs[childYs.length - 1]) / 2;
      const x = depth * colWidth + 18;
      for (const cy of childYs) {
        edges.push({
          fromX: x + 158,
          fromY: y,
          toX: (depth + 1) * colWidth + 18,
          toY: cy,
        });
      }
    }
    const x = depth * colWidth + 18;
    nodes.push({ node: n, x, y, depth });
    return y;
  }

  traverse(root, 0);
  const maxDepth = nodes.reduce((m, n) => Math.max(m, n.depth), 0);
  return {
    nodes,
    edges,
    width: Math.max(360, (maxDepth + 1) * colWidth + 36),
    height: Math.max(200, leafCursor * rowHeight + 52),
  };
}

function mindMapToMarkdown(node: MindMapNode, depth = 0): string {
  const indent = '  '.repeat(depth);
  const refs = (node.sourceRefs ?? []).map((r) => `[${r.refId}]`).join(' ');
  const line = `${indent}- **${node.label}** ${refs}${node.summary ? ` — ${node.summary}` : ''}`;
  const childLines = (node.children ?? []).map((c) =>
    mindMapToMarkdown(c, depth + 1)
  );
  return [line, ...childLines].join('\n');
}

/**
 * Inline Antigravity Artifact-style MindMap Card rendered directly inside a conversation turn.
 */
export const InlineMindMapCard: React.FC<{
  root: MindMapNode;
  onJumpToRef: (ref: { refId: string; selector?: string; textQuote?: string }) => void;
}> = ({ root, onJumpToRef }) => {
  const [zoom, setZoom] = useState(1);
  const [selected, setSelected] = useState<MindMapNode | null>(null);
  const layout = useMemo(() => computeTreeLayout(root), [root]);

  const exportMarkdown = () => {
    const md = `# ${root.label}\n\n${mindMapToMarkdown(root)}\n`;
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${root.label.slice(0, 24) || 'mindmap'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="ag-artifact-card">
      <div className="ag-artifact-header">
        <div className="ag-artifact-title">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
          >
            <circle cx="6" cy="12" r="3" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="18" cy="18" r="3" />
            <path d="M8.7 10.7 15.3 7.3" />
            <path d="M8.7 13.3 15.3 16.7" />
          </svg>
          <span>{root.label}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="ag-icon-btn-sm"
            onClick={() =>
              setZoom((z) => Math.max(0.65, Number((z - 0.15).toFixed(2))))
            }
            title="缩小"
          >
            −
          </button>
          <button
            className="ag-icon-btn-sm"
            onClick={() =>
              setZoom((z) => Math.min(1.5, Number((z + 0.15).toFixed(2))))
            }
            title="放大"
          >
            +
          </button>
          <button
            className="ag-icon-btn-sm"
            onClick={exportMarkdown}
            title="导出 Markdown 大纲"
          >
            ↓
          </button>
        </div>
      </div>

      <div className="ag-artifact-canvas">
        <svg
          width={layout.width * zoom}
          height={layout.height * zoom}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
        >
          {layout.edges.map((e, idx) => {
            const midX = (e.fromX + e.toX) / 2;
            return (
              <path
                key={idx}
                d={`M ${e.fromX} ${e.fromY} C ${midX} ${e.fromY}, ${midX} ${e.toY}, ${e.toX} ${e.toY}`}
                fill="none"
                stroke="var(--ob-border-strong)"
                strokeWidth={1.5}
              />
            );
          })}

          {layout.nodes.map(({ node, x, y }) => {
            const firstRef = node.sourceRefs?.[0];
            const isSel = selected?.id === node.id;
            return (
              <g
                key={node.id}
                transform={`translate(${x}, ${y - 16})`}
                style={{ cursor: 'pointer' }}
                onClick={() => {
                  setSelected(node);
                  if (firstRef) onJumpToRef(firstRef);
                }}
              >
                <rect
                  width={158}
                  height={32}
                  rx={8}
                  fill={
                    isSel ? 'var(--ob-accent-soft)' : 'var(--ob-bg-elevated)'
                  }
                  stroke={
                    isSel || firstRef
                      ? 'var(--ob-accent-cli)'
                      : 'var(--ob-border-strong)'
                  }
                  strokeWidth={isSel ? 1.6 : 1}
                />
                <text
                  x={10}
                  y={20}
                  fill="var(--ob-fg-primary)"
                  fontSize={11.5}
                  fontFamily="inherit"
                >
                  {node.label.length > 14
                    ? `${node.label.slice(0, 13)}…`
                    : node.label}
                </text>
                {firstRef && (
                  <text
                    x={130}
                    y={20}
                    fill="var(--ob-accent-cli)"
                    fontSize={10}
                    fontWeight="600"
                  >
                    {firstRef.refId}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {selected?.summary && (
        <div className="ag-artifact-footer">
          <strong>{selected.label}：</strong>
          <span>{selected.summary}</span>
        </div>
      )}
    </div>
  );
};
