import { useMemo, useState } from 'react';
import { hasExampleRun, type AgentSystem } from '../core/schema.ts';
import { analyzeGraph } from '../core/graph.ts';
import {
  PLATFORM_ORDER,
  PLATFORMS,
  recommendPlatforms,
  type PlatformId,
} from '../core/platforms.ts';
import type { Diagnostic, DiagnosticsResult } from '../core/diagnostics.ts';
import {
  compileCompletePrompt,
  compileShortPrompt,
  pendingChatInputs,
  runInputText,
  type InputValues,
} from '../core/compile.ts';
import { buildWorkflowPromptUrl, type PromptUrlStyle } from '../core/github.ts';
import { Dialog } from './Dialog.tsx';
import { downloadText } from './download.ts';
import { CloseIcon, WarningIcon } from './icons.tsx';
import { plural } from './text.ts';

/** A workflow that is on GitHub exactly as it is open here, so a short link can stand for it. */
export type HostedWorkflowSource = {
  repo: string;
  ref: string;
  subdir: string;
};

type ChatLink = { label: string; href: string };

/** Where the prompt goes once copied. Nothing is prefilled; the user pastes the prompt. */
const DESTINATIONS: Record<PlatformId, { links: ChatLink[]; open?: string }> = {
  'chatgpt-paid': { links: [{ label: 'Open ChatGPT', href: 'https://chatgpt.com/' }] },
  'claude-paid': { links: [{ label: 'Open Claude', href: 'https://claude.ai/new' }] },
  'free-single-chat': {
    links: [
      { label: 'Open ChatGPT', href: 'https://chatgpt.com/' },
      { label: 'Open Claude', href: 'https://claude.ai/new' },
    ],
  },
  'claude-code': { links: [], open: 'Open Claude Code in your project folder.' },
  codex: { links: [], open: 'Open Codex in your project folder.' },
  'm365-cowork': {
    links: [{ label: 'Open Microsoft Copilot', href: 'https://copilot.cloud.microsoft/' }],
  },
  'm365-chat-tasks': {
    links: [{ label: 'Open Microsoft Copilot', href: 'https://copilot.cloud.microsoft/' }],
  },
  'm365-chat': {
    links: [{ label: 'Open Microsoft Copilot', href: 'https://copilot.cloud.microsoft/' }],
  },
};

/** The 3-line prompt holds an input only if it is one line of at most 100 characters. */
const INLINE_LIMIT = 100;

type WarningGroup = { steps: string[]; text: string };

/**
 * One line per kind of warning, naming the steps it applies to, in the same plain wording the
 * step cards use. Warnings about the whole workflow keep their full sentence.
 */
function groupWarnings(system: AgentSystem, warnings: Diagnostic[]): WarningGroup[] {
  const groups: WarningGroup[] = [];
  const byText = new Map<string, WarningGroup>();
  for (const diag of warnings) {
    const stepId = diag.scope.kind === 'step' ? diag.scope.stepId : undefined;
    const step = stepId ? system.steps.find((s) => s.id === stepId) : undefined;
    if (!step) {
      groups.push({ steps: [], text: diag.message });
      continue;
    }
    let group = byText.get(diag.short);
    if (!group) {
      const text = /[.!?]$/.test(diag.short) ? diag.short : `${diag.short}.`;
      group = { steps: [], text };
      byText.set(diag.short, group);
      groups.push(group);
    }
    const label = step.name.trim() || step.id;
    if (!group.steps.includes(label)) group.steps.push(label);
  }
  return groups;
}

type Variant = 'short' | 'full';

/**
 * Running a workflow means pasting its prompt into a chat. This dialog asks for the inputs
 * and the platform, copies the prompt, and then says what to do with it.
 */
