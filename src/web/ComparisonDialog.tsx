import type { ExampleImage, SinglePromptExample } from '../core/schema.ts';
import { Dialog } from './Dialog.tsx';
import { CloseIcon } from './icons.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';

export function ComparisonDialog({
  workflowOutput,
  workflowModel,
  workflowImage,
  singlePrompt,
  onClose,
}: {
  workflowOutput: string;
  workflowModel: string;
  workflowImage?: ExampleImage;
  singlePrompt: SinglePromptExample;
  onClose: () => void;
}) {
  const panes = [
    {
      id: 'with-system-title',
      title: 'With the system',
      details: workflowModel,
      output: workflowOutput,
      image: workflowImage,
    },
    {
      id: 'without-system-title',
      title: 'Without the system',
      output: singlePrompt.output,
      image: singlePrompt.image,
      details: [singlePrompt.model, singlePrompt.excerpt && 'Excerpt'].filter(Boolean).join(' · '),
    },
  ];
  return (
    <Dialog
      titleId="comparison-title"
      wide
      className="example-dialog comparison-dialog"
      onClose={onClose}
    >
      <div className="modal-head">
        <h2 id="comparison-title">Compare with simple prompting</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className="comparison-columns">
        {panes.map(({ id, title, details, output, image }) => (
          <section key={id} className="example-card" aria-labelledby={id} tabIndex={0}>
            <h3 id={id}>{title}</h3>
            {details && <p className="muted example-meta">{details}</p>}
            {image && (
              <img
                className="example-image"
                src={`data:image/webp;base64,${image.webp}`}
                alt={image.alt}
              />
            )}
            <SafeMarkdown text={output} />
          </section>
        ))}
      </div>
    </Dialog>
  );
}
