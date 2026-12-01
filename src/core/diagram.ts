import {
  isMainSessionStep,
  orderedSteps,
  resolveOutputStep,
  type AgentSystem,
  type WorkflowStep,
} from './schema.ts';
import { retryEdgeLabel } from './flow.ts';
import {
  COMPONENT_ROLE_COLORS,
  resolveComponent,
  stepIconKind,
  type ComponentIconKind,
} from './components.ts';

const CARD_W = 216;
const CARD_H = 82;
const COL_GAP = 108;
const ROW_GAP = 36;
const PAD_X = 36;
const PAD_TOP = 64;
const PAD_BOTTOM = 42;

const esc = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

const clip = (value: string, max: number) =>
  value.length > max ? value.slice(0, max - 1).trimEnd() + '…' : value;

function stepBadge(step: WorkflowStep): string {
  switch (step.kind) {
    case 'single':
      if (isMainSessionStep(step)) {
        return step.capabilities?.includes('image-generation')
          ? '1 agent · main session · image'
          : '1 agent · main session';
      }
      if (step.outputMode === 'split') {
        return step.splitCap === false
          ? `Splits into ${step.itemCount ?? 5} · 1 call`
          : `Splits into up to ${step.itemCount ?? 5} · 1 call`;
      }
      if (step.outputMode === 'unusual') return `${step.itemCount ?? 5} unusual options · 1 call`;
      if (step.outputMode === 'combine') return 'Merges all · keeps tensions';
      return '1 agent · fresh context';
    case 'parallel': {
      if (step.roles?.length) return `${step.members} angles · isolated`;
      return `${step.members} isolated · no peer drafts`;
    }
    case 'map':
      return '1 per item · isolated';
    case 'team':
      return step.roles?.length
        ? `${step.members} roles · blind R1 → R${step.rounds}`
        : `${step.members} agents · blind R1 → R${step.rounds}`;
    case 'choose': {
      const keep = step.keepCount ?? 1;
      return keep > 1 ? `Passes top ${keep} only` : 'Passes winner only';
    }
    case 'human':
      return 'Pauses for your reply';
    case 'check': {
      const n = step.evaluators ?? 1;
      const retryWord = step.retry?.maxRetries === 1 ? 'retry' : 'retries';
      if (step.strategy === 'counterfactual') {
        if (n > 1) {
          return step.retry
            ? `Counterfactual (${n}) · ${step.retry.maxRetries} ${retryWord}`
            : `Counterfactual · ${n} judges`;
        }
        return step.retry
          ? `Counterfactual · max ${step.retry.maxRetries} ${retryWord}`
          : 'Counterfactual check';
      }
      if (n > 1) {
        return step.retry
          ? `${n} uninvolved · max ${step.retry.maxRetries} ${retryWord}`
          : `${n} uninvolved reviewers`;
      }
      return step.retry
        ? `Uninvolved · max ${step.retry.maxRetries} ${retryWord}`
        : 'Uninvolved reviewer';
    }
  }
}

function stepTag(step: WorkflowStep): string {
  const comp = resolveComponent(step);
  if (comp.id === 'counterexample-check') return 'Counterexample';
  return comp.name;
}

