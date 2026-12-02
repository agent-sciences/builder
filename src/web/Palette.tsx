import { useState, type FocusEvent, type MouseEvent } from 'react';
import {
  COMPONENT_ROLES,
  COMPONENT_ROLE_LABELS,
  railItemsByRole,
  type RailItemId,
} from '../core/components.ts';
import { STEP_DRAG_TYPE } from './Flow.tsx';
import { GripIcon, TopologyIcon } from './icons.tsx';

/**
 * The unified 10-entry organizational rail (`Explore · Develop · Converge · Verify`), always in
 * view beside the flow. Every entry maps cleanly to the 7-primitive schemaVersion 3 kernel.
 *
 * A click picks a component up: the row stays marked, the flow reveals placement slots, and a
 * click on a slot places it. Dragging a row onto a slot does the same in one gesture. On a
 * blank workflow, a single click places the component immediately.
 */
export function Palette({
  held = '',
  onPick,
  onDragStart,
  disabled = false,
  isEmpty = false,
}: {
  /** The rail item currently picked up and waiting for a slot, if any. */
  held?: RailItemId | '';
  /** A row was clicked, or activated from the keyboard (`viaKeyboard`). */
  onPick: (itemId: RailItemId, viaKeyboard: boolean) => void;
  /** A row is being dragged instead, which replaces anything that was picked up. */
  onDragStart?: () => void;
  /** Set when there is no workflow on screen to add a step to. */
  disabled?: boolean;
  /** True when the current workflow has no steps yet (a single click adds immediately). */
  isEmpty?: boolean;
}) {
  const [tipPos, setTipPos] = useState<{ id: string; top: number; left: number } | null>(null);

  const showTip = (id: string, target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    const maxTop = typeof window !== 'undefined' ? window.innerHeight - 130 : rect.top;
    setTipPos({
      id,
      top: Math.max(8, Math.min(rect.top - 2, maxTop)),
      left: rect.right + 10,
    });
  };

  const clearTip = (id: string) => setTipPos((current) => (current?.id === id ? null : current));

  return (
    <nav
      className={'palette' + (held ? ' is-holding' : '')}
      aria-labelledby="palette-title"
      inert={disabled}
      onScroll={() => setTipPos(null)}
    >
      <div className="palette-head">
        <h2 id="palette-title" className="palette-title">
          Add a step
        </h2>
        <span className="palette-hint">Click or drag</span>
      </div>
      {COMPONENT_ROLES.map((role) => {
        const items = railItemsByRole(role);
        return (
          <div key={role} className="palette-group" data-role={role}>
            <div className="palette-group-title">{COMPONENT_ROLE_LABELS[role]}</div>
            {items.map((item) => {
              const helpId = `palette-help-${item.id}`;
              const tipId = `palette-tip-${item.id}`;
              const isHeld = held === item.id;
              return (
                <div
                  key={item.id}
                  className="palette-item"
                  onMouseEnter={(e: MouseEvent<HTMLDivElement>) =>
                    showTip(item.id, e.currentTarget)
                  }
                  onMouseLeave={() => clearTip(item.id)}
                  onFocus={(e: FocusEvent<HTMLDivElement>) => showTip(item.id, e.currentTarget)}
                  onBlur={() => clearTip(item.id)}
                >
                  <button
                    type="button"
                    className={'palette-btn' + (isHeld ? ' held' : '')}
                    draggable
                    data-pattern={item.id}
                    data-kind={item.kind}
                    data-role={item.role}
                    aria-label={item.name}
                    aria-pressed={isHeld}
                    aria-describedby={`${helpId} ${tipId}`}
                    // A click made from the keyboard reports no pointer detail.
                    onClick={(event) => onPick(item.id, event.detail === 0)}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(STEP_DRAG_TYPE, item.id);
                      event.dataTransfer.effectAllowed = 'copy';
                      // Lets the flow reveal wide drop zones while a component is in the air.
                      document.body.dataset.dragStep = item.id;
                      setTipPos(null);
                      onDragStart?.();
                    }}
                    onDragEnd={() => {
                      delete document.body.dataset.dragStep;
                    }}
                  >
                    <span className="step-menu-sym" data-role={item.role} aria-hidden>
                      <TopologyIcon kind={item.icon} size={17} />
                    </span>
                    <span className="palette-text">
                      <strong className="palette-name">{item.name}</strong>
                      <small id={helpId} className="palette-help">
                        {item.railHelp}
                      </small>
                    </span>
                    <span className="palette-grip" aria-hidden>
                      <GripIcon size={12} />
                    </span>
                  </button>
                  <div
                    id={tipId}
                    role="tooltip"
                    className="palette-tip"
                    style={
                      tipPos?.id === item.id
                        ? { position: 'fixed', top: tipPos.top, left: tipPos.left }
                        : undefined
                    }
                  >
                    {item.useWhen}{' '}
                    <span className="palette-tip-action">
                      {isEmpty
                        ? 'Click to add as first step.'
                        : 'Click to pick up, or drag into the flow.'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
    </nav>
  );
}
