import { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_WORKFLOW_NAME,
  cleanExampleRun,
  hasExampleRun,
  nextWorkflowInput,
  slugifyId,
  type AgentSystem,
} from '../core/schema.ts';
import { analyzeGraph, removeWorkflowInput, setWorkflowInputShared } from '../core/graph.ts';
import type { Diagnostic } from '../core/diagnostics.ts';
import { CloseIcon } from './icons.tsx';
import { SinglePromptEditor } from './SinglePromptEditor.tsx';

function diagnosticBannerClass(severity: Diagnostic['severity']): string {
  if (severity === 'error') return 'finding-banner sev-hard';
  if (severity === 'warning') return 'finding-banner sev-warning';
  return 'finding-banner sev-info';
}

export function InputsPanel({
  system,
  diagnosticsByInput,
  returnToStep,
  onReturnToStep,
  onChange,
  onFlushHistory,
  onClose,
}: {
  system: AgentSystem;
  diagnosticsByInput: Record<string, Diagnostic[]>;
  returnToStep?: { id: string; number: number; name: string };
  onReturnToStep?: (stepId: string) => void;
  onChange: (next: AgentSystem, historyGroup?: string, notes?: string[]) => void;
  onFlushHistory?: () => void;
  onClose: () => void;
}) {
  const updateInput = (
    idx: number,
    patch: Partial<AgentSystem['inputs'][number]>,
    historyGroup?: string,
  ) =>
    onChange(
      {
        ...system,
        inputs: system.inputs.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
      },
      historyGroup,
    );

  return (
    <aside
      className="inspector"
      aria-label="Workflow inputs"
      onBlurCapture={() => onFlushHistory?.()}
    >
      <div className="inspector-head">
        <div className="section-row">
          <span className="eyebrow">Inputs</span>
          <button
            type="button"
            className="icon-btn panel-close"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        {returnToStep && onReturnToStep && (
          <div>
            <button
              type="button"
              className="link-btn"
              onClick={() => onReturnToStep(returnToStep.id)}
            >
              ← Back to {returnToStep.name.trim() || 'step'}
            </button>
          </div>
        )}
        <h2>What the user gives it</h2>
        <p className="muted inspector-help">Asked for in the Run dialog.</p>
      </div>

      {system.inputs.map((inp, idx) => {
        const inputDiags = diagnosticsByInput[inp.id] ?? [];
        return (
          <div key={inp.id} className="subcard">
            {inputDiags.length > 0 && (
              <div className="findings-stack">
                {inputDiags.map((d, i) => (
                  <div key={`${d.code}-${i}`} className={diagnosticBannerClass(d.severity)}>
                    {d.message}
                  </div>
                ))}
              </div>
            )}
            <div className="input-name-row">
              <label className="field">
                <span>Input name</span>
                <input
                  value={inp.name}
                  placeholder="e.g. Blog post draft"
                  onChange={(e) =>
                    updateInput(idx, { name: e.target.value }, `workflow:input:${inp.id}:name`)
                  }
                />
              </label>
              {system.inputs.length > 1 && (
                <button
                  type="button"
                  className="small danger"
                  aria-label={`Remove ${inp.name}`}
                  onClick={() => {
                    const result = removeWorkflowInput(system, inp.id);
                    onChange(result.system, undefined, result.notes);
                  }}
                >
                  Remove
                </button>
              )}
            </div>
            <label className="field">
              <span>Input source</span>
              <select
                value={inp.source ?? 'text'}
                onChange={(event) => {
                  const source = event.target.value;
                  updateInput(idx, {
                    source:
                      source === 'attachment' || source === 'text-or-attachment'
                        ? source
                        : undefined,
                  });
                }}
              >
                <option value="text">Text</option>
                <option value="attachment">Chat attachment</option>
                <option value="text-or-attachment">Text or chat attachment</option>
              </select>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={inp.required !== false}
                onChange={(event) => updateInput(idx, { required: event.target.checked })}
              />
              Required
            </label>
            <label className="field">
              <span>Example value (optional)</span>
              <textarea
                rows={2}
                value={inp.sample ?? ''}
                onChange={(e) =>
                  updateInput(idx, { sample: e.target.value }, `workflow:input:${inp.id}:sample`)
                }
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={Boolean(inp.shared)}
                onChange={(e) => {
                  const result = setWorkflowInputShared(system, inp.id, e.target.checked);
                  onChange(result.system, undefined, result.notes);
                }}
              />
              Give this to every step
            </label>
          </div>
        );
      })}

      <div>
        <button
          type="button"
          className="small"
          onClick={() => {
            onChange({
              ...system,
              inputs: [...system.inputs, nextWorkflowInput(system)],
            });
          }}
        >
          + Add input
        </button>
      </div>
    </aside>
  );
}

