import React, { useState } from 'react';

interface MarkdownProseProps {
  content: string;
  onCiteHover?: (refId: string) => void;
  onCiteLeave?: () => void;
  onCiteClick?: (refId: string) => void;
}

const CodeBlockView: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="ag-code-block">
      <div className="ag-code-header">
        <span className="ag-code-lang">{lang || 'text'}</span>
        <button type="button" className="ag-code-copy" onClick={handleCopy}>
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
};

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
    } else if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return (
    cells.length > 0 &&
    cells.every((c) => /^:?-{2,}:?$/.test(c.trim()))
  );
}

function parseTableAlignments(line: string): Array<'left' | 'center' | 'right'> {
  return splitTableRow(line).map((cell) => {
    const c = cell.trim();
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function isBlockStarter(line: string, nextLine?: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^```/.test(t)) return true;
  if (/^#{1,6}\s+/.test(t)) return true;
  if (/^(?:[-*_]\s*){3,}$/.test(t)) return true;
  if (/^>\s?/.test(t)) return true;
  if (/^\s*[-*+•]\s+/.test(line)) return true;
  if (/^\s*\d+[.)]\s+/.test(line)) return true;
  if (t.includes('|') && nextLine && isTableSeparatorLine(nextLine)) return true;
  return false;
}

export const MarkdownProse: React.FC<MarkdownProseProps> = ({
  content,
  onCiteHover,
  onCiteLeave,
  onCiteClick,
}) => {
  const renderInline = (text: string, keyPrefix = ''): React.ReactNode[] => {
    // Tokenize inline code, [E12] citations, links [text](url), **bold**, ~~strike~~, *italic*
    const tokenRe =
      /(`[^`\n]+`|\[E\d+\]|\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^)\s]+\)|\*\*[^*\n]+?\*\*|~~[^~\n]+?~~|\*(?!\s)[^*\n]+?(?<!\s)\*)/g;
    const out: React.ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    let tokIdx = 0;

    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > lastIndex) {
        out.push(
          <React.Fragment key={`${keyPrefix}t-${tokIdx++}`}>
            {text.slice(lastIndex, match.index)}
          </React.Fragment>
        );
      }

      const tok = match[0];
      const key = `${keyPrefix}m-${tokIdx++}`;

      if (tok.startsWith('`') && tok.endsWith('`') && tok.length >= 2) {
        out.push(<code key={key}>{tok.slice(1, -1)}</code>);
      } else if (/^\[E\d+\]$/.test(tok)) {
        const refId = tok.slice(1, -1);
        out.push(
          <span
            key={key}
            className="ag-cite-pill"
            title={`悬停高亮 ${refId} · 点击定位原文`}
            onMouseEnter={() => onCiteHover?.(refId)}
            onMouseLeave={() => onCiteLeave?.()}
            onClick={() => onCiteClick?.(refId)}
          >
            {refId}
          </span>
        );
      } else if (tok.startsWith('[') && tok.includes('](') && tok.endsWith(')')) {
        const splitIdx = tok.indexOf('](');
        const label = tok.slice(1, splitIdx);
        const href = tok.slice(splitIdx + 2, -1);
        out.push(
          <a
            key={key}
            className="ag-md-link"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {label}
          </a>
        );
      } else if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
        out.push(<strong key={key}>{renderInline(tok.slice(2, -2), `${key}-`)}</strong>);
      } else if (tok.startsWith('~~') && tok.endsWith('~~') && tok.length > 4) {
        out.push(<del key={key}>{renderInline(tok.slice(2, -2), `${key}-`)}</del>);
      } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
        out.push(<em key={key}>{renderInline(tok.slice(1, -1), `${key}-`)}</em>);
      } else {
        out.push(<React.Fragment key={key}>{tok}</React.Fragment>);
      }

      lastIndex = tokenRe.lastIndex;
    }

    if (lastIndex < text.length) {
      out.push(
        <React.Fragment key={`${keyPrefix}e-${tokIdx}`}>
          {text.slice(lastIndex)}
        </React.Fragment>
      );
    }

    return out;
  };

  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // 1. Fenced code block
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+-]*)/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i++;
      }
      blocks.push(
        <CodeBlockView key={`code-${i}`} lang={lang} code={codeLines.join('\n')} />
      );
      continue;
    }

    // 2. Headings (# .. ######)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const body = renderInline(headingMatch[2], `h-${i}-`);
      if (level === 1) blocks.push(<h1 key={`h-${i}`}>{body}</h1>);
      else if (level === 2) blocks.push(<h2 key={`h-${i}`}>{body}</h2>);
      else if (level === 3) blocks.push(<h3 key={`h-${i}`}>{body}</h3>);
      else blocks.push(<h4 key={`h-${i}`}>{body}</h4>);
      i++;
      continue;
    }

    // 3. Horizontal rule
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="ag-md-hr" />);
      i++;
      continue;
    }

    // 4. GFM Table (header row + separator row + body rows)
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      const alignments = parseTableAlignments(lines[i + 1]);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={`tbl-${i}`} className="ag-table-wrap">
          <table className="ag-md-table">
            <thead>
              <tr>
                {headers.map((h, ci) => (
                  <th key={ci} style={{ textAlign: alignments[ci] ?? 'left' }}>
                    {renderInline(h, `th-${i}-${ci}-`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci} style={{ textAlign: alignments[ci] ?? 'left' }}>
                      {renderInline(row[ci] ?? '', `td-${i}-${ri}-${ci}-`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // 5. Blockquote / GitHub Alert
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const firstLine = quoteLines[0] || '';
      const alertMatch = firstLine.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i);
      if (alertMatch) {
        const alertType = alertMatch[1].toUpperCase();
        const alertBody = quoteLines.slice(1).join('\n');
        blocks.push(
          <div
            key={`alert-${i}`}
            className={`ag-md-alert ag-md-alert-${alertType.toLowerCase()}`}
          >
            <div className="ag-md-alert-title">{alertType}</div>
            <div className="ag-md-alert-body">
              {renderInline(alertBody, `al-${i}-`)}
            </div>
          </div>
        );
      } else {
        blocks.push(
          <blockquote key={`bq-${i}`} className="ag-md-blockquote">
            {quoteLines.map((ql, qi) => (
              <p key={qi}>{renderInline(ql, `bq-${i}-${qi}-`)}</p>
            ))}
          </blockquote>
        );
      }
      continue;
    }

    // 6. Ordered list (supports nested bullet sub-items right underneath!)
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: Array<{
        text: string;
        subItems: string[];
      }> = [];
      while (i < lines.length) {
        const cur = lines[i];
        const ordMatch = cur.match(/^\s*\d+[.)]\s+(.*)$/);
        if (ordMatch) {
          items.push({ text: ordMatch[1], subItems: [] });
          i++;
          // Absorb indented or immediately following sub-bullets under this ordered item
          while (i < lines.length) {
            const sub = lines[i];
            const subBullet = sub.match(/^\s*[-*+•]\s+(.*)$/);
            if (subBullet) {
              items[items.length - 1].subItems.push(subBullet[1]);
              i++;
              continue;
            }
            if (sub.trim() === '' && i + 1 < lines.length && /^\s+[-*+•]\s+/.test(lines[i + 1])) {
              i++;
              continue;
            }
            break;
          }
          continue;
        }
        // Blank line followed by another ordered item continues the list
        if (
          cur.trim() === '' &&
          i + 1 < lines.length &&
          /^\s*\d+[.)]\s+/.test(lines[i + 1])
        ) {
          i++;
          continue;
        }
        break;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="ag-md-ol">
          {items.map((item, idx) => (
            <li key={idx}>
              <span>{renderInline(item.text, `ol-${i}-${idx}-`)}</span>
              {item.subItems.length > 0 && (
                <ul className="ag-md-ul ag-md-sub-ul">
                  {item.subItems.map((sub, sIdx) => (
                    <li key={sIdx}>
                      {renderInline(sub, `olsub-${i}-${idx}-${sIdx}-`)}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // 7. Unordered list (-, *, +, •)
    if (/^\s*[-*+•]\s+/.test(line)) {
      const items: Array<{ indent: number; text: string }> = [];
      while (i < lines.length) {
        const cur = lines[i];
        const ulMatch = cur.match(/^(\s*)[-*+•]\s+(.*)$/);
        if (ulMatch) {
          items.push({ indent: ulMatch[1].length, text: ulMatch[2] });
          i++;
          continue;
        }
        if (
          cur.trim() === '' &&
          i + 1 < lines.length &&
          /^\s*[-*+•]\s+/.test(lines[i + 1])
        ) {
          i++;
          continue;
        }
        break;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="ag-md-ul">
          {items.map((item, idx) => (
            <li
              key={idx}
              style={item.indent >= 2 ? { marginLeft: 14, listStyleType: 'circle' } : undefined}
            >
              {renderInline(item.text, `ul-${i}-${idx}-`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // 8. Normal paragraph (stops immediately before any block starter!)
    const paraLines: string[] = [];
    while (i < lines.length && lines[i].trim() && !isBlockStarter(lines[i], lines[i + 1])) {
      paraLines.push(lines[i]);
      i++;
    }
    if (paraLines.length === 0) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={`p-${i}`}>
        {paraLines.map((pl, pi) => (
          <React.Fragment key={pi}>
            {pi > 0 && <br />}
            {renderInline(pl, `p-${i}-${pi}-`)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return <div className="ag-md-root">{blocks}</div>;
};