/** Crisp 12x12 mini-topology vector glyph (scaled from 20x20 grid) for exported GitHub SVGs. */
function miniIconSvg(kind: ComponentIconKind, color: string): string {
  const stroke = `fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"`;
  switch (kind) {
    case 'single':
      return `<g ${stroke}><circle cx="10" cy="10" r="4.6"/></g>`;
    case 'unusual':
      return `<g ${stroke}><circle cx="4.2" cy="10" r="2" fill="${color}" stroke="none"/><path d="M6 9L13.5 4.5M6 10h7.5M6 11l7.5 4.5"/><circle cx="15.5" cy="4.2" r="1.5"/><circle cx="15.5" cy="10" r="1.5"/><circle cx="15.5" cy="15.8" r="1.5"/></g>`;
    case 'parallel':
    case 'angles':
      return `<g ${stroke}><rect x="2.2" y="4.2" width="4.2" height="11.6" rx="1.3"/><rect x="7.9" y="4.2" width="4.2" height="11.6" rx="1.3"/><rect x="13.6" y="4.2" width="4.2" height="11.6" rx="1.3"/></g>`;
    case 'split-map':
      return `<g ${stroke}><rect x="7.2" y="2.2" width="5.6" height="3.8" rx="1"/><path d="M10 6v2.2M4.3 10.6V8.6h11.4v2"/><rect x="2.2" y="11.2" width="4.2" height="6.2" rx="1.1"/><rect x="7.9" y="11.2" width="4.2" height="6.2" rx="1.1"/><rect x="13.6" y="11.2" width="4.2" height="6.2" rx="1.1"/></g>`;
    case 'synthesize':
      return `<g ${stroke}><path d="M4.2 3.4L8 8.2M10 3v5M15.8 3.4L12 8.2"/><rect x="5" y="8.6" width="10" height="8" rx="2.4"/></g>`;
    case 'team':
      return `<g ${stroke}><path d="M10 6.8L5.8 13.2M10 6.8l4.2 6.4M7.1 14.3h5.8"/><circle cx="10" cy="4.8" r="2.1"/><circle cx="4.8" cy="14.3" r="2.1"/><circle cx="15.2" cy="14.3" r="2.1"/></g>`;
    case 'debate':
      return `<g ${stroke}><circle cx="4.4" cy="10" r="2.2"/><circle cx="15.6" cy="10" r="2.2"/><path d="M7.6 8h4.8M12.4 12H7.6"/></g>`;
    case 'choose':
      return `<g ${stroke}><path d="M4.2 3.5l4.2 4.3M10 3v4.3M15.8 3.5l-4.2 4.3"/><path d="M10 7.4l3 3-3 3-3-3z"/><path d="M10 13.4v4"/></g>`;
    case 'human':
      return `<g ${stroke}><circle cx="8.2" cy="6.4" r="2.4"/><path d="M3.6 15.8c.5-2.7 2.4-4 4.6-4s4.1 1.3 4.6 4"/><path d="M15.4 6v5M17.6 6v5"/></g>`;
    case 'check':
      return `<g ${stroke}><path d="M3.2 5.2v9.6" stroke-dasharray="2 2"/><rect x="6.4" y="4.2" width="10.8" height="11.6" rx="2.4"/><path d="M9.1 10.2l2 2 3.5-4"/></g>`;
    case 'counterfactual':
      return `<g ${stroke}><path d="M4.2 7.2h8.2a3.2 3.2 0 010 6.4H7.2"/><path d="M6.4 5l-2.4 2.2 2.4 2.2"/><path d="M9.4 11.4l-2.4 2.2 2.4 2.2"/></g>`;
  }
}