export function OutputPanel({
  system,
  systemDiagnostics,
  onChange,
  onFlushHistory,
  onShowExample,
  onClose,
}: {
  system: AgentSystem;
  systemDiagnostics: Diagnostic[];
  onChange: (next: AgentSystem, historyGroup?: string, notes?: string[]) => void;
  onFlushHistory?: () => void;
  onShowExample?: () => void;
  onClose: () => void;
}) {
  const graph = useMemo(() => analyzeGraph(system), [system]);
  const steps = graph.ordered;
  const outStep = graph.outputStep;

  const outputErrors = systemDiagnostics.filter(
    (d) =>
      d.severity === 'error' &&
      (d.code === 'blank-output-name' || d.code === 'unknown-output-step'),
  );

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

  return (
    <aside
      className="inspector"
      aria-label="Workflow output"
      onBlurCapture={() => onFlushHistory?.()}
    >
      <div className="inspector-head">
        <div className="section-row">
          <span className="eyebrow">Output</span>
          <button
            type="button"
            className="icon-btn panel-close"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <h2>What the workflow gives back</h2>
        <p className="muted inspector-help">The result the chat presents at the end.</p>
      </div>

      {outputErrors.length > 0 && (
        <div className="findings-stack">
          {outputErrors.map((d, i) => (
            <div key={`${d.code}-${i}`} className={diagnosticBannerClass(d.severity)}>
              {d.message}
            </div>
          ))}
        </div>
      )}

      <label className="field">
        <span>Final output name</span>
        <input
          value={system.outputName}
          onChange={(e) =>
            onChange({ ...system, outputName: e.target.value }, 'workflow:outputName')
          }
        />
      </label>
      <p className="muted field-hint">
        Follows the last step’s output name until you change it here.
      </p>

      {steps.length > 1 && (
        <label className="field">
          <span>Output step</span>
          <select
            value={outStep?.id ?? ''}
            onChange={(e) => onChange({ ...system, outputStepId: e.target.value || undefined })}
          >
            {steps.map((s, idx) => (
              <option key={s.id} value={s.id}>
                {idx + 1}. {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {steps.length > 1 && (
        <p className="muted field-hint">The step whose result is the workflow’s result.</p>
      )}

      <div className="inspector-section example-section-panel">
        <div className="section-row">
          <span className="inspector-subhead">Example run</span>
          {onShowExample && hasExampleRun(system) && (
            <button type="button" className="small" onClick={onShowExample}>
              Preview
            </button>
          )}
        </div>
        <label className="field">
          <span>Example final output (optional)</span>
          <textarea
            rows={5}
            placeholder="Paste a representative final output so readers can see what this workflow produces."
            value={system.exampleRun?.output ?? ''}
            onChange={(e) =>
              updateExampleRun(
                (prev) => ({ ...prev, output: e.target.value, image: undefined }),
                'workflow:exampleOutput',
                true,
              )
            }
          />
        </label>
        <label className="field">
          <span>Example note (optional)</span>
          <input
            placeholder="e.g. Illustrative run on the sample input"
            value={system.exampleRun?.note ?? ''}
            onChange={(e) =>
              updateExampleRun(
                (prev) => ({ ...prev, note: e.target.value }),
                'workflow:exampleNote',
              )
            }
          />
        </label>
        <p className="muted field-hint">
          Saved with this workflow and included in “See example output” and{' '}
          <code>example-run.md</code> on GitHub.
        </p>
        {system.exampleRun?.output && (
          <label className="field">
            <span>Workflow model</span>
            <input
              value={system.exampleRun.model ?? ''}
              maxLength={120}
              onChange={(e) =>
                updateExampleRun(
                  (prev) => ({ ...prev, model: e.target.value }),
                  'workflow:exampleModel',
                )
              }
            />
          </label>
        )}
        <SinglePromptEditor
          example={system.exampleRun?.singlePrompt}
          workflowModel={system.exampleRun?.model}
          onSave={(singlePrompt) =>
            updateExampleRun((prev) => ({
              ...prev,
              // Pin the input used by the two answers even if the workflow's sample changes.
              ...(singlePrompt && {
                inputs: Object.fromEntries(
                  system.inputs.map((input) => [
                    input.id,
                    prev.inputs?.[input.id] ?? input.sample ?? '',
                  ]),
                ),
              }),
              singlePrompt,
            }))
          }
        />
      </div>
    </aside>
  );
}

export function WorkflowDetailsPanel({
  system,
  systemDiagnostics,
  onChange,
  onFlushHistory,
  onSelectOutput,
  onShowExample,
  onClose,
}: {
  system: AgentSystem;
  systemDiagnostics: Diagnostic[];
  onChange: (next: AgentSystem, historyGroup?: string, notes?: string[]) => void;
  onFlushHistory?: () => void;
  onSelectOutput?: () => void;
  onShowExample?: () => void;
  onClose: () => void;
}) {
  const [slugDraft, setSlugDraft] = useState(system.id);
  const [settingsAdvancedOpen, setSettingsAdvancedOpen] = useState(false);

  useEffect(() => {
    setSlugDraft(system.id);
  }, [system.id]);

  const commitSlug = () => {
    const cleaned = slugifyId(slugDraft, 'workflow');
    setSlugDraft(cleaned);
    if (cleaned !== system.id) {
      onChange({ ...system, id: cleaned });
    }
  };

  const detailErrors = systemDiagnostics.filter(
    (d) => d.severity === 'error' && d.code === 'blank-workflow-name',
  );

  return (
    <aside
      className="inspector"
      aria-label="Workflow details"
      onBlurCapture={() => onFlushHistory?.()}
    >
      <div className="inspector-head">
        <div className="section-row">
          <span className="eyebrow">Workflow details</span>
          <button
            type="button"
            className="icon-btn panel-close"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <h2>{system.name || DEFAULT_WORKFLOW_NAME}</h2>
      </div>

      {detailErrors.length > 0 && (
        <div className="findings-stack">
          {detailErrors.map((d, i) => (
            <div key={`${d.code}-${i}`} className={diagnosticBannerClass(d.severity)}>
              {d.message}
            </div>
          ))}
        </div>
      )}

      <label className="field">
        <span>One-line description (optional)</span>
        <textarea
          rows={2}
          placeholder="What does this workflow produce?"
          value={system.description}
          onChange={(e) =>
            onChange({ ...system, description: e.target.value }, 'workflow:description')
          }
        />
      </label>

      {(hasExampleRun(system) || onSelectOutput) && (
        <div className="inspector-section">
          <h3>Example run</h3>
          {hasExampleRun(system) ? (
            <div className="subcard">
              <p className="muted inspector-help" style={{ marginTop: 0 }}>
                {system.exampleRun?.stats?.trim() ||
                  system.exampleRun?.note?.trim() ||
                  'Includes a recorded example output shown at the top of the workflow.'}
              </p>
              <div className="row-tight">
                {onShowExample && (
                  <button type="button" className="small" onClick={onShowExample}>
                    Preview example
                  </button>
                )}
                {onSelectOutput && (
                  <button type="button" className="small subtle" onClick={onSelectOutput}>
                    Edit example
                  </button>
                )}
              </div>
            </div>
          ) : (
            onSelectOutput && (
              <div>
                <button type="button" className="small" onClick={onSelectOutput}>
                  + Add example output
                </button>
              </div>
            )
          )}
        </div>
      )}

      <details
        className="inspector-fold advanced-fold"
        open={settingsAdvancedOpen}
        onToggle={(e) => setSettingsAdvancedOpen(e.currentTarget.open)}
      >
        <summary>Advanced</summary>
        <div className="stack fold-body">
          <label className="field">
            <span>Folder name</span>
            <input
              value={slugDraft}
              onChange={(e) => setSlugDraft(e.target.value)}
              onBlur={commitSlug}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitSlug();
                }
              }}
            />
          </label>
          <p className="muted field-hint">
            The folder and link this workflow gets when it is published to GitHub.
          </p>
        </div>
      </details>
    </aside>
  );
}
