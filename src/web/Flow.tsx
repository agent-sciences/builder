import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
} from 'react';
import {
  hasExampleRun,
  isMainSessionStep,
  resolveOutputStep,
  type AgentSystem,
  type WorkflowStep,
} from '../core/schema.ts';
import {
  flowInputs,
  flowLayout,
  flowOutput,
  isCheckerOnlyInput,
  type FlowEdge,
} from '../core/flow.ts';
import {
  COMPONENT_ROLES,
  COMPONENT_ROLE_LABELS,
  railItemsByRole,
  resolveComponent,
  resolveRailItemId,
  stepIconKind,
  suggestedRailItemsFor,
  type RailItemId,
} from '../core/components.ts';
import { estimateCalls, type PlatformFinding } from '../core/platforms.ts';
import { alsoStepNote } from './ChecksChip.tsx';
import {
  AgentIcon,
  CopyIcon,
  ExampleIcon,
  PencilIcon,
  PersonIcon,
  TopologyIcon,
  TrashIcon,
} from './icons.tsx';

type Box = { x: number; y: number; w: number; h: number };
type Geometry = { width: number; height: number; cards: Record<string, Box> };
type Point = [number, number];

/** Where a step can be placed: before row 1, between two steps, after a step, or at the end. */
type InsertTarget = { fromId: string; toId: string } | { afterId: string } | 'start' | 'end';
type OpenMenu = { target: InsertTarget; x: number; y: number };

const WIDE_MIN_WIDTH = 560;
const SLATE_WIRE = '#6e847c';
const GREEN = '#004d2a';
const ORANGE = '#a65d00';

/** Carried by a rail item dragged from the palette onto a slot in the flow. */
export const STEP_DRAG_TYPE = 'application/x-agent-systems-step';

/** Keys of the input and output nodes among the measured cards. */
const INPUT_NODE = '$inputs';
const OUTPUT_NODE = '$output';

export interface StepPatternMeta {
  actorKind: 'agent' | 'human';
  actorCount: string;
  actorTitle: string;
  config: string;
}

/** Structured organizational mechanism metadata for the left Pattern pane of a step card. */
export function stepPatternSummary(step: WorkflowStep): StepPatternMeta {
  switch (step.kind) {
    case 'single':
      if (isMainSessionStep(step)) {
        return {
          actorKind: 'agent',
          actorCount: '1',
          actorTitle: '1 agent in main session',
          config: 'main session',
        };
      }
      if (step.outputMode === 'split') {
        return {
          actorKind: 'agent',
          actorCount: '1',
          actorTitle: '1 fresh agent',
          config:
            step.splitCap === false
              ? `${step.itemCount ?? 5} parts`
              : `up to ${step.itemCount ?? 5} parts`,
        };
      }
      if (step.outputMode === 'unusual') {
        return {
          actorKind: 'agent',
          actorCount: '1',
          actorTitle: '1 fresh agent',
          config: `${step.itemCount ?? 5} options`,
        };
      }
      if (step.outputMode === 'combine') {
        return {
          actorKind: 'agent',
          actorCount: '1',
          actorTitle: '1 fresh agent',
          config: 'keeps disagreements',
        };
      }
      return {
        actorKind: 'agent',
        actorCount: '1',
        actorTitle: '1 fresh agent',
        config: 'fresh context',
      };
    case 'parallel':
      return {
        actorKind: 'agent',
        actorCount: String(step.members),
        actorTitle: `${step.members} isolated agents`,
        config: step.roles?.length ? `${step.roles.length} angles · isolated` : 'isolated',
      };
    case 'map':
      return {
        actorKind: 'agent',
        actorCount: '1/item',
        actorTitle: `1 isolated agent per item (up to ${step.maxItems ?? 8})`,
        config: `≤ ${step.maxItems ?? 8} · isolated`,
      };
    case 'team':
      return {
        actorKind: 'agent',
        actorCount: String(step.members),
        actorTitle: `${step.members} teammates across ${step.rounds} rounds`,
        config: step.roles?.length
          ? `${step.roles.length} roles · blind R1 → R${step.rounds}`
          : `blind R1 → R${step.rounds}`,
      };
    case 'choose': {
      const keep = step.keepCount ?? 1;
      return {
        actorKind: 'agent',
        actorCount: '1',
        actorTitle: '1 fresh selector agent',
        config: keep > 1 ? `top ${keep} only` : 'winner only',
      };
    }
    case 'human':
      return {
        actorKind: 'human',
        actorCount: 'You',
        actorTitle: 'Human checkpoint (0 agents)',
        config: 'pauses chat',
      };
    case 'check': {
      const n = step.evaluators ?? 1;
      const retries = step.retry?.maxRetries;
      const retryPhrase = retries ? `max ${retries} ${retries === 1 ? 'retry' : 'retries'}` : '';
      const base = step.strategy === 'counterfactual' ? 'flipped probes' : 'uninvolved';
      return {
        actorKind: 'agent',
        actorCount: n > 1 ? `${n} judges` : '1 judge',
        actorTitle: `${n} uninvolved ${n === 1 ? 'reviewer' : 'reviewers'}`,
        config: retryPhrase || base,
      };
    }
  }
}

