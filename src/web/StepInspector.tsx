import { useEffect, useMemo, useState } from 'react';
import {
  CAPABILITIES,
  cleanExampleRun,
  hasExampleRun,
  type AgentSystem,
  type Capability,
  type WorkflowStep,
} from '../core/schema.ts';
import {
  analyzeGraph,
  deleteStepMutation,
  effectiveStepInputs,
  isCheckerOnlyInput,
  replaceStep,
  resolveMapListInput,
  setStepInputs,
  stepReceivesWinnerOnly,
  withholdSharedInputFromStep,
} from '../core/graph.ts';
import {
  COMPONENT_ORDER,
  COMPONENT_REGISTRY,
  COMPONENT_ROLES,
  COMPONENT_ROLE_LABELS,
  applyStepExample,
  convertStepToComponent,
  resolveComponent,
  stepExampleState,
  stepIconKind,
  type ComponentId,
  type InspectorTrait,
} from '../core/components.ts';
import { CAPABILITY_LABELS, PLATFORMS, type PlatformId } from '../core/platforms.ts';
import type { Diagnostic } from '../core/diagnostics.ts';
import { compileStepPreview } from '../core/compile.ts';
import { CloseIcon, TopologyIcon } from './icons.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';

/**
 * A number box that lets the user type freely. A value inside the allowed range is applied at
 * once; anything else waits until the field loses focus and is then brought into range.
 */
function NumberField({
  label,
  value,
  min,
  max,
  step,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  /** Omit for whole numbers. */
  step?: number;
  onCommit: (next: number) => void;
}) {
  const [text, setText] = useState(String(value));

  useEffect(() => {
    setText(String(value));
  }, [value]);

  const parse = (raw: string): number | undefined => {
    if (raw.trim() === '') return undefined;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return undefined;
    return step === undefined ? Math.round(parsed) : parsed;
  };

  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const parsed = parse(e.target.value);
          if (parsed !== undefined && parsed >= min && parsed <= max && parsed !== value) {
            onCommit(parsed);
          }
        }}
        onBlur={(e) => {
          const parsed = parse(e.target.value);
          const next = parsed === undefined ? value : Math.max(min, Math.min(max, parsed));
          setText(String(next));
          if (next !== value) onCommit(next);
        }}
      />
    </label>
  );
}

/** One angle or role per line. Blank lines stay in the box while typing and are omitted on save. */
function parseLines(text: string, max: number): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, max);
}

/**
 * Multi-line list of angles (`parallel`) or roles (`team`). Keeps its own text so pressing Enter
 * starts a new line cleanly while syncing non-empty lines back to the workflow.
 */
function RolesField({
  label,
  placeholder,
  max,
  roles,
  onCommit,
}: {
  label: string;
  placeholder: string;
  max: number;
  roles: string[];
  onCommit: (roles: string[]) => void;
}) {
  const saved = roles.join('\n');
  const [text, setText] = useState(saved);

  useEffect(() => {
    setText((current) => (parseLines(current, max).join('\n') === saved ? current : saved));
  }, [saved, max]);

  return (
    <label className="field">
      <span>{label}</span>
      <textarea
        rows={3}
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onCommit(parseLines(e.target.value, max));
        }}
      />
    </label>
  );
}

function diagnosticBannerClass(severity: Diagnostic['severity']): string {
  if (severity === 'error') return 'finding-banner sev-hard';
  if (severity === 'warning') return 'finding-banner sev-warning';
  return 'finding-banner sev-info';
}

