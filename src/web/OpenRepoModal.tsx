import { useRef, useState } from 'react';
import { loadFromGitHub, parseGitHubLocation, type GitHubLoadResult } from '../core/github.ts';
import type { AgentSystem } from '../core/schema.ts';
import { parseSystemJson } from '../core/diagnostics.ts';
import { Dialog } from './Dialog.tsx';
import { CloseIcon } from './icons.tsx';

export function OpenRepoModal({
  onClose,
  onLoadedRepo,
  onLoadedFile,
}: {
  onClose: () => void;
  onLoadedRepo: (result: GitHubLoadResult) => void;
  onLoadedFile: (system: AgentSystem, filename: string) => void;
}) {
  const [location, setLocation] = useState('');
  const [ref, setRef] = useState('');
  const [path, setPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  // A pasted link already says which branch and folder it means; show what was understood.
  const parsed = location.trim() ? parseGitHubLocation(location) : null;
  const understood = parsed
    ? [parsed.repo, ref.trim() || parsed.ref, path.trim() || parsed.path]
        .filter(Boolean)
        .join(' › ')
    : '';

  async function submitRepo(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const result = await loadFromGitHub({
        repo: location.trim(),
        ref: ref.trim() || undefined,
        path: path.trim() || undefined,
      });
      onLoadedRepo(result);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog titleId="open-repo-title" onClose={onClose}>
      <div className="modal-head">
        <h2 id="open-repo-title">Load your own workflow</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      <form onSubmit={submitRepo} className="stack">
        <label className="field">
          <span>GitHub link, or owner/repo</span>
          <input
            data-autofocus
            placeholder="https://github.com/owner/repo"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
        </label>
        <p className="muted field-help">
          {understood
            ? `Opens ${understood}.`
            : 'Paste a link to a public repository or to one workflow’s folder. A repository that holds several workflows opens as a list.'}
        </p>

        <details className="inspector-fold">
          <summary>Advanced</summary>
          <div className="row fold-body">
            <label className="field">
              <span>Branch or commit</span>
              <input
                placeholder={parsed?.ref ?? 'main'}
                value={ref}
                onChange={(e) => setRef(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Folder</span>
              <input
                placeholder={parsed?.path ?? 'e.g. write-a-story'}
                value={path}
                onChange={(e) => setPath(e.target.value)}
              />
            </label>
          </div>
        </details>

        {error && (
          <div className="finding-banner sev-hard" role="alert">
            {error}
          </div>
        )}

        <div className="row">
          <button type="submit" className="primary" disabled={loading || !location.trim()}>
            {loading ? 'Opening…' : 'Open'}
          </button>
          <span className="muted">or</span>
          <button type="button" onClick={() => fileRef.current?.click()}>
            Choose a file from this computer
          </button>
          <button type="button" className="subtle" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>

      <input
        ref={fileRef}
        type="file"
        hidden
        accept=".json,application/json"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            const text = await f.text();
            const loaded = parseSystemJson(text);
            onLoadedFile(loaded, f.name);
            onClose();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
      />
    </Dialog>
  );
}
