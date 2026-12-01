import type { AgentSystem } from '../core/schema.ts';
import type { PlatformId } from '../core/platforms.ts';
import type { Diagnostic } from '../core/diagnostics.ts';
import { StepInspector } from './StepInspector.tsx';
import { InputsPanel, OutputPanel, WorkflowDetailsPanel } from './WorkflowPanels.tsx';

export function Inspector({
  system,
  selectedId,
  view = 'details',
  primaryPlatform,
  stepDiagnostics,
  diagnosticsByInput = {},
  systemDiagnostics = [],
  returnToStep,
  onReturnToStep,
  onChange,
  onFlushHistory,
  onSelect,
  onSelectInputs,
  onSelectOutput,
  onShowDetails,
  onShowExample,
  onClose,
}: {
  system: AgentSystem;
  /** The step whose settings to show. Empty shows the workflow's inputs, output, or details. */
  selectedId: string;
  /** What to show when no step is selected. */
  view?: 'inputs' | 'output' | 'details';
  primaryPlatform: PlatformId;
  stepDiagnostics: Diagnostic[];
  diagnosticsByInput?: Record<string, Diagnostic[]>;
  systemDiagnostics?: Diagnostic[];
  returnToStep?: { id: string; number: number; name: string };
  onReturnToStep?: (stepId: string) => void;
  onChange: (next: AgentSystem, historyGroup?: string, notes?: string[]) => void;
  onFlushHistory?: () => void;
  onSelect: (id: string) => void;
  /** Opens the Workflow inputs panel (e.g. from the "Manage inputs" link on shared inputs). */
  onSelectInputs?: () => void;
  /** Opens the Workflow output panel (where example runs are edited). */
  onSelectOutput?: () => void;
  /** Switches the panel from a step to the workflow's details. */
  onShowDetails: () => void;
  /** Opens the packaged example run walkthrough when the workflow includes one. */
  onShowExample?: () => void;
  onClose: () => void;
}) {
  const step = system.steps.find((s) => s.id === selectedId);
  if (step) {
    return (
      <StepInspector
        system={system}
        step={step}
        primaryPlatform={primaryPlatform}
        stepDiagnostics={stepDiagnostics}
        onChange={onChange}
        onFlushHistory={onFlushHistory}
        onSelect={onSelect}
        onSelectInputs={onSelectInputs}
        onShowDetails={onShowDetails}
        onShowExample={onShowExample}
        onClose={onClose}
      />
    );
  }

  if (view === 'inputs') {
    return (
      <InputsPanel
        system={system}
        diagnosticsByInput={diagnosticsByInput}
        returnToStep={returnToStep}
        onReturnToStep={onReturnToStep}
        onChange={onChange}
        onFlushHistory={onFlushHistory}
        onClose={onClose}
      />
    );
  }

  if (view === 'output') {
    return (
      <OutputPanel
        system={system}
        systemDiagnostics={systemDiagnostics}
        onChange={onChange}
        onFlushHistory={onFlushHistory}
        onShowExample={onShowExample}
        onClose={onClose}
      />
    );
  }

  return (
    <WorkflowDetailsPanel
      system={system}
      systemDiagnostics={systemDiagnostics}
      onChange={onChange}
      onFlushHistory={onFlushHistory}
      onSelectOutput={onSelectOutput}
      onShowExample={onShowExample}
      onClose={onClose}
    />
  );
}
