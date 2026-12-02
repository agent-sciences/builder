import { useMemo } from 'react';
import { DEFAULT_WORKFLOW_NAME, systemRevision, type AgentSystem } from '../core/schema.ts';
import { analyzeGraph } from '../core/graph.ts';
import { resolveComponent } from '../core/components.ts';
import { Dialog } from './Dialog.tsx';
import { CloseIcon } from './icons.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';

/**
 * Walkthrough of a workflow's packaged example inputs, intermediate step outputs, and final
 * output, so readers can see what the workflow actually produces before running it.
 */
export function ExampleDialog({
  system,
  onEdit,
  onRun,
  onClose,
}: {
  system: AgentSystem;
  /** Opens the Output settings panel so the author can edit the example. */
  onEdit?: () => void;
  /** Switches straight to the Run dialog so the reader can try their own input. */
  onRun?: () => void;
  onClose: () => void;
}) {
  const ex = system.exampleRun;
  const graph = useMemo(() => analyzeGraph(system), [system]);
  const steps = graph.ordered;
  const outStep = graph.outputStep;
  const name = system.name || DEFAULT_WORKFLOW_NAME;

  const exampleInputs = useMemo(
    () =>
      system.inputs
        .map((inp) => ({
          id: inp.id,
          name: inp.name,
          value: (ex?.inputs?.[inp.id] ?? inp.sample ?? '').trim(),
        }))
        .filter((item) => item.value.length > 0),
    [system.inputs, ex?.inputs],
  );

  const finalOutput = ex?.output?.trim() ?? '';

  // Intermediate outputs in execution order. When the output step's sample text is identical
  // to the final output, show it once in the Final output card instead of repeating it twice.
  const stepEntries = useMemo(
    () =>
      steps
        .map((step, index) => ({
          index: index + 1,
          step,
          output: (ex?.stepOutputs?.[step.id] ?? '').trim(),
        }))
        .filter(
          (entry) =>
            entry.output.length > 0 &&
            !(finalOutput && entry.step.id === outStep?.id && entry.output === finalOutput),
        ),
    [steps, ex?.stepOutputs, finalOutput, outStep?.id],
  );

  const currentRev = useMemo(() => systemRevision(system), [system]);
  const recordedRev = ex?.revision?.trim() ?? '';
  const isStale = Boolean(
    recordedRev && (recordedRev.length < 8 || !currentRev.startsWith(recordedRev)),
  );
  const metaParts = [
    ex?.model?.trim(),
    ex?.mode?.trim(),
    ex?.stats?.trim(),
    recordedRev ? `rev ${recordedRev.slice(0, 12)}` : '',
  ].filter(Boolean);

  return (
    <Dialog titleId="example-dialog-title" wide className="example-dialog" onClose={onClose}>
      <div className="modal-head">
        <div>
          <h2 id="example-dialog-title">Example run: “{name}”</h2>
          <p className="muted example-note">
            {ex?.note?.trim() ||
              'Sample inputs and outputs packaged with this workflow so you can see how each step behaves without running it.'}
          </p>
          {metaParts.length > 0 && <p className="muted example-meta">{metaParts.join(' · ')}</p>}
        </div>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      {isStale && (
        <div className="finding-banner sev-warning example-stale">
          Recorded from an earlier version of this workflow.
        </div>
      )}

      <div className="example-body">
        {exampleInputs.length > 0 && (
          <section className="example-section" aria-label="Example inputs">
            <h3 className="example-section-title">
              {exampleInputs.length === 1 ? 'Example input' : 'Example inputs'}
            </h3>
            {exampleInputs.map((item) => (
              <div key={item.id} className="example-card example-card-input">
                <div className="example-card-label">{item.name}</div>
                <pre className="example-text">{item.value}</pre>
              </div>
            ))}
          </section>
        )}

        {finalOutput && (
          <section className="example-section" aria-label="Final output">
            <h3 className="example-section-title">Final output</h3>
            <div className="example-card example-card-output">
              <div className="example-card-label">
                <span>{system.outputName}</span>
                {outStep && <span className="muted"> · from {outStep.name}</span>}
              </div>
              {ex?.image && (
                <img
                  className="example-image"
                  src={`data:image/webp;base64,${ex.image.webp}`}
                  alt={ex.image.alt}
                />
              )}
              <SafeMarkdown text={finalOutput} />
            </div>
          </section>
        )}

        {stepEntries.length > 0 && (
          <section className="example-section" aria-label="Step outputs">
            <h3 className="example-section-title">Through the workflow</h3>
            <div className="example-steps">
              {stepEntries.map(({ index, step, output }) => {
                const comp = resolveComponent(step);
                return (
                  <details key={step.id} className="example-step" open>
                    <summary>
                      <span className="example-step-head">
                        <strong>
                          {index}. {step.name}
                        </strong>
                        <span className="muted">
                          {comp.name}
                          {step.outputLabel ? ` · ${step.outputLabel}` : ''}
                        </span>
                      </span>
                    </summary>
                    <SafeMarkdown text={output} className="example-step-body" />
                  </details>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <div className="modal-actions example-actions">
        {onEdit && (
          <button type="button" onClick={onEdit}>
            Edit example
          </button>
        )}
        <div className="row-tight">
          <button type="button" className="subtle" onClick={onClose}>
            Close
          </button>
          {onRun && system.steps.length > 0 && (
            <button type="button" className="primary" onClick={onRun}>
              Run workflow
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