export function renderDarkModeSafeSvg(system: AgentSystem): string {
  const steps = orderedSteps(system);
  const rank = new Map<string, number>();
  for (const step of steps) {
    const upstreamRanks = step.inputs
      .filter((r) => !r.startsWith('$input:'))
      .map((id) => rank.get(id) ?? 0);
    rank.set(step.id, upstreamRanks.length ? Math.max(...upstreamRanks) + 1 : 0);
  }

  const columns = new Map<number, WorkflowStep[]>();
  for (const step of steps) {
    const c = rank.get(step.id) ?? 0;
    const list = columns.get(c) ?? [];
    list.push(step);
    columns.set(c, list);
  }

  const maxCol = Math.max(0, ...columns.keys());
  const maxRows = Math.max(1, ...[...columns.values()].map((list) => list.length));
  const hasRetry = steps.some((s) => s.kind === 'check' && s.retry);
  const extraTop = hasRetry ? 40 : 0;

  const pos = new Map<string, { x: number; y: number }>();
  for (let c = 0; c <= maxCol; c++) {
    const colSteps = columns.get(c) ?? [];
    const colHeight = colSteps.length * CARD_H + (colSteps.length - 1) * ROW_GAP;
    const totalHeight = maxRows * CARD_H + (maxRows - 1) * ROW_GAP;
    const startY = PAD_TOP + extraTop + (totalHeight - colHeight) / 2;
    colSteps.forEach((step, r) => {
      pos.set(step.id, {
        x: PAD_X + c * (CARD_W + COL_GAP),
        y: startY + r * (CARD_H + ROW_GAP),
      });
    });
  }

  const isSkipSameBand = (fromId: string, toId: string): boolean => {
    const fromCol = rank.get(fromId) ?? 0;
    const toCol = rank.get(toId) ?? 0;
    if (toCol - fromCol <= 1) return false;
    const fromPos = pos.get(fromId);
    const toPos = pos.get(toId);
    if (!fromPos || !toPos) return false;
    return Math.abs(fromPos.y - toPos.y) < CARD_H;
  };

  let skipCount = 0;
  for (const step of steps) {
    for (const ref of step.inputs) {
      if (!ref.startsWith('$input:') && isSkipSameBand(ref, step.id)) skipCount++;
    }
  }
  const extraBottom = skipCount > 0 ? 44 + (skipCount - 1) * 24 : 0;

  const contentW = PAD_X * 2 + (maxCol + 1) * CARD_W + maxCol * COL_GAP;
  const width = Math.max(540, contentW);
  const cardsBottom = PAD_TOP + extraTop + maxRows * CARD_H + (maxRows - 1) * ROW_GAP;
  const height = cardsBottom + extraBottom + PAD_BOTTOM;

  const stepById = new Map(steps.map((s) => [s.id, s]));
  const outStep = resolveOutputStep(system);

  const edgesSvg: string[] = [];
  const labelsSvg: string[] = [];
  let skipLane = 0;
  for (const step of steps) {
    const to = pos.get(step.id)!;
    for (const ref of step.inputs) {
      if (ref.startsWith('$input:')) continue;
      const fromStep = stepById.get(ref);
      const from = pos.get(ref);
      if (!from || !fromStep) continue;
      const label = clip(fromStep.outputLabel || '', 18);

      if (isSkipSameBand(ref, step.id)) {
        const sx1 = from.x + Math.round(CARD_W * 0.65);
        const sy1 = from.y + CARD_H;
        const sx2 = to.x + Math.round(CARD_W * 0.35);
        const sy2 = to.y + CARD_H;
        const arcY = cardsBottom + 44 + skipLane * 24;
        skipLane++;
        const d = `M ${sx1} ${sy1} C ${sx1} ${arcY}, ${sx2} ${arcY}, ${sx2} ${sy2 + 3}`;
        edgesSvg.push(`<g class="edge"><path d="${d}" marker-end="url(#arrow-green)"/></g>`);
        if (label) {
          const midY = Math.round(0.25 * ((sy1 + sy2) / 2) + 0.75 * arcY) - 4;
          labelsSvg.push(
            `<text class="edge-label" x="${Math.round((sx1 + sx2) / 2)}" y="${midY}" text-anchor="middle">${esc(label)}</text>`,
          );
        }
        continue;
      }

      const x1 = from.x + CARD_W;
      const y1 = from.y + CARD_H / 2;
      const x2 = to.x;
      const y2 = to.y + CARD_H / 2;
      const dx = Math.max(24, (x2 - x1) * 0.45);
      const d =
        Math.abs(y1 - y2) < 1 && x2 - x1 <= COL_GAP + 8
          ? `M ${x1} ${y1} L ${x2 - 3} ${y2}`
          : `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2 - 3} ${y2}`;
      const lx = Math.round((x1 + x2) / 2);
      const ly = Math.round((y1 + y2) / 2) - 9;
      edgesSvg.push(`<g class="edge"><path d="${d}" marker-end="url(#arrow-green)"/></g>`);
      if (label) {
        labelsSvg.push(
          `<text class="edge-label" x="${lx}" y="${ly}" text-anchor="middle">${esc(label)}</text>`,
        );
      }
    }

    if (step.kind === 'check' && step.retry) {
      const from = pos.get(step.id);
      const target = pos.get(step.retry.targetStepId);
      const targetStep = stepById.get(step.retry.targetStepId);
      if (from && target && targetStep) {
        const x1 = from.x + CARD_W / 2;
        const y1 = from.y;
        const x2 = target.x + CARD_W / 2;
        const y2 = target.y;
        const arcY = Math.min(y1, y2) - 36;
        const d = `M ${x1} ${y1} C ${x1} ${arcY}, ${x2} ${arcY}, ${x2} ${y2 - 3}`;
        const label = retryEdgeLabel(targetStep, step.retry.maxRetries);
        edgesSvg.push(`<g class="edge retry"><path d="${d}" marker-end="url(#arrow-orange)"/></g>`);
        const midY = Math.round(0.25 * ((y1 + y2) / 2) + 0.75 * arcY) - 4;
        labelsSvg.push(
          `<text class="retry-label" x="${Math.round((x1 + x2) / 2)}" y="${midY}" text-anchor="middle">${esc(label)}</text>`,
        );
      }
    }
  }

  const nodesSvg = steps.map((step, idx) => {
    const p = pos.get(step.id)!;
    const comp = resolveComponent(step);
    const colors = COMPONENT_ROLE_COLORS[comp.role];
    const isOut = outStep?.id === step.id;
    const accent = colors.ink;
    const tagBg = colors.bg;
    const tagFg = colors.text;
    const tagText = `${idx + 1}. ${stepTag(step)}`;
    const tagW = Math.min(isOut ? 148 : 186, Math.max(104, Math.round(tagText.length * 6.4 + 32)));
    const icon = miniIconSvg(stepIconKind(step), accent);
    return [
      `<g class="card" transform="translate(${p.x} ${p.y})">`,
      `  <rect class="card-bg" width="${CARD_W}" height="${CARD_H}" rx="10" ry="10"/>`,
      `  <rect x="0" y="0" width="5" height="${CARD_H}" rx="2.5" fill="${accent}"/>`,
      `  <rect x="14" y="10" width="${tagW}" height="18" rx="9" fill="${tagBg}" stroke="${colors.border}" stroke-width="0.9"/>`,
      `  <g transform="translate(20 13) scale(0.6)">${icon}</g>`,
      `  <text class="tag" x="35" y="22.5" fill="${tagFg}">${esc(tagText)}</text>`,
      isOut
        ? `  <text class="out-pill" x="${CARD_W - 12}" y="22" text-anchor="end">Output</text>`
        : '',
      `  <text class="name" x="14" y="47">${esc(clip(step.name, 22))}</text>`,
      `  <text class="meta" x="14" y="67">${esc(clip(stepBadge(step), 31))}</text>`,
      `</g>`,
    ]
      .filter(Boolean)
      .join('\n');
  });

  const inputsLine = system.inputs.map((i) => i.name).join(', ');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(system.name)} workflow diagram">`,
    `  <title>${esc(system.name)}</title>`,
    `  <defs>`,
    `    <marker id="arrow-green" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`,
    `      <path d="M 0 1 L 10 5 L 0 9 z" fill="#6E847C"/>`,
    `    </marker>`,
    `    <marker id="arrow-orange" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`,
    `      <path d="M 0 1 L 10 5 L 0 9 z" fill="#A65D00"/>`,
    `    </marker>`,
    `  </defs>`,
    `  <style>`,
    `    .surface { fill: #F8F1EB; stroke: #C7D3CD; stroke-width: 1.5; }`,
    `    .title { font: 600 18px Newsreader, Georgia, "Times New Roman", serif; fill: #152E2B; }`,
    `    .subtitle { font: 400 11.5px Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #52645F; }`,
    `    .card-bg { fill: #FFFFFF; stroke: #C7D3CD; stroke-width: 1.3; }`,
    `    .tag { font: 600 10px Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }`,
    `    .out-pill { font: 600 9.5px Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #004D2A; }`,
    `    .name { font: 600 14.5px Newsreader, Georgia, "Times New Roman", serif; fill: #152E2B; }`,
    `    .meta { font: 400 11px Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #52645F; }`,
    `    .edge path { fill: none; stroke: #6E847C; stroke-width: 1.7; }`,
    `    .edge.retry path { stroke: #A65D00; stroke-dasharray: 5 4; }`,
    `    .edge-label { font: 500 10.5px Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #254B40; paint-order: stroke; stroke: #F8F1EB; stroke-width: 5px; stroke-linejoin: round; }`,
    `    .retry-label { font: 600 10.5px Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #A65D00; paint-order: stroke; stroke: #F8F1EB; stroke-width: 5px; stroke-linejoin: round; }`,
    `    .footer { font: 400 10.5px Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #52645F; }`,
    `  </style>`,
    `  <rect class="surface" x="1" y="1" width="${width - 2}" height="${height - 2}" rx="14" ry="14"/>`,
    `  <text class="title" x="${PAD_X}" y="31">${esc(system.name)}</text>`,
    `  <text class="subtitle" x="${PAD_X}" y="48">Inputs: ${esc(clip(inputsLine, 48))}  →  Output: ${esc(clip(system.outputName, 36))}</text>`,
    ...edgesSvg.map((e) => `  ${e}`),
    ...nodesSvg,
    ...labelsSvg.map((l) => `  ${l}`),
    `  <text class="footer" x="${PAD_X}" y="${height - 14}">Agent Systems Studio · agent-sciences.org</text>`,
    `</svg>`,
    '',
  ].join('\n');
}
