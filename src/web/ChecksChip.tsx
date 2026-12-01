import { useEffect, useRef } from 'react';
import type { AgentSystem, ValidationIssue } from '../core/schema.ts';
import {
  PLACEHOLDER_WORDING,
  PLATFORM_ORDER,
  PLATFORMS,
  type CallEstimate,
  type PlatformFinding,
  type PlatformId,
} from '../core/platforms.ts';
import { BlockedIcon, CheckIcon, ChevronDownIcon, CloseIcon, WarningIcon } from './icons.tsx';
import { agentRunsExplanation, agentRunsLabel, plural } from './text.ts';

export type PlatformCheck = { platformId: PlatformId; findings: PlatformFinding[] };

export type ChecksSeverity = 'idle' | 'hard' | 'warning' | 'ok';

/** What the chip adds when a platform the author also checks has problems. */
export type AlsoNote = { severity: 'hard' | 'warning'; text: string };

export type ChecksState = { severity: ChecksSeverity; text: string; also?: AlsoNote };

const isProblem = (finding: PlatformFinding) => finding.severity !== 'info';

/**
 * One short phrase for the problems on the other platforms an author checks, so they are in
 * view without opening the panel. Undefined when those platforms are clean.
 */
export function alsoChecksNote(also: PlatformCheck[]): AlsoNote | undefined {
  const failing = also
    .map((check) => ({ check, problems: check.findings.filter(isProblem) }))
    .filter((entry) => entry.problems.length > 0);
  if (failing.length === 0) return undefined;
  const total = failing.reduce((sum, entry) => sum + entry.problems.length, 0);
  const where =
    failing.length === 1
      ? PLATFORMS[failing[0].check.platformId].shortName
      : `${failing.length} other platforms`;
  return {
    severity: failing.some((entry) => entry.problems.some((f) => f.severity === 'hard'))
      ? 'hard'
      : 'warning',
    text: `${plural(total, 'problem')} on ${where}`,
  };
}

/**
 * What the chip says. Problems that stop the workflow come first; otherwise it names the
 * platform the user chose, so the choice is in view the whole time they build. Problems on
 * the other platforms an author checks ride along as a second phrase and never change the
 * first: the chip still answers "will it run where I said I would run it?".
 */
export function checksState(
  system: AgentSystem,
  platform: PlatformId,
  findings: PlatformFinding[],
  issues: ValidationIssue[],
  also: PlatformCheck[] = [],
): ChecksState {
  const name = PLATFORMS[platform].shortName;
  // Not "Add a step": on a chip with a caret that reads as a menu of steps to add.
  if (system.steps.length === 0) return { severity: 'idle', text: 'Not ready' };
  if (issues.length > 0) {
    return { severity: 'hard', text: `${plural(issues.length, 'problem')} to fix` };
  }
  const note = alsoChecksNote(also);
  if (findings.some((f) => f.severity === 'hard')) {
    return { severity: 'hard', text: `Won’t run on ${name}`, also: note };
  }
  const warnings = findings.filter((f) => f.severity === 'warning');
  if (warnings.length > 0) {
    // When every warning is a step still to be written, the chip says that, since it is the
    // author's to fix here and not a property of the platform.
    const unwritten = warnings.filter((f) => f.code === PLACEHOLDER_WORDING).length;
    const text =
      unwritten === warnings.length
        ? `${plural(unwritten, 'step')} ${unwritten === 1 ? 'needs' : 'need'} wording`
        : plural(warnings.length, 'warning');
    return { severity: 'warning', text: `${text} · ${name}`, also: note };
  }
  return { severity: 'ok', text: `Ready · ${name}`, also: note };
}

/**
 * One line for a step's card about the other platforms an author checks: where the step
 * will not run, or failing that where it draws a warning. The panel has the reasons.
 */