export function RunDialog({
  system,
  platform,
  diagnostics,
  onPlatformChange,
  values,
  onChangeValues,
  hosted,
  editedFromHosted,
  sourceLabel,
  onShowExample,
  onCompare,
  onSwitchStarter,
  onSelectStep,
  onSelectInputs,
  onSelectOutput,
  onShowDetails,
  onClose,
}: {
  system: AgentSystem;
  platform: PlatformId;
  diagnostics: DiagnosticsResult;
  onPlatformChange: (next: PlatformId) => void;
  values: InputValues;
  onChangeValues: (next: InputValues) => void;
  /** Set when the workflow is on GitHub unmodified, which is when the 3-line prompt works. */
  hosted?: HostedWorkflowSource;
  /** The workflow came from GitHub or the starters and has edits that exist only here. */
  editedFromHosted: boolean;
  /** Where the workflow was loaded from, when it did not ship with the app. */
  sourceLabel?: string;
  /** Opens the packaged example run walkthrough when the workflow includes one. */
  onShowExample?: () => void;
  onCompare?: () => void;
  /** Switches to a fast practical starter (e.g. from The prover's fast-trial nudge). */
  onSwitchStarter?: (starterId: string) => void;
  /** Closes the dialog and jumps directly to a step with a validation error. */
  onSelectStep?: (stepId: string) => void;
  /** Closes the dialog and opens the Workflow inputs panel. */
  onSelectInputs?: () => void;
  /** Closes the dialog and opens the Workflow output panel. */
  onSelectOutput?: () => void;
  /** Closes the dialog and opens the Workflow details panel. */
  onShowDetails?: () => void;
  onClose: () => void;
}) {
  const [choice, setChoice] = useState<Variant | undefined>();
  const [urlStyle, setUrlStyle] = useState<PromptUrlStyle>('raw');
  const [copied, setCopied] = useState<'' | 'ok' | 'failed'>('');
  const [previewOpen, setPreviewOpen] = useState(false);
  // On a phone, focusing a field raises the keyboard over the copy button.
  const [focusFirstInput] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 761px)').matches,
  );

  const graph = useMemo(() => analyzeGraph(system), [system]);
  const validationErrors = diagnostics.validationErrors;
  const platformBlockers = diagnostics.errors.filter((d) => d.source === 'platform');
  const warningGroups = groupWarnings(system, diagnostics.warnings);
  const recommended = useMemo(() => recommendPlatforms(system), [system]);
  const profile = PLATFORMS[platform];
  const destination = DESTINATIONS[platform];
  const name = system.name || 'Untitled workflow';

  const fullPrompt = useMemo(
    () => (validationErrors.length ? '' : compileCompletePrompt(system, platform, values)),
    [system, platform, values, validationErrors.length],
  );
  const shortPrompt = useMemo(() => {
    if (!hosted || validationErrors.length) return undefined;
    const { promptUrl } = buildWorkflowPromptUrl(hosted.repo, hosted.ref, hosted.subdir, urlStyle);
    return compileShortPrompt(system, promptUrl, values);
  }, [hosted, validationErrors.length, urlStyle, system, values]);

  const fitsInline = (nextValues: InputValues) =>
    system.inputs.every((input) => {
      const raw = runInputText(input, nextValues).trim();
      return !raw.includes('\n') && raw.length <= INLINE_LIMIT;
    });
  const inputsFitInline = fitsInline(values);
  const runsInChat = platform === 'chatgpt-paid' || platform === 'claude-paid';
  // The 3-line prompt is the default only where it carries everything: a chat platform whose
  // page on GitHub is enough, and inputs short enough to travel inside it.
  const defaultVariant: Variant = shortPrompt && runsInChat && inputsFitInline ? 'short' : 'full';
  const variant: Variant = shortPrompt ? (choice ?? defaultVariant) : 'full';
  const prompt = variant === 'short' ? (shortPrompt ?? '') : fullPrompt;
  const canCopy = Boolean(prompt) && validationErrors.length === 0 && platformBlockers.length === 0;

  const pending = pendingChatInputs(system, values);
  const hasExplicitLong = system.inputs.some((input) => {
    if (input.source === 'attachment') return false;
    const explicit = Object.prototype.hasOwnProperty.call(values, input.id)
      ? values[input.id].trim()
      : '';
    return explicit.length > 0 && (explicit.includes('\n') || explicit.length > INLINE_LIMIT);
  });

  let what = '';
  if (shortPrompt && variant === 'short') {
    what = inputsFitInline
      ? 'Copies a 3-line prompt that points to this workflow on GitHub.'
      : hasExplicitLong
        ? 'Copies the short GitHub-link prompt with your input included verbatim.'
        : 'Copies the 3-line prompt. A long sample input is left as a placeholder so you can paste your own.';
  } else if (shortPrompt) {
    if (!inputsFitInline) {
      what = 'Copies the full prompt, because a long input does not fit in a 3-line prompt.';
    } else if (!runsInChat) {
      what = `Copies the full prompt, which carries the instructions for ${profile.shortName}.`;
    } else {
      what = 'Copies the full prompt.';
    }
  } else if (editedFromHosted && !validationErrors.length) {
    what =
      'Copies the full prompt. Your edits are not on GitHub, so the 3-line prompt is not offered.';
  }
  const other: Variant = variant === 'short' ? 'full' : 'short';
  const shortLabel = hasExplicitLong ? 'GitHub-link prompt' : '3-line prompt';

  const copy = async (text: string) => {
    if (!text || validationErrors.length > 0 || platformBlockers.length > 0) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied('ok');
    } catch {
      // The message points at the preview, so open it for selecting by hand.
      setCopied('failed');
      setPreviewOpen(true);
    }
  };

  const copyOther = () => {
    setChoice(other);
    void copy(other === 'short' ? (shortPrompt ?? '') : fullPrompt);
  };

  const choosePlatform = (next: PlatformId) => {
    onPlatformChange(next);
    setChoice(undefined);
    setCopied('');
  };

  const updateInput = (id: string, text: string) => {
    const nextValues = { ...values, [id]: text };
    onChangeValues(nextValues);
    setCopied('');
    // If editing pushes inputs past the inline limit, return to the safe default so pasted or
    // uploaded text is never dropped silently by a previously chosen 3-line prompt.
    if (inputsFitInline && !fitsInline(nextValues)) setChoice(undefined);
  };

  return (
    <Dialog titleId="run-dialog-title" wide className="run-dialog" onClose={onClose}>
      <div className="modal-head">
        <div>
          <h2 id="run-dialog-title">Run “{name}”</h2>
          {system.description.trim() && <p className="run-about">{system.description}</p>}
          {sourceLabel && (
            <p className="run-source">
              Loaded from <strong>{sourceLabel}</strong>. Review the prompt before you run it.
            </p>
          )}
          {onShowExample && hasExampleRun(system) && (
            <p className="run-example-link">
              <button type="button" className="link-btn" onClick={onShowExample}>
                See an example run
              </button>
              {onCompare && (
                <>
                  {' '}
                  ·{' '}
                  <button type="button" className="link-btn" onClick={onCompare}>
                    Compare with simple prompting
                  </button>
                </>
              )}
              {system.id === 'prover' && onSwitchStarter && (
                <span className="muted run-fast-nudge">
                  {' '}
                  · Want a 30–60s live trial first? Try{' '}
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => onSwitchStarter('write-a-story')}
                  >
                    Write a story
                  </button>{' '}
                  or{' '}
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => onSwitchStarter('prepare-meeting-minutes')}
                  >
                    Prepare meeting minutes
                  </button>
                  .
                </span>
              )}
            </p>
          )}
        </div>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      {system.inputs.map((input, index) => {
        const value = runInputText(input, values);
        const attachOnly = input.source === 'attachment';
        const optional = input.required === false;
        const hintId = `run-hint-${input.id}`;
        return (
          <div key={input.id} className="field">
            <div className="section-row">
              {attachOnly ? (
                <strong>{input.name}</strong>
              ) : (
                <label htmlFor={`run-input-${input.id}`}>
                  <span>{input.name}</span>
                </label>
              )}
              {!attachOnly && (
                <label className="file-chip">
                  Load a text file
                  <input
                    type="file"
                    hidden
                    accept=".txt,.md,.diff,.patch,.csv,.json,text/*"
                    onChange={async (event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (!file) return;
                      const text = await file.text();
                      updateInput(input.id, text);
                    }}
                  />
                </label>
              )}
            </div>
            {!attachOnly && (
              <textarea
                id={`run-input-${input.id}`}
                className="run-input"
                rows={value.includes('\n') || value.length > 120 ? 4 : 2}
                value={value}
                aria-describedby={pending.includes(input) ? hintId : undefined}
                placeholder={`Enter ${input.name.toLowerCase()}…`}
                data-autofocus={index === 0 && focusFirstInput ? '' : undefined}
                onChange={(event) => updateInput(input.id, event.target.value)}
              />
            )}
            {pending.includes(input) && (
              <span className="muted" id={hintId}>
                {optional ? 'Optional. ' : ''}
                {attachOnly ? 'Attach' : 'Paste or attach'} {input.name} in your chat message when
                you send the prompt.
              </span>
            )}
            {input.source === 'text-or-attachment' && !value.trim() && input.sample?.trim() && (
              <button
                className="small"
                type="button"
                onClick={() => updateInput(input.id, input.sample!)}
              >
                Use example
              </button>
            )}
          </div>
        );
      })}

      <label className="field">
        <span>Where will you run this?</span>
        <select
          value={platform}
          onChange={(event) => choosePlatform(event.target.value as PlatformId)}
        >
          {PLATFORM_ORDER.map((id) => (
            <option key={id} value={id}>
              {PLATFORMS[id].shortName}
            </option>
          ))}
        </select>
      </label>

      {validationErrors.length > 0 ? (
        <div className="finding-banner sev-hard" role="alert">
          <p>
            <strong>
              Fix {plural(validationErrors.length, 'problem')} before running this workflow:
            </strong>
          </p>
          <ul>
            {validationErrors.map((err, index) => (
              <li key={`${err.code}-${index}`}>
                {err.message}{' '}
                {err.scope.kind === 'step' &&
                  onSelectStep &&
                  (() => {
                    const stepId = err.scope.stepId;
                    const stepName = graph.stepById.get(stepId)?.name.trim();
                    return (
                      <button
                        type="button"
                        className="link-btn field-inline-link"
                        onClick={() => {
                          onClose();
                          onSelectStep(stepId);
                        }}
                      >
                        {stepName ? `Fix in ${stepName}` : 'Fix this step'}
                      </button>
                    );
                  })()}
                {err.scope.kind === 'input' && onSelectInputs && (
                  <button
                    type="button"
                    className="link-btn field-inline-link"
                    onClick={() => {
                      onClose();
                      onSelectInputs();
                    }}
                  >
                    Fix in Inputs
                  </button>
                )}
                {err.scope.kind === 'system' &&
                  (err.code === 'blank-output-name' || err.code === 'unknown-output-step') &&
                  onSelectOutput && (
                    <button
                      type="button"
                      className="link-btn field-inline-link"
                      onClick={() => {
                        onClose();
                        onSelectOutput();
                      }}
                    >
                      Fix in Output
                    </button>
                  )}
                {err.scope.kind === 'system' &&
                  err.code === 'blank-workflow-name' &&
                  onShowDetails && (
                    <button
                      type="button"
                      className="link-btn field-inline-link"
                      onClick={() => {
                        onClose();
                        onShowDetails();
                      }}
                    >
                      Fix in Details
                    </button>
                  )}
              </li>
            ))}
          </ul>
        </div>
      ) : platformBlockers.length > 0 ? (
        <div className="finding-banner sev-hard" role="alert">
          <strong>Won’t run on {profile.shortName}.</strong>{' '}
          {platformBlockers.map((f) => f.message).join(' ')}
          {recommended.best.length > 0 && (
            <div className="chip-row">
              {recommended.best.map((alt) => (
                <button
                  key={alt}
                  type="button"
                  className="small"
                  onClick={() => choosePlatform(alt)}
                >
                  Switch to {PLATFORMS[alt].shortName}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        warningGroups.length > 0 && (
          <div className="finding-banner sev-warning">
            {warningGroups.map((group, index) => (
              <p key={index}>
                {group.steps.length > 0 && <strong>{group.steps.join(', ')}: </strong>}
                {group.text}
              </p>
            ))}
          </div>
        )
      )}

      {profile.setupStep && validationErrors.length === 0 && platformBlockers.length === 0 && (
        <p className="run-setup" role="note">
          <WarningIcon size={18} />
          <strong>{profile.setupStep.before}</strong>
        </p>
      )}

      <div className="run-actions">
        <button
          type="button"
          className="primary run-copy"
          disabled={!canCopy}
          onClick={() => void copy(prompt)}
        >
          Copy prompt
        </button>
        {fullPrompt && (
          <button
            type="button"
            disabled={!canCopy}
            onClick={() => downloadText(`${system.id}-${platform}.md`, fullPrompt, 'text/markdown')}
          >
            Download .md
          </button>
        )}
      </div>

      {what && validationErrors.length === 0 && platformBlockers.length === 0 && (
        <p className="run-what">
          {what}{' '}
          {shortPrompt && (
            <button type="button" className="link-btn" disabled={!canCopy} onClick={copyOther}>
              Copy the {other === 'short' ? shortLabel : 'full prompt'} instead
            </button>
          )}
        </p>
      )}

      {copied === 'ok' && (
        <div className="next-step" role="status">
          <strong>Copied. Next:</strong>
          <ol className="next-steps">
            <li>
              {destination.open}
              {destination.links.map((link, index) => (
                <span key={link.href}>
                  {index > 0 && ' or '}
                  <a href={link.href} target="_blank" rel="noreferrer">
                    {link.label} ↗
                  </a>
                </span>
              ))}
            </li>
            {profile.setupStep ? (
              <li>
                <strong>{profile.setupStep.step}</strong>
              </li>
            ) : (
              profile.setupNote && <li>{profile.setupNote}</li>
            )}
            <li>
              {pending.some((input) => input.required !== false)
                ? 'Paste the prompt and include the required inputs in the same message before sending.'
                : 'Paste the prompt and send it.'}
            </li>
          </ol>
        </div>
      )}
      {copied === 'failed' && (
        <div className="finding-banner sev-warning" role="status">
          Your browser blocked copying. Select the text in the preview below
          {fullPrompt ? ', or use Download .md.' : '.'}
        </div>
      )}

      {prompt && (
        <details
          className="inspector-fold run-preview"
          open={previewOpen}
          onToggle={(event) => setPreviewOpen(event.currentTarget.open)}
        >
          <summary>
            Preview prompt ({plural(prompt.split('\n').length, 'line')}
            {variant === 'full' ? `, for ${profile.shortName}` : ''})
          </summary>
          {shortPrompt && (
            <div className="preview-switch">
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setChoice(other);
                  setCopied('');
                }}
              >
                {other === 'full'
                  ? `Switch to full prompt (${plural(fullPrompt.split('\n').length, 'line')})`
                  : `Switch to ${shortLabel}`}
              </button>
            </div>
          )}
          <pre className="code-preview" aria-label="Compiled prompt">
            {prompt}
          </pre>
        </details>
      )}

      {shortPrompt && variant === 'short' && (
        <details className="inspector-fold run-advanced">
          <summary>Advanced</summary>
          <label className="field fold-body">
            <span>The 3-line prompt links to</span>
            <select
              value={urlStyle}
              onChange={(event) => {
                setUrlStyle(event.target.value as PromptUrlStyle);
                setCopied('');
              }}
            >
              <option value="raw">The raw Markdown file (recommended)</option>
              <option value="tree">The page on GitHub</option>
            </select>
          </label>
          <p className="muted field-hint">
            The raw file avoids GitHub plugin stalls on ChatGPT Work and works directly in Claude.
          </p>
        </details>
      )}
    </Dialog>
  );
}
