import { Fragment, type ReactNode } from 'react';
import {
  parseInlineMarkdown,
  parseSafeMarkdown,
  type InlineToken,
  type MarkdownListBlock,
} from './markdown.ts';

export { parseInlineMarkdown, parseSafeMarkdown };

function renderInline(tokens: InlineToken[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.kind) {
      case 'text':
        return <Fragment key={key}>{token.text}</Fragment>;
      case 'code':
        return <code key={key}>{token.text}</code>;
      case 'strong':
        return <strong key={key}>{renderInline(token.children, key)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(token.children, key)}</em>;
    }
  });
}

function renderList(block: MarkdownListBlock, keyPrefix: string, depth = 0): ReactNode {
  const Tag = block.kind;
  return (
    <Tag
      key={keyPrefix}
      start={block.start}
      className={depth === 0 ? 'safe-md-list' : 'safe-md-sublist'}
    >
      {block.items.map((item, idx) => (
        <li key={`${keyPrefix}-li-${idx}`}>
          {renderInline(parseInlineMarkdown(item.text), `${keyPrefix}-li-${idx}`)}
          {item.children?.map((child, cIdx) =>
            renderList(child, `${keyPrefix}-li-${idx}-sub-${cIdx}`, depth + 1),
          )}
        </li>
      ))}
    </Tag>
  );
}

/**
 * Inline Markdown (`code`, **bold**, *italic*) as phrasing content, for a line of text that sits
 * inside a button or a clamped preview.
 */
export function InlineMarkdown({ text }: { text: string }) {
  return <>{renderInline(parseInlineMarkdown(text), 'inline')}</>;
}

/**
 * Zero-dependency safe Markdown renderer for example runs and step instructions. Renders
 * strictly via React elements with zero `dangerouslySetInnerHTML`.
 */
export function SafeMarkdown({ text, className }: { text: string; className?: string }) {
  const blocks = parseSafeMarkdown(text);

  return (
    <div className={className ? `safe-md ${className}` : 'safe-md'}>
      {blocks.map((block, index) => {
        const key = `md-${index}`;
        switch (block.kind) {
          case 'heading': {
            const Tag = block.level <= 2 ? 'h3' : 'h4';
            return (
              <Tag key={key} className={block.level <= 2 ? 'safe-md-h3' : 'safe-md-h4'}>
                {renderInline(parseInlineMarkdown(block.text), key)}
              </Tag>
            );
          }
          case 'paragraph': {
            const tokens = parseInlineMarkdown(block.text);
            const standaloneStrong = tokens.length === 1 && tokens[0].kind === 'strong';
            return (
              <p key={key} className={standaloneStrong ? 'safe-md-bold-line' : undefined}>
                {renderInline(tokens, key)}
              </p>
            );
          }
          case 'ul':
          case 'ol':
            return renderList(block, key);
          case 'blockquote':
            return (
              <blockquote key={key} className="safe-md-quote">
                {block.lines.map((line, lIdx) => (
                  <p key={`${key}-q-${lIdx}`}>
                    {renderInline(parseInlineMarkdown(line), `${key}-q-${lIdx}`)}
                  </p>
                ))}
              </blockquote>
            );
          case 'code':
            return (
              <pre key={key} className="safe-md-pre">
                <code>{block.text}</code>
              </pre>
            );
          case 'table':
            return (
              <div key={key} className="safe-md-table-wrap">
                <table className="safe-md-table">
                  <thead>
                    <tr>
                      {block.headers.map((cell, cIdx) => (
                        <th key={`${key}-th-${cIdx}`}>
                          {renderInline(parseInlineMarkdown(cell), `${key}-th-${cIdx}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-tr-${rIdx}`}>
                        {block.headers.map((_, cIdx) => (
                          <td key={`${key}-td-${rIdx}-${cIdx}`}>
                            {renderInline(
                              parseInlineMarkdown(row[cIdx] ?? ''),
                              `${key}-td-${rIdx}-${cIdx}`,
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </div>
  );
}