function topFinding(findings: PlatformFinding[]): PlatformFinding | undefined {
  return (
    findings.find((f) => f.severity === 'hard') ??
    findings.find((f) => f.severity === 'warning') ??
    findings[0]
  );
}

/** An SVG path through `points` with rounded corners. */
function roundedPath(raw: Point[], radius = 10): string {
  const points = raw.filter(
    (p, i) => i === 0 || Math.hypot(p[0] - raw[i - 1][0], p[1] - raw[i - 1][1]) > 0.5,
  );
  if (points.length < 2) return '';
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1];
    const [cx, cy] = points[i];
    const [nx, ny] = points[i + 1];
    const inLen = Math.hypot(cx - px, cy - py);
    const outLen = Math.hypot(nx - cx, ny - cy);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    const ax = cx - ((cx - px) / inLen) * r;
    const ay = cy - ((cy - py) / inLen) * r;
    const bx = cx + ((nx - cx) / outLen) * r;
    const by = cy + ((ny - cy) / outLen) * r;
    d += ` L ${ax} ${ay} Q ${cx} ${cy} ${bx} ${by}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${last[0]} ${last[1]}`;
}

type DrawnEdge = {
  edge: FlowEdge;
  d: string;
  /** Midpoint of the connection, for its label and its insert button. */
  mid: Point;
};

function sameGeometry(a: Geometry, b: Geometry): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  const aKeys = Object.keys(a.cards);
  if (aKeys.length !== Object.keys(b.cards).length) return false;
  return aKeys.every((key) => {
    const p = a.cards[key];
    const q = b.cards[key];
    return q && p.x === q.x && p.y === q.y && p.w === q.w && p.h === q.h;
  });
}

/**
 * Unified functional pattern menu (`Explore · Develop · Decide · Verify`), opened from a "+"
 * in the flow or "+ Add step". Leads with a compact horizontal `Suggested next` pill strip
 * driven by what the preceding step produces, avoiding duplicate full rows.
 */
