import { useEffect, useMemo, useState } from 'react';
import { encodeShareFragment, type AgentSystem } from '../core/schema.ts';
import { analyzeGraph } from '../core/graph.ts';
import {
  buildBundleZip,
  buildGitHubBundle,
  buildMultiWorkflowRepo,
  buildUploadUrl,
  mergeRepoIndex,
  parseGitHubLocation,
  validateSubdir,
  type PromptUrlStyle,
} from '../core/github.ts';
import { PLATFORMS } from '../core/platforms.ts';
import type { DiagnosticsResult } from '../core/diagnostics.ts';
import { Dialog } from './Dialog.tsx';
import { downloadBytes, downloadText } from './download.ts';
import { CloseIcon } from './icons.tsx';
import { plural } from './text.ts';
import type { LoadedCatalog } from './TitleMenu.tsx';

const DEFAULT_STUDIO_URL = 'https://agent-sciences.github.io/builder/';

function defaultStudioBaseUrl(): string {
  if (typeof window === 'undefined') return DEFAULT_STUDIO_URL;
  const host = window.location.hostname.toLowerCase();
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
    return DEFAULT_STUDIO_URL;
  }
  return `${window.location.origin}${window.location.pathname}`;
}

/** Where the workflow was opened from, used to prefill where it will be published. */
export type ShareOrigin = {
  repo: string;
  ref: string;
  subdir: string;
};

