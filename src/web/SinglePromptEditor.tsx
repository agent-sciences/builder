import { useState } from 'react';
import type { SinglePromptExample } from '../core/schema.ts';

export function SinglePromptEditor({
  example,
  workflowModel,
  onSave,
}: {
  example?: SinglePromptExample;
  workflowModel?: string;
  onSave: (value?: SinglePromptExample) => void;
}) {
  const [editing, setEditing] = useState(false);
  const hasOutput = Boolean(example?.output.trim());

  if (editing) {
    return (
      <form
        className="single-prompt-form"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const output = String(data.get('output')).trim();
          if (!output) {
            const field = event.currentTarget.elements.namedItem('output') as HTMLTextAreaElement;
            field.setCustomValidity('Enter the single-prompt answer.');
            field.reportValidity();
            return;
          }
          const model = String(data.get('model')).trim();
          const expected = workflowModel?.trim();
          if (!model || (expected && model !== expected)) {
            const field = event.currentTarget.elements.namedItem('model') as HTMLInputElement;
            field.setCustomValidity(
              expected
                ? `Use a recording from ${expected} to compare these answers.`
                : 'Enter the model used for the recording.',
            );
            field.reportValidity();
            return;
          }
          const prompt = String(data.get('prompt')).trim();
          onSave({
            output,
            model,
            ...(example?.image && output === example.output && { image: example.image }),
            ...(prompt && { prompt }),
            ...(data.has('excerpt') && { excerpt: true }),
          });
          setEditing(false);
        }}
      >
        <label className="field">
          <span>Single-prompt answer</span>
          <textarea
            name="output"
            defaultValue={example?.output}
            required
            maxLength={20000}
            onInput={(event) => event.currentTarget.setCustomValidity('')}
            rows={5}
            placeholder="Paste the answer from a fresh chat using the example input."
            autoFocus
          />
        </label>
        <label className="field">
          <span>Prompt used (optional)</span>
          <textarea name="prompt" defaultValue={example?.prompt} maxLength={20000} rows={2} />
        </label>
        <label className="field">
          <span>Single-prompt model</span>
          <input
            name="model"
            defaultValue={example?.model}
            placeholder={workflowModel}
            required
            maxLength={120}
            onInput={(event) => event.currentTarget.setCustomValidity('')}
          />
        </label>
        <label className="check">
          <input type="checkbox" name="excerpt" defaultChecked={example?.excerpt} />
          This answer is an excerpt
        </label>
        <div className="row-tight">
          <button type="submit" className="primary small">
            Save answer
          </button>
          <button type="button" className="subtle small" onClick={() => setEditing(false)}>
            Cancel
          </button>
          {hasOutput && (
            <button
              type="button"
              className="subtle small"
              onClick={() => {
                onSave(undefined);
                setEditing(false);
              }}
            >
              Remove answer
            </button>
          )}
        </div>
      </form>
    );
  }

  return (
    <div>
      <button type="button" className="small" onClick={() => setEditing(true)}>
        {hasOutput ? 'Edit single-prompt answer' : 'Add single-prompt answer'}
      </button>
    </div>
  );
}