export function alsoStepNote(findings: PlatformFinding[]): AlsoNote | undefined {
  const names = (severity: 'hard' | 'warning') => [
    ...new Set(
      findings.filter((f) => f.severity === severity).map((f) => PLATFORMS[f.platformId].shortName),
    ),
  ];
  const blocked = names('hard');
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

function FindingList({
  system,
  findings,
  onSelectStep,
}: {
  system: AgentSystem;
  findings: PlatformFinding[];
  onSelectStep: (id: string) => void;
}) {
  return (
    <ul className="warn-list">
      {findings.map((finding, index) => {
        const step = system.steps.find((s) => s.id === finding.stepId);
        return (
          <li key={index} className={`warn-item sev-${finding.severity}`}>
            {step ? (
              <button type="button" className="link-btn" onClick={() => onSelectStep(step.id)}>
                {step.name}
              </button>
            ) : (
              <span className="warn-scope">Whole workflow</span>
            )}
            <span>{finding.message}</span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The one platform control. The chip in the top bar states whether the workflow is ready on
 * the chosen platform; its panel holds the choice, what is wrong (each entry links to its
 * step), other platforms to check before sharing, and the estimate of agent runs.
 */
export function ChecksChip({
  system,
  platform,
  onPlatformChange,
  state,
  findings,
  issues,
  alsoCheck,
  onAlsoCheckChange,
  also,
  calls,
  open,
  onOpenChange,
  onSelectStep,
}: {
  system: AgentSystem;
  platform: PlatformId;
  onPlatformChange: (next: PlatformId) => void;
  state: ChecksState;
  findings: PlatformFinding[];
  issues: ValidationIssue[];
  /** Other platforms the author asked to check. */
  alsoCheck: PlatformId[];
  onAlsoCheckChange: (next: PlatformId[]) => void;
  also: PlatformCheck[];
  calls: CallEstimate;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectStep: (id: string) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  const problems = findings.filter(isProblem);
  const notes = findings.filter((f) => !isProblem(f));
  const name = PLATFORMS[platform].shortName;

  useEffect(() => {
    if (!open) return;
    const node = panelRef.current;
    node?.querySelector<HTMLElement>('select')?.focus({ preventScroll: true });
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (node && !node.contains(target) && !target.closest('.checks-chip, .title-alert')) {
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

  return (
    <>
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
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              close(true);
            }
          }}
        >
          <div className="section-row">
            <label className="field checks-platform">
              <span>Where will you run this?</span>
              <select
                value={platform}
                onChange={(event) => onPlatformChange(event.target.value as PlatformId)}
              >
                {PLATFORM_ORDER.map((id) => (
                  <option key={id} value={id}>
                    {PLATFORMS[id].shortName}
                  </option>
                ))}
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

          {issues.length > 0 && (
            <ul className="warn-list">
              {issues.map((issue, index) => (
                <li key={index} className="warn-item sev-hard">
                  <span className="warn-scope">Fix before running</span>
                  <span>{issue.message}</span>
                </li>
              ))}
            </ul>
          )}

          {problems.length > 0 ? (
            <FindingList system={system} findings={problems} onSelectStep={onSelectStep} />
          ) : (
            issues.length === 0 &&
            system.steps.length > 0 && <p className="muted warn-none">No problems on {name}.</p>
          )}

          {notes.length > 0 && (
            <ul className="warn-list">
              {notes.map((note, index) => (
                <li key={index} className="warn-item sev-info">
                  <span>{note.message}</span>
                </li>
              ))}
            </ul>
          )}

          {system.steps.length > 0 && (
            <p className="muted checks-runs">
              <strong>{agentRunsLabel(calls)}.</strong> {agentRunsExplanation(calls)}
            </p>
          )}

          <div className="checks-also" role="group" aria-label="Also check before sharing">
            <div className="checks-also-title">Also check before sharing</div>
            {PLATFORM_ORDER.filter((id) => id !== platform).map((id) => {
              const check = also.find((c) => c.platformId === id);
              const count = check ? check.findings.filter(isProblem).length : 0;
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

          {also
            .filter((check) => check.findings.some(isProblem))
            .map((check) => (
              <div key={check.platformId} className="warn-also">
                <div className="warn-heading">On {PLATFORMS[check.platformId].shortName}</div>
                <FindingList
                  system={system}
                  findings={check.findings.filter(isProblem)}
                  onSelectStep={onSelectStep}
                />
              </div>
            ))}
        </div>
      )}
    </>
  );
}