export function ShareModal({
  system,
  diagnostics,
  origin,
  loadedCatalog,
  onShowChecks,
  onSelectStep,
  onSelectInputs,
  onSelectOutput,
  onShowDetails,
  onClose,
}: {
  system: AgentSystem;
  diagnostics: DiagnosticsResult;
  origin?: ShareOrigin;
  /** Closes this dialog and opens the platform checks. */
  onShowChecks?: () => void;
  /** Closes this dialog and jumps to a step with a validation error. */
  onSelectStep?: (stepId: string) => void;
  /** Closes this dialog and opens Workflow inputs. */
  onSelectInputs?: () => void;
  /** Closes this dialog and opens Workflow output. */
  onSelectOutput?: () => void;
  /** Closes this dialog and opens Workflow details. */
  onShowDetails?: () => void;
  /** A repository whose list of workflows is already loaded, if any. */
  loadedCatalog?: LoadedCatalog;
  onClose: () => void;
}) {
  const [publishOpen, setPublishOpen] = useState(Boolean(origin));
  const [repoInput, setRepoInput] = useState(origin?.repo ?? '');
  const [ref, setRef] = useState(origin?.ref || 'main');
  const [useSubfolder, setUseSubfolder] = useState(origin ? origin.subdir !== '' : true);
  const [subdir, setSubdir] = useState(origin?.subdir || system.id);
  const [urlStyle, setUrlStyle] = useState<PromptUrlStyle>('raw');
  const [linkStatus, setLinkStatus] = useState('');
  const [status, setStatus] = useState('');
  const [precomputedLink, setPrecomputedLink] = useState('');
  const [precomputedLinkError, setPrecomputedLinkError] = useState('');

  const graph = useMemo(() => analyzeGraph(system), [system]);
  const validationErrors = diagnostics.validationErrors;
  const studioBaseUrl = defaultStudioBaseUrl();

  // Precompute the compressed `#z=` link asynchronously so clicking "Copy link" can write to
  // the clipboard synchronously inside the user gesture (required by Safari/WebKit).
  useEffect(() => {
    if (validationErrors.length > 0) {
      setPrecomputedLink('');
      setPrecomputedLinkError('');
      return;
    }
    let cancelled = false;
    void encodeShareFragment(system, studioBaseUrl)
      .then((url) => {
        if (!cancelled) {
          setPrecomputedLink(url);
          setPrecomputedLinkError('');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPrecomputedLink('');
          setPrecomputedLinkError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [system, studioBaseUrl, validationErrors.length]);

  // Sharing is where a problem on another platform starts to matter, so it is said here too.
  const checkedGroups = [
    {
      platformId: diagnostics.primaryPlatform,
      items: diagnostics.primary.filter((d) => d.source !== 'validation'),
    },
    ...diagnostics.also.map((entry) => ({
      platformId: entry.platformId,
      items: entry.diagnostics,
    })),
  ];
  const platformProblems = checkedGroups
    .map((check) => {
      const problems = check.items.filter((d) => d.severity !== 'info');
      const worst = problems.find((d) => d.severity === 'error') ?? problems[0];
      return { name: PLATFORMS[check.platformId].shortName, problems, worst };
    })
    .filter((entry) => entry.worst);

  const parsedRepo = repoInput.trim() ? parseGitHubLocation(repoInput) : null;
  const repo = parsedRepo?.repo ?? '';
  const branch = ref.trim() || 'main';
  const folder = useSubfolder ? subdir.trim() || system.id : '';
  const folderError = useSubfolder ? validateSubdir(folder) : undefined;

  const handleRepoChange = (nextValue: string) => {
    setRepoInput(nextValue);
    setStatus('');
    // A pasted link may already name the branch and folder.
    const parsed = nextValue.trim() ? parseGitHubLocation(nextValue) : null;
    if (parsed?.ref) setRef(parsed.ref);
    if (parsed?.path) {
      setUseSubfolder(true);
      setSubdir(parsed.path);
    }
  };

  const bundle = useMemo(() => {
    if (validationErrors.length > 0 || folderError) return undefined;
    try {
      return buildGitHubBundle(system, {
        repo,
        ref: branch,
        subdir: folder,
        studioBaseUrl,
        promptUrlStyle: urlStyle,
      });
    } catch {
      return undefined;
    }
  }, [system, validationErrors.length, folderError, repo, branch, folder, studioBaseUrl, urlStyle]);

  const fallbackJson = useMemo(() => JSON.stringify(system, null, 2) + '\n', [system]);
  const createRepoUrl =
    bundle?.createRepoUrl ??
    `https://github.com/new?name=${encodeURIComponent(system.id)}&description=${encodeURIComponent(system.description.slice(0, 200))}`;

  // When the workflow is going into a repository whose list of workflows is already loaded,
  // that list is regenerated with this one added or replaced, so nobody edits it by hand.
  const updatedIndex = useMemo(() => {
    if (!bundle || !loadedCatalog || !folder) return undefined;
    const sameRepo =
      repo.toLowerCase() === loadedCatalog.repo.toLowerCase() && branch === loadedCatalog.ref;
    if (!sameRepo) return undefined;
    return mergeRepoIndex(loadedCatalog.index, bundle.indexEntry);
  }, [bundle, loadedCatalog, repo, branch, folder]);

  const folderPrefix = folder ? `${folder}/` : '';
  const zipName = `${system.id}-for-github.zip`;
  const ready = Boolean(bundle && repo && !folderError);

  const copy = (text: string, done: (message: string) => void, message: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => done(message))
      .catch(() => done('Your browser blocked copying.'));
  };

  const handleCopyShareLink = () => {
    if (precomputedLinkError) {
      setLinkStatus(precomputedLinkError);
      return;
    }
    if (precomputedLink) {
      copy(precomputedLink, setLinkStatus, 'Link copied.');
      return;
    }
    void encodeShareFragment(system, studioBaseUrl)
      .then((link) => copy(link, setLinkStatus, 'Link copied.'))
      .catch((err) => setLinkStatus(err instanceof Error ? err.message : String(err)));
  };

  const downloadPackage = () => {
    if (!bundle) return;
    const files: Record<string, string | Uint8Array> = {
      [`${folderPrefix}README.md`]: bundle.readme,
      [`${folderPrefix}diagram.svg`]: bundle.svg,
      [`${folderPrefix}system.json`]: bundle.json,
    };
    if (bundle.exampleRunMd) files[`${folderPrefix}example-run.md`] = bundle.exampleRunMd;
    for (const [name, bytes] of Object.entries(bundle.exampleImages))
      files[folderPrefix + name] = bytes;
    if (updatedIndex) files['index.json'] = JSON.stringify(updatedIndex, null, 2) + '\n';
    downloadBytes(zipName, buildBundleZip(files));
    setStatus(`Downloaded ${zipName}.`);
  };

  const downloadNewCollection = () => {
    if (!bundle) return;
    const multi = buildMultiWorkflowRepo([system], {
      repo,
      ref: branch,
      studioBaseUrl,
      promptUrlStyle: urlStyle,
    });
    const wf = multi.workflows[system.id];
    const name = `${system.id}-new-collection.zip`;
    const files: Record<string, string | Uint8Array> = {
      'README.md': multi.rootReadme,
      'index.json': multi.indexJson,
      [`${system.id}/README.md`]: wf.readme,
      [`${system.id}/diagram.svg`]: wf.svg,
      [`${system.id}/system.json`]: wf.json,
    };
    if (wf.exampleRunMd) files[`${system.id}/example-run.md`] = wf.exampleRunMd;
    for (const [name, bytes] of Object.entries(wf.exampleImages))
      files[`${system.id}/${name}`] = bytes;
    downloadBytes(name, buildBundleZip(files));
    setStatus(`Downloaded ${name}.`);
  };

  const uploadWhat = folder ? (
    <>
      drag the <code>{folder}</code> folder
      {updatedIndex && (
        <>
          {' '}
          and <code>index.json</code>
        </>
      )}
    </>
  ) : bundle && Object.keys(bundle.exampleImages).length ? (
    <>drag all the files from the extracted package, including the example images</>
  ) : bundle?.exampleRunMd ? (
    <>
      drag <code>README.md</code>, <code>diagram.svg</code>, <code>system.json</code> and{' '}
      <code>example-run.md</code>
    </>
  ) : (
    <>
      drag <code>README.md</code>, <code>diagram.svg</code> and <code>system.json</code>
    </>
  );

  return (
    <Dialog titleId="share-title" wide onClose={onClose}>
      <div className="modal-head">
        <div>
          <span className="eyebrow">Share</span>
          <h2 id="share-title">{system.name || 'Untitled workflow'}</h2>
        </div>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      {validationErrors.length > 0 && (
        <div className="finding-banner sev-hard" role="alert">
          <p>
            <strong>Fix {plural(validationErrors.length, 'problem')} before sharing:</strong>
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
      )}

      {validationErrors.length === 0 && platformProblems.length > 0 && (
        <div
          className={
            'finding-banner share-checks sev-' +
            (platformProblems.some((entry) => entry.worst?.severity === 'error')
              ? 'hard'
              : 'warning')
          }
          role="status"
        >
          <p>
            <strong>People you share this with may hit these:</strong>
          </p>
          <ul>
            {platformProblems.map((entry) => (
              <li key={entry.name}>
                {!entry.worst?.message.includes(entry.name) && <strong>{entry.name}: </strong>}
                {entry.worst?.message}
                {entry.problems.length > 1 && ` (+${entry.problems.length - 1} more)`}
              </li>
            ))}
          </ul>
          {onShowChecks && (
            <button type="button" className="link-btn" onClick={onShowChecks}>
              Show platform checks
            </button>
          )}
        </div>
      )}
      <div className="share-choices">
        <section className="share-choice" aria-labelledby="share-link-title">
          <h3 id="share-link-title">Share a link to edit</h3>
          <p className="muted">
            Anyone with the link opens this workflow in Studio, where they can run it or change it.
            Nothing is uploaded: the workflow travels inside the link.
          </p>
          <button
            type="button"
            disabled={validationErrors.length > 0}
            onClick={handleCopyShareLink}
          >
            Copy link
          </button>
          {linkStatus && (
            <p className="status-text" role="status">
              {linkStatus}
            </p>
          )}
        </section>

        <section className="share-choice" aria-labelledby="share-publish-title">
          <h3 id="share-publish-title">Publish to GitHub so anyone can run it from chat</h3>
          <p className="muted">
            Puts a page on GitHub with the diagram and a 3-line prompt. Pasting that prompt into
            ChatGPT or Claude runs the workflow.
          </p>
          <button
            type="button"
            className={publishOpen ? '' : 'primary'}
            aria-expanded={publishOpen}
            aria-controls="share-publish-steps"
            disabled={validationErrors.length > 0}
            onClick={() => setPublishOpen((open) => !open)}
          >
            {publishOpen ? 'Hide the steps' : 'Publish to GitHub'}
          </button>
        </section>
      </div>

      {publishOpen && validationErrors.length === 0 && (
        <ol id="share-publish-steps" className="publish-steps">
          <li>
            <h3>Say where it will live</h3>
            <label className="field">
              <span>Your GitHub repository</span>
              <input
                data-autofocus
                placeholder="owner/repo, or a link to it"
                value={repoInput}
                onChange={(e) => handleRepoChange(e.target.value)}
              />
            </label>
            <p className="muted field-help">
              {repoInput.trim() && !repo ? (
                'That does not look like a GitHub repository. Use owner/repo or a github.com link.'
              ) : repo ? (
                <>
                  It will go in <code>{repo}</code>
                  {folder && !folderError && (
                    <>
                      , in a folder called <code>{folder}</code>
                    </>
                  )}
                  .
                  {updatedIndex &&
                    ` This repository already lists ${plural(loadedCatalog!.index.workflows.length, 'workflow')}; its list will be updated too.`}
                </>
              ) : (
                <>
                  No repository yet?{' '}
                  <a href={createRepoUrl} target="_blank" rel="noreferrer">
                    Create one on GitHub ↗
                  </a>{' '}
                  and add a README when it offers one, so there is something to upload into.
                </>
              )}
            </p>
            <details className="inspector-fold" open={Boolean(folderError) || undefined}>
              <summary>Advanced</summary>
              <div className="stack fold-body">
                <div className="row">
                  <label className="field field-compact">
                    <span>Branch</span>
                    <input value={ref} onChange={(e) => setRef(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Folder</span>
                    <input
                      value={subdir}
                      disabled={!useSubfolder}
                      onChange={(e) => setSubdir(e.target.value)}
                    />
                  </label>
                </div>
                {folderError && (
                  <div className="finding-banner sev-hard" role="alert">
                    {folderError}
                  </div>
                )}
                <label className="check">
                  <input
                    type="checkbox"
                    checked={useSubfolder}
                    onChange={(e) => setUseSubfolder(e.target.checked)}
                  />
                  <span>
                    Keep it in its own folder, so the repository can hold several workflows
                  </span>
                </label>
                <label className="field">
                  <span>Link used in the 3-line prompt</span>
                  <select
                    value={urlStyle}
                    onChange={(e) => setUrlStyle(e.target.value as PromptUrlStyle)}
                  >
                    <option value="raw">
                      The raw Markdown file (recommended for ChatGPT &amp; Claude)
                    </option>
                    <option value="tree">The GitHub page</option>
                  </select>
                </label>
                <div className="row">
                  <button
                    type="button"
                    className="small"
                    onClick={() =>
                      downloadText('system.json', bundle?.json ?? fallbackJson, 'application/json')
                    }
                  >
                    Download system.json only
                  </button>
                  <button
                    type="button"
                    className="small"
                    disabled={!ready}
                    onClick={downloadNewCollection}
                  >
                    Download a new collection, with a front page and list
                  </button>
                </div>
              </div>
            </details>
          </li>

          <li>
            <h3>Download the package</h3>
            <p className="muted">
              A zip with <code>{folderPrefix}README.md</code>,{' '}
              <code>{folderPrefix}diagram.svg</code>, <code>{folderPrefix}system.json</code>
              {bundle?.exampleRunMd && (
                <>
                  , and <code>{folderPrefix}example-run.md</code>
                </>
              )}
              {bundle &&
                Object.keys(bundle.exampleImages).length > 0 &&
                ', plus the example images'}
              {updatedIndex && (
                <>
                  , plus the updated <code>index.json</code>
                </>
              )}
              .
            </p>
            <button type="button" className="primary" disabled={!ready} onClick={downloadPackage}>
              Download .zip
            </button>
            {folderError ? (
              <span className="muted step-wait">Fix the folder path first.</span>
            ) : (
              !repo && <span className="muted step-wait">Enter the repository first.</span>
            )}
          </li>

          <li>
            <h3>Upload it</h3>
            <p className="muted">
              Unzip the download, open GitHub’s upload page, {uploadWhat} onto it, and commit. A
              brand-new, empty repository needs one commit first, such as a README.
            </p>
            {ready ? (
              <a
                className="button-link"
                href={buildUploadUrl(repo, branch)}
                target="_blank"
                rel="noreferrer"
              >
                Open GitHub’s upload page ↗
              </a>
            ) : (
              <button type="button" disabled>
                Open GitHub’s upload page ↗
              </button>
            )}
          </li>

          <li>
            <h3>Share the prompt</h3>
            <p className="muted">
              Once it is uploaded, anyone can paste this into ChatGPT or Claude.{' '}
              {ready && bundle && (
                <>
                  The page itself will be at{' '}
                  <a href={bundle.pageUrl} target="_blank" rel="noreferrer">
                    {bundle.pageUrl.replace('https://', '')}
                  </a>
                  .
                </>
              )}
            </p>
            {bundle && (
              <pre className="mini-code" aria-label="3-line prompt">
                {bundle.shortPrompt}
              </pre>
            )}
            <button
              type="button"
              disabled={!ready || !bundle}
              onClick={() => bundle && copy(bundle.shortPrompt, setStatus, '3-line prompt copied.')}
            >
              Copy the 3-line prompt
            </button>
          </li>
        </ol>
      )}

      {publishOpen && bundle && (
        <details className="inspector-fold share-preview">
          <summary>Preview the GitHub page (README.md)</summary>
          <pre className="code-preview">{bundle.readme}</pre>
        </details>
      )}

      {status && (
        <p className="status-text" role="status">
          {status}
        </p>
      )}
    </Dialog>
  );
}