export function StepTypeMenu({
  afterStep,
  onPick,
  onClose,
}: {
  /** The step directly preceding this insert point, used for artifact-driven suggestions. */
  afterStep?: WorkflowStep;
  onPick: (itemId: RailItemId) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = ref.current;
    node?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    const scroller = node?.closest<HTMLElement>('.flow-scroll');
    if (node && scroller && getComputedStyle(node.parentElement ?? node).position !== 'fixed') {
      const overflow =
        node.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
      if (overflow > 0) scroller.scrollTop += overflow + 12;
    }
    const onPointerDown = (event: MouseEvent) => {
      if (node && !node.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [onClose]);

  const suggested = useMemo(() => suggestedRailItemsFor(afterStep), [afterStep]);

  return (
    <div
      ref={ref}
      className="step-menu"
      role="dialog"
      aria-label="Add a step"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {suggested.length > 0 && (
        <>
          <div className="step-menu-title">Suggested next</div>
          <div className="step-menu-suggested" role="group" aria-label="Suggested next">
            {suggested.map((item) => (
              <button
                key={`suggested:${item.id}`}
                type="button"
                className="step-menu-pill"
                data-role={item.role}
                data-suggested={item.id}
                onClick={() => onPick(item.id)}
              >
                <TopologyIcon kind={item.icon} size={14} />
                <span>{item.name}</span>
              </button>
            ))}
          </div>
          <div className="step-menu-divider" />
        </>
      )}
      {COMPONENT_ROLES.map((role, idx) => (
        <div key={role} className="step-menu-group" data-role={role}>
          {idx > 0 && <div className="step-menu-divider" />}
          <div className="step-menu-title">{COMPONENT_ROLE_LABELS[role]}</div>
          {railItemsByRole(role).map((item) => (
            <button
              key={item.id}
              type="button"
              className="step-menu-main"
              data-pattern={item.id}
              data-role={item.role}
              onClick={() => onPick(item.id)}
            >
              <span className="step-menu-sym" data-role={item.role} aria-hidden>
                <TopologyIcon kind={item.icon} size={17} />
              </span>
              <span>
                <strong>{item.name}</strong>
                <small>{item.railHelp}</small>
              </span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

export function Flow({
  system,
  selectedId = '',
  findingsByStep = {},
  alsoFindingsByStep = {},
  inputsSelected = false,
  outputSelected = false,
  heldItem = '',
  heldFromKeyboard = false,
  flash,
  onSelect,
  onSelectInputs,
  onSelectOutput,
  onShowDetails,
  onShowExample,
  onPrepend,
  onInsert,
  onInsertAfter,
  onAppend,
  onDuplicate,
  onDelete,
}: {
  system: AgentSystem;
  selectedId?: string;
  findingsByStep?: Record<string, PlatformFinding[]>;
  /** Problems on the other platforms the author checks, named under the chosen platform's. */
  alsoFindingsByStep?: Record<string, PlatformFinding[]>;
  /** True while the right panel shows the workflow's inputs. */
  inputsSelected?: boolean;
  /** True while the right panel shows the workflow's output. */
  outputSelected?: boolean;
  /**
   * A rail item picked up from the palette and waiting for a place. While one is held the
   * flow shows its slots as it does during a drag, and a click on a slot places it.
   */
  heldItem?: RailItemId | '';
  /** The item was picked up from the keyboard, so focus moves to the first slot. */
  heldFromKeyboard?: boolean;
  /** What a step (or 2-step macro) that was just added changed, marked for a moment. */
  flash?: { stepIds: string[]; edges: string[]; output: boolean };
  onSelect?: (id: string) => void;
  onSelectInputs?: () => void;
  onSelectOutput?: () => void;
  /** Opens the workflow's details, where its description is edited. */
  onShowDetails?: () => void;
  /** Opens the packaged example run walkthrough when the workflow includes one. */
  onShowExample?: () => void;
  onPrepend?: (itemId: RailItemId) => void;
  onInsert?: (itemId: RailItemId, fromId: string, toId: string) => void;
  onInsertAfter?: (itemId: RailItemId, afterId: string) => void;
  onAppend?: (itemId: RailItemId) => void;
  onDuplicate?: (id: string) => void;
  onDelete?: (id: string) => void;
}) {
  const layout = useMemo(() => flowLayout(system), [system]);
  const inputs = useMemo(() => flowInputs(system, layout), [system, layout]);
  const output = useMemo(() => flowOutput(system, layout), [system, layout]);
  const stepById = useMemo(() => new Map(system.steps.map((s) => [s.id, s])), [system.steps]);
  const outputId = useMemo(() => resolveOutputStep(system)?.id, [system]);
  const readIds = useMemo(() => {
    const ids = new Set<string>();
    for (const step of system.steps) {
      for (const ref of step.inputs) if (!ref.startsWith('$input:')) ids.add(ref);
    }
    return ids;
  }, [system.steps]);
  const markerId = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const containerRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const [geometry, setGeometry] = useState<Geometry>({ width: 0, height: 0, cards: {} });
  const [menu, setMenu] = useState<OpenMenu | undefined>();
  const [dropKey, setDropKey] = useState('');
  // Set when a held item is placed from the keyboard, so focus follows it to its new card.
  const focusPlaced = useRef(false);

  // Picked up from the keyboard: focus goes to the first slot, and Tab walks the rest in
  // flow order (they follow one another in the document).
  useEffect(() => {
    if (!heldItem || !heldFromKeyboard) return;
    containerRef.current?.querySelector<HTMLElement>('[data-slot]')?.focus();
  }, [heldItem, heldFromKeyboard]);

  useEffect(() => {
    if (!focusPlaced.current || !selectedId) return;
    focusPlaced.current = false;
    containerRef.current
      ?.querySelector<HTMLElement>(
        `.flow-card[data-step-id="${CSS.escape(selectedId)}"] .flow-card-main`,
      )
      ?.focus({ preventScroll: true });
  }, [selectedId]);

  const rowGap = 46;
  const wide = geometry.width === 0 ? true : geometry.width >= WIDE_MIN_WIDTH;
  const gutterOffset = wide ? 56 : 14;
  const laneStep = wide ? 26 : 10;
  const gutterPadding = (lanes: number) =>
    lanes > 0 ? gutterOffset + (lanes - 1) * laneStep + (wide ? 52 : 10) : wide ? 16 : 4;
  let padLeft = gutterPadding(layout.retryLanes);
  const outputLane = output && !output.direct ? 1 : 0;
  let padRight = gutterPadding(layout.skipLanes + outputLane);
  if (wide) padLeft = padRight = Math.max(padLeft, padRight);

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const origin = container.getBoundingClientRect();
    const cards: Record<string, Box> = {};
    for (const [id, node] of cardRefs.current) {
      const rect = node.getBoundingClientRect();
      cards[id] = {
        x: Math.round(rect.left - origin.left),
        y: Math.round(rect.top - origin.top),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      };
    }
    const next: Geometry = {
      width: Math.round(origin.width),
      height: Math.round(origin.height),
      cards,
    };
    setGeometry((prev) => (sameGeometry(prev, next) ? prev : next));
  }, []);

  useLayoutEffect(measure);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    if (containerRef.current) observer.observe(containerRef.current);
    for (const node of cardRefs.current.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [layout, measure]);

  const drawn = useMemo<DrawnEdge[]>(() => {
    const boxes = geometry.cards;
    const all = Object.entries(boxes)
      .filter(([id]) => id !== INPUT_NODE && id !== OUTPUT_NODE)
      .map(([, box]) => box);
    if (!all.length) return [];
    const contentLeft = Math.min(...all.map((b) => b.x));
    const contentRight = Math.max(...all.map((b) => b.x + b.w));
    const isFirstInRow = (id: string) => layout.rows[layout.rowOf[id]]?.[0] === id;
    const isLastInRow = (id: string) => layout.rows[layout.rowOf[id]]?.at(-1) === id;
    const gapReach = rowGap * 0.45;
    const result: DrawnEdge[] = [];

    for (const edge of layout.edges) {
      const s = boxes[edge.from];
      const t = boxes[edge.to];
      if (!s || !t) continue;
      const scx = s.x + s.w / 2;
      const tcx = t.x + t.w / 2;

      if (edge.kind === 'next') {
        const sy = s.y + s.h;
        const ty = t.y - 2;
        const midY = (sy + ty) / 2;
        const d =
          Math.abs(scx - tcx) < 1
            ? `M ${scx} ${sy} L ${tcx} ${ty}`
            : `M ${scx} ${sy} C ${scx} ${midY}, ${tcx} ${midY}, ${tcx} ${ty}`;
        result.push({ edge, d, mid: [(scx + tcx) / 2, midY] });
        continue;
      }

      if (edge.kind === 'skip') {
        const gx = contentRight + gutterOffset + edge.lane * laneStep;
        const points: Point[] = [];
        if (isLastInRow(edge.from)) {
          const y = s.y + s.h * 0.62;
          points.push([s.x + s.w, y], [gx, y]);
        } else {
          const y = s.y + s.h + gapReach;
          points.push([scx + 18, s.y + s.h], [scx + 18, y], [gx, y]);
        }
        if (isLastInRow(edge.to)) {
          const y = t.y + t.h * 0.38;
          points.push([gx, y], [t.x + t.w + 2, y]);
        } else {
          const y = t.y - gapReach;
          points.push([gx, y], [tcx + 18, y], [tcx + 18, t.y - 2]);
        }
        const top = points.find((p) => p[0] === gx)?.[1] ?? s.y;
        const bottom = [...points].reverse().find((p) => p[0] === gx)?.[1] ?? t.y;
        result.push({ edge, d: roundedPath(points), mid: [gx, (top + bottom) / 2] });
        continue;
      }

      const gx = contentLeft - gutterOffset - edge.lane * laneStep;
      const points: Point[] = [];
      if (isFirstInRow(edge.from)) {
        const y = s.y + s.h * 0.38;
        points.push([s.x, y], [gx, y]);
      } else {
        const y = s.y - gapReach;
        points.push([scx - 18, s.y], [scx - 18, y], [gx, y]);
      }
      if (isFirstInRow(edge.to)) {
        const y = t.y + t.h * 0.62;
        points.push([gx, y], [t.x - 2, y]);
      } else {
        const y = t.y + t.h + gapReach;
        points.push([gx, y], [tcx - 18, y], [tcx - 18, t.y + t.h + 2]);
      }
      const bottom = points.find((p) => p[0] === gx)?.[1] ?? s.y;
      const top = [...points].reverse().find((p) => p[0] === gx)?.[1] ?? t.y;
      result.push({ edge, d: roundedPath(points), mid: [gx, (top + bottom) / 2] });
    }
    return result;
  }, [geometry, layout, gutterOffset, laneStep, rowGap]);

  const inputWires = useMemo(() => {
    const node = geometry.cards[INPUT_NODE];
    if (!node) return [];
    const fromX = node.x + node.w / 2;
    const fromY = node.y + node.h;
    return inputs.targets.flatMap((id) => {
      const target = geometry.cards[id];
      if (!target) return [];
      const toX = target.x + target.w / 2;
      const toY = target.y - 2;
      const midY = (fromY + toY) / 2;
      const d =
        Math.abs(fromX - toX) < 1
          ? `M ${fromX} ${fromY} L ${toX} ${toY}`
          : `M ${fromX} ${fromY} C ${fromX} ${midY}, ${toX} ${midY}, ${toX} ${toY}`;
      return [{ id, d }];
    });
  }, [geometry, inputs.targets]);

  const outputWire = useMemo(() => {
    const node = geometry.cards[OUTPUT_NODE];
    const source = output ? geometry.cards[output.from] : undefined;
    if (!output || !node || !source) return '';
    const fromX = source.x + source.w / 2;
    const toX = node.x + node.w / 2;
    if (output.direct) {
      const fromY = source.y + source.h;
      const toY = node.y - 2;
      const midY = (fromY + toY) / 2;
      return Math.abs(fromX - toX) < 1
        ? `M ${fromX} ${fromY} L ${toX} ${toY}`
        : `M ${fromX} ${fromY} C ${fromX} ${midY}, ${toX} ${midY}, ${toX} ${toY}`;
    }
    const steps = Object.entries(geometry.cards)
      .filter(([id]) => id !== INPUT_NODE && id !== OUTPUT_NODE)
      .map(([, box]) => box);
    const contentRight = Math.max(...steps.map((b) => b.x + b.w));
    const gx = contentRight + gutterOffset + layout.skipLanes * laneStep;
    const points: Point[] = [];
    if (layout.rows[layout.rowOf[output.from]]?.at(-1) === output.from) {
      const y = source.y + source.h * 0.62;
      points.push([source.x + source.w, y], [gx, y]);
    } else {
      const y = source.y + source.h + rowGap * 0.45;
      points.push([fromX + 18, source.y + source.h], [fromX + 18, y], [gx, y]);
    }
    const toY = node.y + node.h / 2;
    points.push([gx, toY], [node.x + node.w + 2, toY]);
    return roundedPath(points);
  }, [geometry, output, layout, gutterOffset, laneStep, rowGap]);

  const place = (target: InsertTarget, itemId: RailItemId) => {
    if (target === 'start') onPrepend?.(itemId);
    else if (target === 'end') onAppend?.(itemId);
    else if ('afterId' in target) onInsertAfter?.(itemId, target.afterId);
    else onInsert?.(itemId, target.fromId, target.toId);
  };

  const pick = (itemId: RailItemId) => {
    const target = menu?.target;
    setMenu(undefined);
    if (target) place(target, itemId);
  };

  /**
   * A click on a slot. With a component held it places it there; otherwise it opens
   * the pattern menu for that slot, when the slot has one.
   */
  const slotClick = (target: InsertTarget, viaKeyboard: boolean, openMenu?: () => void): void => {
    if (!heldItem) {
      openMenu?.();
      return;
    }
    focusPlaced.current = viaKeyboard;
    place(target, heldItem);
  };

  const menuAfterStep: WorkflowStep | undefined = useMemo(() => {
    if (!menu) return undefined;
    const target = menu.target;
    if (target === 'start') return undefined;
    if (target === 'end') return resolveOutputStep(system);
    if ('afterId' in target) return stepById.get(target.afterId);
    return stepById.get(target.fromId);
  }, [menu, system, stepById]);

  const dropSlot = (key: string, target: InsertTarget) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!event.dataTransfer.types.includes(STEP_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      if (dropKey !== key) setDropKey(key);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setDropKey((current) => (current === key ? '' : current));
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const itemId = resolveRailItemId(event.dataTransfer.getData(STEP_DRAG_TYPE));
      setDropKey('');
      delete document.body.dataset.dragStep;
      if (!itemId) return;
      event.preventDefault();
      place(target, itemId);
    },
  });

  const startDrop = useMemo(() => {
    const inputBox = geometry.cards[INPUT_NODE];
    const firstRowBoxes = (layout.rows[0] ?? [])
      .map((id) => geometry.cards[id])
      .filter((b): b is Box => Boolean(b));
    if (!inputBox || firstRowBoxes.length === 0) return undefined;
    const minX = Math.min(...firstRowBoxes.map((b) => b.x));
    const maxX = Math.max(...firstRowBoxes.map((b) => b.x + b.w));
    const topY = Math.min(...firstRowBoxes.map((b) => b.y));
    return {
      x: (minX + maxX) / 2,
      y: (inputBox.y + inputBox.h + topY) / 2,
      w: Math.min(280, Math.max(160, maxX - minX - 16)),
    };
  }, [geometry, layout.rows]);

  const endDrop = useMemo(() => {
    const outputBox = geometry.cards[OUTPUT_NODE];
    const lastRowBoxes = (layout.rows.at(-1) ?? [])
      .map((id) => geometry.cards[id])
      .filter((b): b is Box => Boolean(b));
    if (!outputBox || lastRowBoxes.length === 0) return undefined;
    const minX = Math.min(...lastRowBoxes.map((b) => b.x));
    const maxX = Math.max(...lastRowBoxes.map((b) => b.x + b.w));
    const bottomY = Math.max(...lastRowBoxes.map((b) => b.y + b.h));
    return {
      x: (minX + maxX) / 2,
      y: (bottomY + outputBox.y) / 2,
      w: Math.min(280, Math.max(160, maxX - minX - 16)),
    };
  }, [geometry, layout.rows]);

  const menuWidth = Math.min(312, Math.max(248, geometry.width - 16));
  const menuStyle = menu
    ? {
        width: menuWidth,
        left: Math.max(8, Math.min(menu.x - menuWidth / 2, geometry.width - menuWidth - 8)),
        top: menu.y,
      }
    : undefined;

  const calls = useMemo(() => estimateCalls(system), [system]);
  const hasDescription = Boolean(system.description.trim());
  const hasExample = Boolean(onShowExample && hasExampleRun(system));
  const showBrief = hasDescription || system.steps.length > 0 || hasExample;
  const runsLabel =
    calls.baseCalls === 0 && calls.maxCallsWithRetries === 0
      ? '0 agent runs'
      : calls.maxCallsWithRetries > calls.baseCalls
        ? `${calls.baseCalls}–${calls.maxCallsWithRetries} agent runs`
        : `${calls.baseCalls} ${calls.baseCalls === 1 ? 'agent run' : 'agent runs'}`;

  return (
    <div
      ref={containerRef}
      className={'flow flow-edit' + (wide ? ' flow-wide' : '') + (heldItem ? ' is-placing' : '')}
      style={{ paddingLeft: padLeft, paddingRight: padRight }}
    >
      {showBrief && (
        <section
          className={'flow-brief' + (!hasDescription && !hasExample ? ' is-compact' : '')}
          aria-label="Workflow overview"
        >
          {hasDescription && (
            <button
              type="button"
              className="flow-about"
              title="Edit the description in Workflow details"
              onClick={() => onShowDetails?.()}
            >
              <span className="flow-about-text">{system.description}</span>
              <span className="flow-about-edit" aria-hidden="true">
                <PencilIcon size={13} />
              </span>
            </button>
          )}
          <div className="flow-brief-bar">
            <div className="flow-brief-meta">
              {system.steps.length > 0 && (
                <>
                  <span className="flow-brief-stat">
                    {system.steps.length} {system.steps.length === 1 ? 'step' : 'steps'}
                  </span>
                  <span className="flow-brief-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="flow-brief-stat">
                    <AgentIcon size={13} />
                    <span>{runsLabel}</span>
                  </span>
                </>
              )}
              {!hasDescription && onShowDetails && (
                <>
                  {system.steps.length > 0 && (
                    <span className="flow-brief-sep" aria-hidden="true">
                      ·
                    </span>
                  )}
                  <button
                    type="button"
                    className="flow-brief-add-desc"
                    onClick={() => onShowDetails()}
                  >
                    + Add description
                  </button>
                </>
              )}
            </div>
            {hasExample && (
              <div className="flow-brief-actions">
                <button type="button" className="small flow-example-btn" onClick={onShowExample}>
                  <ExampleIcon size={13} />
                  <span>See example output</span>
                </button>
              </div>
            )}
          </div>
        </section>
      )}
      <svg className="flow-wires" width={geometry.width} height={geometry.height} aria-hidden>
        <defs>
          {[
            ['slate', SLATE_WIRE],
            ['green', GREEN],
            ['orange', ORANGE],
          ].map(([name, color]) => (
            <marker
              key={name}
              id={`${markerId}-${name}`}
              markerUnits="userSpaceOnUse"
              markerWidth="8"
              markerHeight="8"
              refX="7.2"
              refY="4"
              orient="auto"
            >
              <path d="M 0 0.5 L 8 4 L 0 7.5 z" fill={color} />
            </marker>
          ))}
        </defs>
        {inputWires.map((wire) => (
          <path
            key={`input:${wire.id}`}
            d={wire.d}
            className="flow-wire flow-wire-input"
            markerEnd={`url(#${markerId}-slate)`}
          />
        ))}
        {outputWire && (
          <path
            d={outputWire}
            className={'flow-wire flow-wire-output' + (flash?.output ? ' flash' : '')}
            markerEnd={`url(#${markerId}-${flash?.output ? 'green' : 'slate'})`}
          />
        )}
        {drawn.map(({ edge, d }) => {
          const isFlash = Boolean(flash?.edges.includes(edge.id));
          const arrow = edge.kind === 'retry' ? 'orange' : isFlash ? 'green' : 'slate';
          return (
            <path
              key={edge.id}
              d={d}
              className={`flow-wire flow-wire-${edge.kind}` + (isFlash ? ' flash' : '')}
              markerEnd={`url(#${markerId}-${arrow})`}
            />
          );
        })}
      </svg>

      <div className="flow-rows" style={{ gap: rowGap }}>
        <div className="flow-row">
          <div
            ref={(node) => {
              if (node) cardRefs.current.set(INPUT_NODE, node);
              else cardRefs.current.delete(INPUT_NODE);
            }}
            className={'flow-input' + (inputsSelected ? ' selected' : '')}
          >
            <button
              type="button"
              className="flow-input-main"
              aria-pressed={inputsSelected}
              onClick={() => onSelectInputs?.()}
            >
              <span className="flow-input-label">
                {inputs.lines.length === 1 ? 'Input' : 'Inputs'}
              </span>
              <span className="flow-input-lines">
                {inputs.lines.map((line) => (
                  <span key={line.id} className="flow-input-line">
                    {line.name}
                    {line.shared ? (
                      <span className="flow-input-note"> · given to every step</span>
                    ) : isCheckerOnlyInput(system, line.id) ? (
                      <span className="flow-input-note"> · supplied to checker</span>
                    ) : null}
                  </span>
                ))}
              </span>
            </button>
          </div>
        </div>
        {layout.rows.map((row, rowIndex) => (
          <div key={rowIndex} className="flow-row">
            {row.map((id) => {
              const step = stepById.get(id);
              if (!step) return null;
              const comp = resolveComponent(step);
              const findings = findingsByStep[id] ?? [];
              const finding = topFinding(findings);
              const alsoNote = alsoStepNote(alsoFindingsByStep[id] ?? []);
              const selected = selectedId === id;
              const patternMeta = stepPatternSummary(step);
              const iconKind = stepIconKind(step);
              const extraChips = inputs.chips[id] ?? [];
              return (
                <div
                  key={id}
                  ref={(node) => {
                    if (node) cardRefs.current.set(id, node);
                    else cardRefs.current.delete(id);
                  }}
                  className={
                    'flow-card' +
                    (step.kind === 'check' ? ' kind-check' : '') +
                    (selected ? ' selected' : '') +
                    (flash?.stepIds.includes(id) ? ' flash' : '') +
                    (dropKey === `after:${id}` ? ' drop-after' : '')
                  }
                  data-step-id={id}
                  data-role={comp.role}
                  {...dropSlot(`after:${id}`, { afterId: id })}
                >
                  <button
                    type="button"
                    className="flow-card-main"
                    aria-pressed={selected}
                    onClick={() => onSelect?.(id)}
                  >
                    <span className="flow-card-pattern">
                      <span className="flow-pattern-head">
                        <span className="flow-sym" data-icon={iconKind} aria-hidden="true">
                          <TopologyIcon kind={iconKind} size={22} />
                        </span>
                        <span className="flow-step-num" aria-label={`Step ${layout.numberOf[id]}`}>
                          {layout.numberOf[id]}
                        </span>
                      </span>
                      <span className="flow-pattern-name">{comp.name}</span>
                      <span className="flow-pattern-specs">
                        <span className="flow-agent-badge" title={patternMeta.actorTitle}>
                          {patternMeta.actorKind === 'human' ? (
                            <PersonIcon size={12} />
                          ) : (
                            <AgentIcon size={12} />
                          )}
                          <span>{patternMeta.actorCount}</span>
                        </span>
                        {patternMeta.config && (
                          <span className="flow-pattern-config">{patternMeta.config}</span>
                        )}
                      </span>
                    </span>

                    <span className="flow-card-body">
                      <span className="flow-card-top">
                        <span className="flow-name">{step.name}</span>
                        {outputId === id && <span className="flow-out">Final output</span>}
                      </span>
                      <span className="flow-task">
                        {step.kind === 'check' ? step.criterion || step.task || '' : step.task}
                      </span>
                      {extraChips.length > 0 && (
                        <span className="flow-chips">
                          {extraChips.map((name) => (
                            <span key={name} className="flow-chip">
                              + {name}
                            </span>
                          ))}
                        </span>
                      )}
                      {outputId !== id && !readIds.has(id) && (
                        <span className="flow-unread">Nothing reads this step’s output yet</span>
                      )}
                      {finding && (
                        <span className={`flow-finding sev-${finding.severity}`}>
                          {finding.short}
                          {findings.length > 1 ? ` (+${findings.length - 1} more)` : ''}
                        </span>
                      )}
                      {alsoNote && (
                        <span className={`flow-finding flow-finding-also sev-${alsoNote.severity}`}>
                          {alsoNote.text}
                        </span>
                      )}
                    </span>
                  </button>
                  {selected && (
                    <div className="flow-card-actions">
                      <button
                        type="button"
                        className="small flow-action-btn"
                        onClick={() => onDuplicate?.(id)}
                      >
                        <CopyIcon size={12} />
                        <span>Duplicate</span>
                      </button>
                      <button
                        type="button"
                        className="small danger flow-action-btn"
                        onClick={() => onDelete?.(id)}
                      >
                        <TrashIcon size={12} />
                        <span>Delete</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {startDrop && (
        <button
          type="button"
          className={'flow-drop-pill flow-drop-start' + (dropKey === 'start' ? ' drop-over' : '')}
          data-drop-slot="start"
          data-slot=""
          aria-label="Insert a step at the start"
          style={{ left: startDrop.x, top: startDrop.y, width: startDrop.w }}
          {...dropSlot('start', 'start')}
          onClick={(event) => slotClick('start', event.detail === 0)}
        >
          + {heldItem ? 'Place' : 'Drop'} here as first step
        </button>
      )}

      {drawn.map(({ edge, mid }) => {
        if (edge.kind === 'next') {
          const dropW = Math.min(
            260,
            Math.max(110, Math.round((geometry.cards[edge.to]?.w ?? 260) - 20)),
          );
          return (
            <div key={edge.id} className="flow-edge-zone" style={{ left: mid[0], top: mid[1] }}>
              {edge.label && (
                <span
                  className={
                    'flow-label flow-label-next' + (flash?.edges.includes(edge.id) ? ' flash' : '')
                  }
                >
                  {edge.label}
                </span>
              )}
              <button
                type="button"
                className={'flow-insert' + (dropKey === edge.id ? ' drop-over' : '')}
                data-slot=""
                {...dropSlot(edge.id, { fromId: edge.from, toId: edge.to })}
                style={{ '--drop-w': `${dropW}px` } as CSSProperties}
                aria-label={`Insert a step between ${stepById.get(edge.from)?.name} and ${stepById.get(edge.to)?.name}`}
                title={heldItem ? 'Place the step here' : 'Insert a step here'}
                onClick={(event) =>
                  slotClick({ fromId: edge.from, toId: edge.to }, event.detail === 0, () =>
                    setMenu({
                      target: { fromId: edge.from, toId: edge.to },
                      x: mid[0],
                      y: mid[1] + 18,
                    }),
                  )
                }
              >
                +
              </button>
            </div>
          );
        }
        if (!wide || !edge.label) return null;
        return (
          <span
            key={edge.id}
            className={
              'flow-label flow-label-gutter' +
              (edge.kind === 'retry' ? ' retry' : '') +
              (flash?.edges.includes(edge.id) ? ' flash' : '')
            }
            style={{ left: mid[0], top: mid[1] }}
          >
            {edge.label}
          </span>
        );
      })}

      {endDrop && (
        <button
          type="button"
          className={'flow-drop-pill flow-drop-end' + (dropKey === 'end' ? ' drop-over' : '')}
          data-drop-slot="end"
          data-slot=""
          aria-label="Add a step at the end"
          style={{ left: endDrop.x, top: endDrop.y, width: endDrop.w }}
          {...dropSlot('end', 'end')}
          onClick={(event) => slotClick('end', event.detail === 0)}
        >
          + {heldItem ? 'Place' : 'Drop'} here as last step
        </button>
      )}

      <div
        className={
          'flow-end' +
          (system.steps.length === 0 ? ' is-empty' : '') +
          (dropKey === 'end' ? ' drop-over' : '')
        }
        {...dropSlot('end', 'end')}
      >
        <button
          type="button"
          className="flow-add"
          onClick={(event) => {
            const origin = containerRef.current?.getBoundingClientRect();
            const rect = event.currentTarget.getBoundingClientRect();
            if (!origin) return;
            setMenu({
              target: 'end',
              x: rect.left - origin.left + rect.width / 2,
              y: rect.bottom - origin.top + 6,
            });
          }}
        >
          + Add step
        </button>
        {system.steps.length === 0 && (
          <p className="flow-empty-hint muted">
            Add your first step<span className="with-rail"> from the left</span>.
          </p>
        )}
      </div>

      {output && (
        <div className="flow-output-row">
          <div
            ref={(node) => {
              if (node) cardRefs.current.set(OUTPUT_NODE, node);
              else cardRefs.current.delete(OUTPUT_NODE);
            }}
            className={
              'flow-output' + (outputSelected ? ' selected' : '') + (flash?.output ? ' flash' : '')
            }
          >
            <button
              type="button"
              className="flow-output-main"
              aria-pressed={outputSelected}
              onClick={() => onSelectOutput?.()}
            >
              <span className="flow-input-label">Output</span>
              <span className="flow-output-name">{output.name}</span>
            </button>
          </div>
        </div>
      )}

      {menu && menuStyle && (
        <div className="step-menu-anchor" style={menuStyle}>
          <StepTypeMenu
            afterStep={menuAfterStep}
            onPick={pick}
            onClose={() => setMenu(undefined)}
          />
        </div>
      )}
    </div>
  );
}
