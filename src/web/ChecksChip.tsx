import { useEffect, useRef } from 'react';
import type { AgentSystem } from '../core/schema.ts';
import { analyzeGraph } from '../core/graph.ts';
import {
  PLACEHOLDER_WORDING,
  PLATFORM_ORDER,
  PLATFORMS,
  type PlatformId,
} from '../core/platforms.ts';
import type {
  AlsoPlatformDiagnostics,
  Diagnostic,
  DiagnosticsResult,
} from '../core/diagnostics.ts';
import { BlockedIcon, CheckIcon, ChevronDownIcon, CloseIcon, WarningIcon } from './icons.tsx';
import { agentRunsExplanation, agentRunsLabel, plural } from './text.ts';

export type ChecksSeverity = 'idle' | 'hard' | 'warning' | 'ok';

/** What the chip adds when a platform the author also checks has problems. */
export type AlsoNote = { severity: 'hard' | 'warning'; text: string };

/**
 * `text` is what the chip says. `full` adds the platform, for the title menu on a phone, where
 * the chip and the platform choice beside it are not on screen.
 */
export type ChecksState = { severity: ChecksSeverity; text: string; full: string; also?: AlsoNote };

const isProblem = (d: Diagnostic) => d.severity !== 'info';

/**
 * The heading over the other platforms. It is read as a sentence with each box under it, so it
 * says what ticking one does: the problems that platform would have are listed too.
 */
const ALSO_CHECK_HEADING = 'Also show problems on';

/**
 * One short phrase for the problems on the other platforms an author checks, so they are in
 * view without opening the panel. Undefined when those platforms are clean.
 */
export function alsoChecksNote(also: AlsoPlatformDiagnostics[]): AlsoNote | undefined {
  const failing = also
    .map((check) => ({ check, problems: check.diagnostics.filter(isProblem) }))
    .filter((entry) => entry.problems.length > 0);
  if (failing.length === 0) return undefined;
  const total = failing.reduce((sum, entry) => sum + entry.problems.length, 0);
  const where =
    failing.length === 1
      ? PLATFORMS[failing[0].check.platformId].shortName
      : `${failing.length} other platforms`;
  return {
    severity: failing.some((entry) => entry.problems.some((d) => d.severity === 'error'))
      ? 'hard'
      : 'warning',
    text: `${plural(total, 'problem')} on ${where}`,
  };
}

/**
 * What the chip says: whether the workflow will run on the platform chosen in the control
 * beside it. The chip is a status and nothing else, so it does not repeat the platform's name
 * unless the sentence needs it. Problems that stop the workflow come first. Problems on the
 * other platforms an author checks ride along as a second phrase and never change the first:
 * the chip still answers "will it run where I said I would run it?".
 */
export function checksState(system: AgentSystem, diagnostics: DiagnosticsResult): ChecksState {
  const name = PLATFORMS[diagnostics.primaryPlatform].shortName;
  // Not "Add a step": on a chip with a caret that reads as a menu of steps to add.
  if (system.steps.length === 0) return { severity: 'idle', text: 'Not ready', full: 'Not ready' };
  if (diagnostics.validationErrors.length > 0) {
    const text = `${plural(diagnostics.validationErrors.length, 'problem')} to fix`;
    return { severity: 'hard', text, full: text };
  }
  const note = alsoChecksNote(diagnostics.also);
  if (diagnostics.errors.length > 0) {
    const text = `Won’t run on ${name}`;
    return { severity: 'hard', text, full: text, also: note };
  }
  if (diagnostics.warnings.length > 0) {
    // When every warning is a step still to be written, the chip says that, since it is the
    // author's to fix here and not a property of the platform.
    const unwritten = diagnostics.warnings.filter((d) => d.code === PLACEHOLDER_WORDING).length;
    const text =
      unwritten === diagnostics.warnings.length
        ? `${plural(unwritten, 'step')} ${unwritten === 1 ? 'needs' : 'need'} configuration`
        : plural(diagnostics.warnings.length, 'warning');
    return { severity: 'warning', text, full: `${text} · ${name}`, also: note };
  }
  return { severity: 'ok', text: 'Ready', full: `Ready · ${name}`, also: note };
}

/**
 * One line for a step's card about the other platforms an author checks: where the step
 * will not run, or failing that where it draws a warning. The panel has the reasons.
 */
export function alsoStepNote(diagnostics: Diagnostic[]): AlsoNote | undefined {
  const names = (severity: 'error' | 'warning') => [
    ...new Set(
      diagnostics
        .filter((d) => d.severity === severity && d.platformId)
        .map((d) => PLATFORMS[d.platformId!].shortName),
    ),
  ];
  const blocked = names('error');
  if (blocked.length > 0) return { severity: 'hard', text: `Won’t run on ${listOf(blocked)}` };
  const warned = names('warning');
  if (warned.length > 0) return { severity: 'warning', text: `Warning on ${listOf(warned)}` };
  return undefined;
}

