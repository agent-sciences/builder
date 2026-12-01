import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A modal dialog on the native <dialog> element. The browser moves focus into it, keeps focus
 * inside while it is open, closes it on Escape, and makes the page behind it inert. Focus goes
 * back to whatever opened it when it closes.
 */
export function Dialog({
  titleId,
  wide = false,
  className = '',
  onClose,
  children,
}: {
  /** ID of the heading that names the dialog. */
  titleId: string;
  wide?: boolean;
  /** An extra class, for a dialog with its own layout (the Run dialog is a sheet on a phone). */
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    // Remember what had focus before the dialog took it. Development mode runs this effect
    // twice, and by the second run focus is already inside the dialog.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !node.contains(active)) opener.current = active;
    if (!node.open) node.showModal();
    // A field marked data-autofocus takes focus first; otherwise the browser picks the first
    // control, which is the close button.
    node.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      // Only once the dialog has really left the page (not on a development-mode re-run).
      if (!node.isConnected) opener.current?.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={'modal' + (wide ? ' modal-wide' : '') + (className ? ` ${className}` : '')}
      aria-labelledby={titleId}
      onCancel={(event) => {
        // Escape: close through React straight away. The browser's own close event can lag
        // behind (a background tab delays it), which would leave the dialog shut but not gone.
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog element itself, outside its box.
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        const outside =
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom;
        if (outside) onClose();
      }}
    >
      <div className="modal-body">{children}</div>
    </dialog>
  );
}