export function StepInspector({
  system,
  step,
  primaryPlatform,
  stepDiagnostics,
  onChange,
  onFlushHistory,
  onSelect,
  onSelectInputs,
  onShowDetails,
  onShowExample,
  onClose,
}: {
  system: AgentSystem;
  step: WorkflowStep;
  primaryPlatform: PlatformId;
  stepDiagnostics: Diagnostic[];
  onChange: (next: AgentSystem, historyGroup?: string, notes?: string[]) => void;
  onFlushHistory?: () => void;
  onSelect: (id: string) => void;
  /** Opens the Workflow inputs panel (remembering this step for Back navigation). */
  onSelectInputs?: () => void;
  onShowDetails: () => void;
  onShowExample?: () => void;
  onClose: () => void;
}) {
  const graph = useMemo(() => analyzeGraph(system), [system]);
  const steps = graph.ordered;
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [overrideStepId, setOverrideStepId] = useState('');
  const hasOverride = Boolean(step.instructionsOverride?.trim());

  useEffect(() => {
    if (hasOverride) setOverrideStepId(step.id);
  }, [hasOverride, step.id]);

  const updateStep = (patch: Partial<WorkflowStep>, historyGroup?: string) => {
    const detachKeys = [
      'task',
      'criterion',
      'itemCount',
      'splitCap',
      'members',
      'maxItems',
      'listInput',
      'rounds',
      'keepCount',
      'evaluators',
      'roles',
    ];
    const detachComponent =
      !('component' in patch) && detachKeys.some((key) => key in patch) && Boolean(step.component);
    onChange(
      {
        ...system,
        steps: system.steps.map((s) =>
          s.id === step.id
            ? ({
                ...s,
                ...patch,
                ...(detachComponent ? { component: undefined } : {}),
              } as WorkflowStep)
            : s,
        ),
      },
      historyGroup,
    );
  };

  const updateExampleRun = (
    updater: (prev: NonNullable<AgentSystem['exampleRun']>) => AgentSystem['exampleRun'],
    historyGroup?: string,
    clearRecordedMeta = false,
  ) => {
    const updated = updater(system.exampleRun ?? {});
    const stripped =
      clearRecordedMeta && updated
        ? {
            ...updated,
            revision: undefined,
            model: undefined,
            mode: undefined,
            stats: undefined,
          }
        : updated;
    const nextExample = cleanExampleRun(stripped);
    const { exampleRun: _prev, ...rest } = system;
    onChange(nextExample ? { ...rest, exampleRun: nextExample } : rest, historyGroup);
  };

  const handleDeleteStep = () => {
    const result = deleteStepMutation(system, step.id);
    onChange(result.system, undefined, result.notes);
    onSelect('');
  };

  const comp = resolveComponent(step);
  const hasTrait = (trait: InspectorTrait) => comp.traits.includes(trait);

  const toggleInput = (ref: string) => {
    const has = step.inputs.includes(ref);
    const nextInputs = has ? step.inputs.filter((r) => r !== ref) : [...step.inputs, ref];
    const result = setStepInputs(system, step.id, nextInputs);
    onChange(result.system, undefined, result.notes);
  };

  const withholdInput = (inputId: string) => {
    const result = withholdSharedInputFromStep(system, inputId, step.id);
    onChange(result.system, undefined, result.notes);
  };

  const swapStepTo = (targetId: ComponentId) => {
    const converted = convertStepToComponent(step, targetId);
    if (converted === step) return;
    const result = replaceStep(system, step.id, converted);
    onChange(result.system, undefined, result.notes);
  };

  const toggleCapability = (cap: Capability) => {
    if (step.kind === 'human') return;
    const current = step.capabilities ?? [];
    const has = current.includes(cap);
    const next = has ? current.filter((c) => c !== cap) : [...current, cap];
    let nextContext = step.executionContext;
    if (cap === 'image-generation') {
      if (!has && comp.id === 'work-alone') {
        nextContext = 'main-session';
      } else if (has && step.executionContext === 'main-session') {
        nextContext = undefined;
      }
    }
    updateStep({
      capabilities: next.length ? next : undefined,
      executionContext: nextContext,
    });
  };

  const candidateUpstreams = steps.filter(
    (other) =>
      other.id !== step.id && (step.inputs.includes(other.id) || !graph.reaches(step.id, other.id)),
  );
  const retryCandidates = steps.filter(
    (other) => other.id !== step.id && graph.reaches(other.id, step.id),
  );
  const compiledPreview = compileStepPreview(system, step.id, primaryPlatform);

  const example = stepExampleState(step);
  const examplePicker = comp.recipes.length > 0 && (
    <label className="field">
      <span>Start from an example</span>
      <select
        value={example.recipeId ?? ''}
        onChange={(e) => {
          const next = applyStepExample(step, e.target.value, system);
          if (next === step) return;
          const result = replaceStep(system, step.id, next);
          onChange(result.system, undefined, result.notes);
        }}
      >
        <option value="" disabled>
          {example.untouched ? 'Choose an example…' : 'Replace this step’s wording with…'}
        </option>
        {comp.recipes.map((recipe) => (
          <option key={recipe.id} value={recipe.id}>
            {recipe.label}
          </option>
        ))}
      </select>
    </label>
  );

  const taskField = (
    <label className="field">
      <span>{comp.taskLabel}</span>
      <textarea
        rows={step.kind === 'check' ? 3 : 4}
        placeholder={
          step.kind === 'check' ? 'Leave blank to use the standard review procedure.' : undefined
        }
        value={step.task ?? ''}
        onChange={(e) =>
          updateStep(
            {
              task:
                step.kind === 'check'
                  ? e.target.value.trim()
                    ? e.target.value
                    : undefined
                  : e.target.value,
            } as Partial<WorkflowStep>,
            `step:${step.id}:task`,
          )
        }
      />
    </label>
  );

  /** Saves angles/roles and keeps team size in step with them when matched or exceeded. */
  const setRoles = (lines: string[]) => {
    if (step.kind === 'parallel') {
      const before = step.roles?.length ?? 0;
      const matched = before > 0 && step.members === Math.max(2, before);
      const members =
        lines.length > step.members || (matched && lines.length > 0)
          ? Math.min(32, Math.max(2, lines.length))
          : step.members;
      updateStep({ roles: lines.length ? lines : undefined, members }, `step:${step.id}:roles`);
    } else if (step.kind === 'team') {
      const before = step.roles?.length ?? 0;
      const matched = before > 0 && step.members === Math.max(2, before);
      const members =
        lines.length > step.members || (matched && lines.length > 0)
          ? Math.min(16, Math.max(2, lines.length))
          : step.members;
      updateStep({ roles: lines.length ? lines : undefined, members }, `step:${step.id}:roles`);
    }
  };

  const winnerCue =
    PLATFORMS[primaryPlatform].supportsSubagents !== 'unsupported'
      ? stepReceivesWinnerOnly(system, step)
      : undefined;

  return (
    <aside
      className="inspector has-step"
      aria-label="Step settings"
      onBlurCapture={() => onFlushHistory?.()}
    >
      <div className="inspector-head" data-role={comp.role}>
        <div className="section-row">
          <span className="eyebrow inspector-role-pill">
            <TopologyIcon kind={stepIconKind(step)} size={14} />
            <span>{comp.name}</span>
          </span>
          <button
            type="button"
            className="icon-btn panel-close"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <h2 className="crumbs">
          <button type="button" className="link-btn crumb" onClick={onShowDetails}>
            {system.name || 'Untitled workflow'}
          </button>
          <span aria-hidden="true" className="crumb-sep">
            ›
          </span>
          <span>{step.name || 'Untitled step'}</span>
        </h2>
        <p className="muted inspector-help">
          <strong>{comp.principle}.</strong> {comp.shortHelp}.
        </p>
        {winnerCue && (
          <div className="boundary-row">
            <span className="boundary-pill">
              {winnerCue.keepCount > 1
                ? `Receives top ${winnerCue.keepCount} only`
                : 'Receives winner only'}
            </span>
          </div>
        )}
      </div>

      {stepDiagnostics.length > 0 && (
        <div className="findings-stack">
          {stepDiagnostics.map((d, i) => (
            <div
              key={`${d.code}-${d.platformId ?? 'core'}-${i}`}
              className={diagnosticBannerClass(d.severity)}
            >
              {d.message}
            </div>
          ))}
        </div>
      )}

      {example.untouched && examplePicker}

      <label className="field">
        <span>Step name</span>
        <input
          value={step.name}
          onChange={(e) => updateStep({ name: e.target.value }, `step:${step.id}:name`)}
        />
      </label>

      {hasOverride && !advancedOpen && (
        <div className="finding-banner sev-warning" role="status">
          Custom instruction override is active and replaces the task wording below.{' '}
          <button
            type="button"
            className="link-btn field-inline-link"
            onClick={() => setAdvancedOpen(true)}
          >
            Show override
          </button>
          {' · '}
          <button
            type="button"
            className="link-btn field-inline-link"
            onClick={() => updateStep({ instructionsOverride: undefined })}
          >
            Clear override
          </button>
        </div>
      )}

      {hasTrait('task') && taskField}

      {hasTrait('keepCount') && step.kind === 'choose' && (
        <NumberField
          label="How many options to keep"
          min={1}
          max={5}
          value={step.keepCount ?? 1}
          onCommit={(keepCount) => updateStep({ keepCount })}
        />
      )}

      {hasTrait('chooseHint') && step.kind === 'choose' && (
        <p className="muted field-hint">
          {(step.keepCount ?? 1) > 1
            ? `Passes only the top ${step.keepCount} options forward.`
            : 'Passes only the winning option forward.'}{' '}
          To merge all reports instead,{' '}
          <button
            type="button"
            className="link-btn field-inline-link"
            onClick={() => swapStepTo('combine')}
          >
            Switch to Combine
          </button>
          .
        </p>
      )}

      {hasTrait('combineHint') && (
        <p className="muted field-hint">
          Merges all upstream outputs while keeping genuine disagreements visible. To commit to one
          winner and drop the rest instead,{' '}
          <button
            type="button"
            className="link-btn field-inline-link"
            onClick={() => swapStepTo('choose')}
          >
            Switch to Choose
          </button>
          .
        </p>
      )}

      {hasTrait('itemCount') && step.kind === 'single' && (
        <>
          <NumberField
            label="How many"
            min={2}
            max={20}
            value={step.itemCount ?? 5}
            onCommit={(itemCount) => updateStep({ itemCount })}
          />
          {hasTrait('splitCap') && (
            <label className="check">
              <input
                type="checkbox"
                checked={step.splitCap !== false}
                onChange={(e) => updateStep({ splitCap: e.target.checked ? undefined : false })}
              />
              <span>Use as an upper limit (at most {step.itemCount ?? 5} natural parts)</span>
            </label>
          )}
        </>
      )}

      {hasTrait('listInput') &&
        step.kind === 'map' &&
        (() => {
          const activeRefs = effectiveStepInputs(system, step);
          if (activeRefs.length < 2) return null;
          const describeRef = (ref?: string) => {
            if (!ref) return 'upstream list';
            if (ref.startsWith('$input:')) {
              const id = ref.slice('$input:'.length);
              const inp = system.inputs.find((i) => i.id === id);
              return `${inp?.name ?? id} (workflow input)`;
            }
            const up = graph.stepById.get(ref);
            const num = graph.numberOf[ref];
            return up ? `${num}. ${up.name} (${up.outputLabel || 'output'})` : ref;
          };
          const autoRef = resolveMapListInput(system, { ...step, listInput: undefined });
          return (
            <label className="field">
              <span>Which input holds the items?</span>
              <select
                value={step.listInput ?? ''}
                onChange={(e) => updateStep({ listInput: e.target.value || undefined })}
              >
                <option value="">Auto ({describeRef(autoRef)})</option>
                {activeRefs.map((ref) => (
                  <option key={ref} value={ref}>
                    {describeRef(ref)}
                  </option>
                ))}
              </select>
            </label>
          );
        })()}

      {hasTrait('members') && step.kind === 'parallel' && (
        <>
          <NumberField
            label="Number of agents"
            min={2}
            max={32}
            value={step.members}
            onCommit={(members) => updateStep({ members })}
          />
          {hasTrait('roles') && (
            <>
              <RolesField
                key={step.id}
                label="Give each agent a different angle (optional, one per line)"
                placeholder="Leave blank to let every agent explore freely"
                max={32}
                roles={step.roles ?? []}
                onCommit={setRoles}
              />
              {(step.roles?.length ?? 0) === 0 ? (
                <p className="muted field-hint">
                  Same-model clones often converge on similar clichés—give each agent a distinct
                  angle above, or pick Specialist angles from Examples.
                </p>
              ) : (
                step.members > (step.roles?.length ?? 0) && (
                  <p className="muted field-hint">
                    {step.members} agents, {step.roles?.length} with an angle. The rest explore
                    freely.
                  </p>
                )
              )}
            </>
          )}
        </>
      )}

      {hasTrait('members') && hasTrait('rounds') && step.kind === 'team' && (
        <>
          <div className="row">
            <NumberField
              label="Team size"
              min={2}
              max={16}
              value={step.members}
              onCommit={(members) => updateStep({ members })}
            />
            <NumberField
              label="Peer rounds"
              min={2}
              max={8}
              value={step.rounds}
              onCommit={(rounds) => updateStep({ rounds })}
            />
          </div>
          <p className="muted field-hint">
            Round 1 runs blind; Rounds 2+ let teammates critique peers’ notes before a final
            synthesis.
          </p>
          {hasTrait('roles') && (
            <>
              <RolesField
                key={step.id}
                label="Give each teammate a different role (optional, one per line)"
                placeholder="Leave blank for general peers (Round 1 still runs blind)"
                max={16}
                roles={step.roles ?? []}
                onCommit={setRoles}
              />
              {(step.roles?.length ?? 0) > 0 && step.members > (step.roles?.length ?? 0) && (
                <p className="muted field-hint">
                  {step.members} teammates, {step.roles?.length} with an assigned role.
                </p>
              )}
            </>
          )}
        </>
      )}

      {hasTrait('criterion') && step.kind === 'check' && (
        <>
          <label className="field">
            <span>{comp.criterionLabel ?? 'What must be true to accept?'}</span>
            <textarea
              rows={3}
              value={step.criterion}
              onChange={(e) =>
                updateStep({ criterion: e.target.value }, `step:${step.id}:criterion`)
              }
            />
          </label>
          {hasTrait('retry') && (
            <>
              <div className="row retry-row">
                <label className="field">
                  <span>If rejected, send back to</span>
                  <select
                    value={step.retry?.targetStepId ?? ''}
                    onChange={(e) => {
                      const targetStepId = e.target.value;
                      updateStep({
                        retry: targetStepId
                          ? {
                              targetStepId,
                              maxRetries: step.retry?.maxRetries ?? 1,
                              onExhausted: step.retry?.onExhausted,
                            }
                          : undefined,
                      });
                    }}
                  >
                    <option value="">Nowhere: just report the verdict</option>
                    {retryCandidates.map((s) => (
                      <option key={s.id} value={s.id}>
                        {graph.numberOf[s.id]}. {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                {step.retry && (
                  <NumberField
                    label="Max retries"
                    min={1}
                    max={5}
                    value={step.retry.maxRetries}
                    onCommit={(maxRetries) => updateStep({ retry: { ...step.retry!, maxRetries } })}
                  />
                )}
              </div>
              <p className="muted field-hint">
                {step.retry
                  ? 'Loops back to this step on REJECT and recomputes downstream—pick any earlier step to retry a multi-step loop.'
                  : 'Pick an earlier step to add a verified retry loop, or leave blank to stop downstream steps on REJECT.'}
              </p>
            </>
          )}
        </>
      )}

      {hasTrait('inputs') && (
        <div className="inspector-section">
          <h3>What this step sees</h3>
          <div className="checklist">
            {system.inputs.map((inp) => {
              const ref = `$input:${inp.id}`;
              const checked = Boolean(inp.shared) || step.inputs.includes(ref);
              return (
                <label key={ref} className="check">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={Boolean(inp.shared)}
                    onChange={() => toggleInput(ref)}
                  />
                  <span>
                    {inp.name}{' '}
                    <small className="muted">
                      (
                      {inp.shared
                        ? 'workflow input, given to every step'
                        : isCheckerOnlyInput(system, inp.id)
                          ? 'supplied to checker'
                          : 'workflow input'}
                      )
                    </small>
                    {inp.shared && (
                      <>
                        {' '}
                        <button
                          type="button"
                          className="link-btn field-inline-link"
                          onClick={(e) => {
                            e.preventDefault();
                            withholdInput(inp.id);
                          }}
                        >
                          Withhold from this step
                        </button>
                        {onSelectInputs && (
                          <>
                            {' · '}
                            <button
                              type="button"
                              className="link-btn field-inline-link"
                              onClick={(e) => {
                                e.preventDefault();
                                onSelectInputs();
                              }}
                            >
                              Manage inputs
                            </button>
                          </>
                        )}
                      </>
                    )}
                  </span>
                </label>
              );
            })}
            {candidateUpstreams.map((up) => {
              const num = graph.numberOf[up.id];
              return (
                <label key={up.id} className="check">
                  <input
                    type="checkbox"
                    checked={step.inputs.includes(up.id)}
                    onChange={() => toggleInput(up.id)}
                  />
                  <span>
                    {num}. {up.name} <small className="muted">({up.outputLabel || 'output'})</small>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      <details className="inspector-fold example-fold">
        <summary>
          Example output
          {system.exampleRun?.stepOutputs?.[step.id]?.trim() && (
            <span className="muted fold-tag"> · included</span>
          )}
        </summary>
        <div className="stack fold-body">
          <label className="field">
            <span>Sample output from this step (optional)</span>
            <textarea
              rows={5}
              placeholder="Paste an example of what this step passes forward."
              value={system.exampleRun?.stepOutputs?.[step.id] ?? ''}
              onChange={(e) =>
                updateExampleRun(
                  (prev) => ({
                    ...prev,
                    stepOutputs: { ...prev.stepOutputs, [step.id]: e.target.value },
                  }),
                  `step:${step.id}:exampleOutput`,
                  true,
                )
              }
            />
          </label>
          <p className="muted field-hint">
            Shown in the workflow’s example run so readers can follow how each stage transforms the
            work.
          </p>
          {onShowExample && hasExampleRun(system) && (
            <div>
              <button type="button" className="link-btn" onClick={onShowExample}>
                Preview full example run
              </button>
            </div>
          )}
        </div>
      </details>

      <details
        className="inspector-fold advanced-fold"
        open={advancedOpen}
        onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
      >
        <summary>
          Advanced
          {hasOverride && <span className="muted fold-tag"> · override active</span>}
        </summary>
        <div className="stack fold-body">
          <label className="field">
            <span>Change step type</span>
            <select value={comp.id} onChange={(e) => swapStepTo(e.target.value as ComponentId)}>
              {COMPONENT_ROLES.map((role) => (
                <optgroup key={role} label={COMPONENT_ROLE_LABELS[role]}>
                  {COMPONENT_ORDER.filter((id) => COMPONENT_REGISTRY[id].role === role).map(
                    (id) => (
                      <option key={id} value={id}>
                        {COMPONENT_REGISTRY[id].name}
                      </option>
                    ),
                  )}
                </optgroup>
              ))}
            </select>
          </label>

          {!example.untouched && examplePicker}
          {hasTrait('taskAdvanced') && taskField}

          <label className="field">
            <span>Name of this step’s output</span>
            <input
              value={step.outputLabel ?? ''}
              onChange={(e) =>
                updateStep({ outputLabel: e.target.value }, `step:${step.id}:outputLabel`)
              }
            />
          </label>

          {hasTrait('maxItems') && step.kind === 'map' && (
            <NumberField
              label="Max items to process"
              min={2}
              max={32}
              value={step.maxItems ?? 8}
              onCommit={(maxItems) => updateStep({ maxItems })}
            />
          )}

          {hasTrait('evaluators') && step.kind === 'check' && (
            <>
              <NumberField
                label="Number of outside reviewers"
                min={1}
                max={10}
                value={step.evaluators ?? 1}
                onCommit={(evaluators) => updateStep({ evaluators })}
              />
              {step.retry && (
                <label className="field">
                  <span>If retries run out</span>
                  <input
                    placeholder="Stop and report unresolved objections clearly."
                    value={step.retry.onExhausted ?? ''}
                    onChange={(e) =>
                      updateStep(
                        {
                          retry: { ...step.retry!, onExhausted: e.target.value || undefined },
                        },
                        `step:${step.id}:onExhausted`,
                      )
                    }
                  />
                </label>
              )}
            </>
          )}

          {hasTrait('capabilities') && step.kind !== 'human' && (
            <div className="field">
              <span>This step needs</span>
              <div className="cap-grid">
                {CAPABILITIES.map((cap) => (
                  <label key={cap} className="check">
                    <input
                      type="checkbox"
                      checked={Boolean(step.capabilities?.includes(cap))}
                      onChange={() => toggleCapability(cap)}
                    />
                    <span>{CAPABILITY_LABELS[cap]}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="field">
            <span>Instructions this step will be given</span>
            <SafeMarkdown text={compiledPreview} className="step-instructions" />
          </div>

          {overrideStepId === step.id && (
            <label className="field">
              <span>Replace the task wording in those instructions (optional)</span>
              <textarea
                rows={4}
                placeholder="Leave blank to use the task written above."
                value={step.instructionsOverride ?? ''}
                onChange={(e) =>
                  updateStep(
                    {
                      instructionsOverride: e.target.value.trim() ? e.target.value : undefined,
                    },
                    `step:${step.id}:instructionsOverride`,
                  )
                }
              />
            </label>
          )}
        </div>
      </details>

      <div className="inspector-footer">
        <button type="button" className="danger" onClick={handleDeleteStep}>
          Delete step
        </button>
      </div>
    </aside>
  );
}