function listOf(names: string[]): string {
  if (names.length <= 2) return names.join(' or ');
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}

export function ChecksIcon({ severity }: { severity: ChecksSeverity }) {
  if (severity === 'ok') return <CheckIcon size={14} />;
  if (severity === 'warning') return <WarningIcon size={14} />;
  if (severity === 'hard') return <BlockedIcon size={14} />;
  return null;
}

function warnItemClass(severity: Diagnostic['severity']): string {
  if (severity === 'error') return 'warn-item sev-hard';
  if (severity === 'warning') return 'warn-item sev-warning';
  return 'warn-item sev-info';
}

function DiagnosticList({
  system,
  diagnostics,
  onSelectStep,
  onSelectInputs,
  onSelectOutput,
  onShowDetails,
}: {
  system: AgentSystem;
  diagnostics: Diagnostic[];
  onSelectStep: (id: string) => void;
  onSelectInputs?: () => void;
  onSelectOutput?: () => void;
  onShowDetails?: () => void;
}) {
  const graph = analyzeGraph(system);

  return (
    <ul className="warn-list">
      {diagnostics.map((d, index) => {
        if (d.scope.kind === 'step') {
          const stepId = d.scope.stepId;
          const step = graph.stepById.get(stepId);
          const num = graph.numberOf[stepId];
          return (
            <li key={`${d.code}-${stepId}-${index}`} className={warnItemClass(d.severity)}>
              {step ? (
                <button type="button" className="link-btn" onClick={() => onSelectStep(step.id)}>
                  {step.name.trim() || `Step ${num}`}
                </button>
              ) : (
                <span className="warn-scope">
                  {d.source === 'validation' ? 'Fix before running' : 'Whole workflow'}
                </span>
              )}
              <span>{d.message}</span>
            </li>
          );
        }

        if (d.scope.kind === 'input') {
          const inputId = d.scope.inputId;
          const inp = system.inputs.find((i) => i.id === inputId);
          return (
            <li key={`${d.code}-${inputId}-${index}`} className={warnItemClass(d.severity)}>
              {onSelectInputs ? (
                <button type="button" className="link-btn" onClick={onSelectInputs}>
                  {inp?.name.trim() || 'Workflow input'}
                </button>
              ) : (
                <span className="warn-scope">Workflow input</span>
              )}
              <span>{d.message}</span>
            </li>
          );
        }

        const systemAction =
          d.code === 'blank-output-name' || d.code === 'unknown-output-step'
            ? onSelectOutput
            : d.code === 'blank-workflow-name'
              ? onShowDetails
              : undefined;

        return (
          <li key={`${d.code}-system-${index}`} className={warnItemClass(d.severity)}>
            {systemAction ? (
              <button type="button" className="link-btn" onClick={systemAction}>
                {d.code === 'blank-output-name' || d.code === 'unknown-output-step'
                  ? 'Workflow output'
                  : 'Workflow details'}
              </button>
            ) : (
              <span className="warn-scope">
                {d.source === 'validation' ? 'Fix before running' : 'Whole workflow'}
              </span>
            )}
            <span>{d.message}</span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The platform choice and its checks. In the top bar, a labelled select says where the workflow
 * will run and the chip beside it states whether it is ready there. The chip's panel holds every
 * validation/author/platform diagnostic (with clickable jump links to the relevant step or
 * input), the estimate of agent runs, and other platforms to check. On a phone neither control
 * is in the bar, so the panel, opened from the title menu, carries the platform choice itself.
 */
export function ChecksChip({
  system,
  platform,
  onPlatformChange,
  state,
  diagnostics,
  alsoCheck,
  onAlsoCheckChange,
  open,
  onOpenChange,
  onSelectStep,
  onSelectInputs,
  onSelectOutput,
  onShowDetails,
}: {
  system: AgentSystem;
  platform: PlatformId;
  onPlatformChange: (next: PlatformId) => void;
  state: ChecksState;
  diagnostics: DiagnosticsResult;
  /** Other platforms the author asked to check. */
  alsoCheck: PlatformId[];
  onAlsoCheckChange: (next: PlatformId[]) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectStep: (id: string) => void;
  onSelectInputs?: () => void;
  onSelectOutput?: () => void;
  onShowDetails?: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  const validationErrors = diagnostics.validationErrors;
  const nonValidationProblems = diagnostics.primary.filter(
    (d) => d.source !== 'validation' && isProblem(d),
  );
  const notes = diagnostics.infos;
  const name = PLATFORMS[platform].shortName;

  useEffect(() => {
    if (!open) return;
    const node = panelRef.current;
    // The panel's own platform choice is on screen only on a phone; elsewhere the panel takes
    // focus itself, so Escape and Tab start from it.
    const select = node?.querySelector<HTMLElement>('select');
    if (select && select.offsetParent !== null) select.focus({ preventScroll: true });
    else node?.focus({ preventScroll: true });
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (
        node &&
        !node.contains(target) &&
        !target.closest('.checks-chip, .title-alert, .bar-platform')
      ) {
        onOpenChange(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open, onOpenChange]);

  const close = (returnFocus = false) => {
    onOpenChange(false);
    if (!returnFocus) return;
    const chip = chipRef.current;
    if (chip && chip.offsetParent !== null) {
      chip.focus();
      return;
    }
    const alertBtn = document.querySelector<HTMLElement>('.title-alert');
    if (alertBtn && alertBtn.offsetParent !== null) {
      alertBtn.focus();
      return;
    }
    document.querySelector<HTMLElement>('.title-switch')?.focus();
  };

  const platformOptions = PLATFORM_ORDER.map((id) => (
    <option key={id} value={id}>
      {PLATFORMS[id].shortName}
    </option>
  ));

  return (
    <>
      <label className="bar-platform">
        <span>Run on</span>
        <select
          value={platform}
          onChange={(event) => onPlatformChange(event.target.value as PlatformId)}
        >
          {platformOptions}
        </select>
      </label>
      <button
        ref={chipRef}
        type="button"
        className={`checks-chip status-badge sev-${state.severity}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
      >
        <ChecksIcon severity={state.severity} />
        <span className="checks-chip-text">{state.text}</span>
        {state.also && (
          <span className={`checks-chip-also sev-${state.also.severity}`} title={state.also.text}>
            {state.also.text}
          </span>
        )}
        <ChevronDownIcon size={12} />
      </button>

      {open && (
        <div
          ref={panelRef}
          className="checks-panel"
          role="dialog"
          aria-label="Platform checks"
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              close(true);
            }
          }}
        >
          <div className="section-row">
            <strong className="checks-title">Checks</strong>
            <label className="field checks-platform">
              <span>Where will you run this?</span>
              <select
                value={platform}
                onChange={(event) => onPlatformChange(event.target.value as PlatformId)}
              >
                {platformOptions}
              </select>
            </label>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close"
              onClick={() => close(true)}
            >
              <CloseIcon />
            </button>
          </div>

          {validationErrors.length > 0 && (
            <DiagnosticList
              system={system}
              diagnostics={validationErrors}
              onSelectStep={onSelectStep}
              onSelectInputs={onSelectInputs}
              onSelectOutput={onSelectOutput}
              onShowDetails={onShowDetails}
            />
          )}

          {nonValidationProblems.length > 0 ? (
            <DiagnosticList
              system={system}
              diagnostics={nonValidationProblems}
              onSelectStep={onSelectStep}
              onSelectInputs={onSelectInputs}
              onSelectOutput={onSelectOutput}
              onShowDetails={onShowDetails}
            />
          ) : (
            validationErrors.length === 0 &&
            system.steps.length > 0 && <p className="muted warn-none">No problems on {name}.</p>
          )}

          {notes.length > 0 && (
            <ul className="warn-list">
              {notes.map((note, index) => (
                <li key={`${note.code}-${index}`} className="warn-item sev-info">
                  <span>{note.message}</span>
                </li>
              ))}
            </ul>
          )}

          {system.steps.length > 0 && (
            <p className="muted checks-runs">
              <strong>{agentRunsLabel(diagnostics.calls)}.</strong>{' '}
              {agentRunsExplanation(diagnostics.calls)}
            </p>
          )}

          <div className="checks-also" role="group" aria-label={ALSO_CHECK_HEADING}>
            <div className="checks-also-title">{ALSO_CHECK_HEADING}</div>
            {PLATFORM_ORDER.filter((id) => id !== platform).map((id) => {
              const check = diagnostics.also.find((c) => c.platformId === id);
              const count = check ? check.diagnostics.filter(isProblem).length : 0;
              return (
                <div key={id} className="also-check-row">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={alsoCheck.includes(id)}
                      onChange={(event) =>
                        onAlsoCheckChange(
                          event.target.checked
                            ? [...alsoCheck, id]
                            : alsoCheck.filter((p) => p !== id),
                        )
                      }
                    />
                    <span>{PLATFORMS[id].shortName}</span>
                  </label>
                  {check && (
                    <span
                      className={'also-check-status' + (count > 0 ? ' has-problems' : ' muted')}
                    >
                      {count > 0 ? plural(count, 'problem') : 'No problems'}
                    </span>
                  )}
                </div>
              );
            })}
          </div>

          {diagnostics.also
            .filter((check) => check.diagnostics.some(isProblem))
            .map((check) => (
              <div key={check.platformId} className="warn-also">
                <div className="warn-heading">On {PLATFORMS[check.platformId].shortName}</div>
                <DiagnosticList
                  system={system}
                  diagnostics={check.diagnostics.filter(isProblem)}
                  onSelectStep={onSelectStep}
                  onSelectInputs={onSelectInputs}
                  onSelectOutput={onSelectOutput}
                  onShowDetails={onShowDetails}
                />
              </div>
            ))}
        </div>
      )}
    </>
  );
}
