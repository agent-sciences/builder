export type InlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; children: InlineToken[] }
  | { kind: 'em'; children: InlineToken[] }
  | { kind: 'code'; text: string };

export interface MarkdownListItem {
  text: string;
  children?: MarkdownListBlock[];
}

export interface MarkdownListBlock {
  kind: 'ul' | 'ol';
  start?: number;
  items: MarkdownListItem[];
}

type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;
const headingPattern = /^(#{1,6})\s+(.*)$/;

export type MarkdownBlock =
  | { kind: 'heading'; level: HeadingLevel; text: string }
  | { kind: 'paragraph'; text: string }
  | MarkdownListBlock
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'blockquote'; lines: string[] }
  | { kind: 'code'; text: string };

/** Parses inline Markdown (`code`, `**bold**`, `*italic*`) safely without HTML injection. */
export function parseInlineMarkdown(input: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let cursor = 0;

  const pushText = (text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === 'text') prev.text += text;
    else tokens.push({ kind: 'text', text });
  };

  while (cursor < input.length) {
    if (input[cursor] === '`') {
      const end = input.indexOf('`', cursor + 1);
      if (end > cursor + 1) {
        tokens.push({ kind: 'code', text: input.slice(cursor + 1, end) });
        cursor = end + 1;
        continue;
      }
    }

    if (input.startsWith('**', cursor)) {
      const end = input.indexOf('**', cursor + 2);
      if (end > cursor + 2) {
        tokens.push({
          kind: 'strong',
          children: parseInlineMarkdown(input.slice(cursor + 2, end)),
        });
        cursor = end + 2;
        continue;
      }
    }

    if (input[cursor] === '*' && input[cursor + 1] !== '*' && input[cursor + 1] !== ' ') {
      const end = input.indexOf('*', cursor + 1);
      if (end > cursor + 1 && input[end - 1] !== ' ') {
        tokens.push({
          kind: 'em',
          children: parseInlineMarkdown(input.slice(cursor + 1, end)),
        });
        cursor = end + 1;
        continue;
      }
    }

    pushText(input[cursor]);
    cursor++;
  }

  return tokens;
}

/**
 * Flattens Markdown to one line for a clamped preview. Heading, quote and bullet markers go;
 * inline marks stay, to be read by `parseInlineMarkdown`.
 */
export function flattenMarkdown(markdown: string): string {
  return markdown
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^(?:#{1,6}\s+|>\s?|[-*+]\s+)/, ''))
    .filter(Boolean)
    .join(' ');
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function matchListLine(
  line: string,
): { indent: number; kind: 'ul' | 'ol'; start?: number; text: string } | null {
  const ul = /^(\s*)[-*+]\s+(.*)$/.exec(line);
  if (ul) return { indent: ul[1].length, kind: 'ul', text: ul[2] };
  const ol = /^(\s*)(\d{1,9})[.)]\s+(.*)$/.exec(line);
  if (ol) return { indent: ol[1].length, kind: 'ol', start: Number(ol[2]), text: ol[3] };
  return null;
}

function parseListBlock(
  lines: string[],
  startIndex: number,
  baseIndent: number,
  listKind: 'ul' | 'ol',
  start?: number,
): { block: MarkdownListBlock; nextIndex: number } {
  const items: MarkdownListItem[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const raw = lines[i];
    if (!raw.trim()) {
      let nextIndex = i + 1;
      while (nextIndex < lines.length && !lines[nextIndex].trim()) nextIndex++;
      const next = nextIndex < lines.length && matchListLine(lines[nextIndex]);
      if (
        !next ||
        next.indent < baseIndent ||
        (next.indent === baseIndent && next.kind !== listKind)
      )
        break;
      i = nextIndex;
      continue;
    }
    const matched = matchListLine(raw);
    if (!matched) {
      if (items.length > 0 && /^\s{2,}/.test(raw)) {
        items[items.length - 1].text += ` ${raw.trim()}`;
        i++;
        continue;
      }
      break;
    }

    if (matched.indent < baseIndent) break;

    if (matched.indent > baseIndent) {
      if (items.length === 0) break;
      const nested = parseListBlock(lines, i, matched.indent, matched.kind, matched.start);
      const last = items[items.length - 1];
      last.children = [...(last.children ?? []), nested.block];
      i = nested.nextIndex;
      continue;
    }

    if (matched.kind !== listKind) break;
    items.push({ text: matched.text });
    i++;
  }

  return {
    block: { kind: listKind, ...(start !== undefined && start !== 1 && { start }), items },
    nextIndex: i,
  };
}

/**
 * Parses a focused, safe subset of Markdown (headings, paragraphs, bullet/nested/numbered lists,
 * GFM pipe tables, blockquotes, fenced code blocks, and inline bold/italic/code) into a pure AST.
 */
export function parseSafeMarkdown(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: 'code', text: codeLines.join('\n') });
      continue;
    }

    const heading = headingPattern.exec(trimmed);
    if (heading) {
      blocks.push({
        kind: 'heading',
        level: heading[1].length as HeadingLevel,
        text: heading[2].trim(),
      });
      i++;
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ kind: 'blockquote', lines: quoteLines });
      continue;
    }

    const listStart = matchListLine(line);
    if (listStart) {
      const parsed = parseListBlock(lines, i, listStart.indent, listStart.kind, listStart.start);
      blocks.push(parsed.block);
      i = parsed.nextIndex;
      continue;
    }

    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrimmed = next.trim();
      if (
        !nextTrimmed ||
        nextTrimmed.startsWith('```') ||
        headingPattern.test(nextTrimmed) ||
        nextTrimmed.startsWith('>') ||
        matchListLine(next) !== null ||
        (nextTrimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(nextTrimmed);
      i++;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join(' ') });
  }

  return blocks;
}
