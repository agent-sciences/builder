import type { ReactNode } from 'react';
import type { ComponentIconKind } from '../core/components.ts';

/** Small line icons drawn on a 16px grid. They take the colour of the text around them. */
function Icon({ size = 16, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

type IconProps = { size?: number };

/**
 * The Agent Sciences mark: three peaks, one over two. It is a filled shape on its own grid
 * (566 by 495), drawn in the colour of the text around it; `width` is in CSS pixels.
 */
export const BrandMark = ({ width = 14 }: { width?: number }) => (
  <svg
    className="brand-glyph"
    width={width}
    height={(width * 495) / 566}
    viewBox="0 0 566 495"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M283 0l135 233h-79l-56-97-56 97h-79zM135 262l135 233h-79l-56-97-56 97H0zM431 262l135 233h-79l-56-97-56 97h-79z" />
  </svg>
);

export const ChevronDownIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 6l4 4 4-4" />
  </Icon>
);

export const PencilIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10.8 2.7l2.5 2.5-7.4 7.4-3.1.6.6-3.1z" />
  </Icon>
);

export const UndoIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6 3.5l-3 3 3 3" />
    <path d="M3 6.5h6.2a3.3 3.3 0 010 6.6H7" />
  </Icon>
);

export const RedoIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10 3.5l3 3-3 3" />
    <path d="M13 6.5H6.8a3.3 3.3 0 000 6.6H9" />
  </Icon>
);

export const PlayIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5.2 3.4v9.2l7.2-4.6z" fill="currentColor" />
  </Icon>
);

export const CheckIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3.5 8.6l3 3 6-7" />
  </Icon>
);

export const WarningIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 2.6l6 10.4H2z" />
    <path d="M8 6.6v3" />
    <path d="M8 11.3v.1" />
  </Icon>
);

export const BlockedIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="8" r="5.6" />
    <path d="M4.1 4.1l7.8 7.8" />
  </Icon>
);

export const CloseIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 4l8 8" />
    <path d="M12 4l-8 8" />
  </Icon>
);

export const GripIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="6" cy="4.2" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="10" cy="4.2" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="6" cy="8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="10" cy="8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="6" cy="11.8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="10" cy="11.8" r="0.9" fill="currentColor" stroke="none" />
  </Icon>
);

/** Minimalist monochrome agent head echoing the AMS essay's robot marks. */
export const AgentIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 2.4v2.1" />
    <circle cx="8" cy="2.1" r="0.9" fill="currentColor" stroke="none" />
    <rect x="2.8" y="4.7" width="10.4" height="8.5" rx="2.4" />
    <circle cx="6.2" cy="8.9" r="0.95" fill="currentColor" stroke="none" />
    <circle cx="9.8" cy="8.9" r="0.95" fill="currentColor" stroke="none" />
  </Icon>
);

/** Minimalist monochrome person glyph for human checkpoint ("Ask me") steps. */
export const PersonIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="5.5" r="2.3" />
    <path d="M3.4 13.6c.5-2.5 2.3-3.7 4.6-3.7s4.1 1.2 4.6 3.7" />
  </Icon>
);

/** Compact document preview glyph for "See example output". */
export const ExampleIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4.2 2.4h5.3l2.8 2.8v8.4H4.2z" />
    <path d="M9.3 2.5v2.8h2.8" />
    <path d="M6.2 8.2h3.6M6.2 10.6h2.6" />
  </Icon>
);

export const CompareIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="1.8" y="3" width="12.4" height="10" rx="1.5" />
    <path d="M8 3v10" />
  </Icon>
);

/** Compact branch glyph for the floating step action pill. */
export const BranchIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="4.5" cy="4" r="1.5" />
    <circle cx="4.5" cy="12" r="1.5" />
    <circle cx="11.5" cy="12" r="1.5" />
    <path d="M4.5 5.5v5M4.5 7.5h4.5a2.5 2.5 0 012.5 2.5v.5" />
  </Icon>
);

/** Compact duplicate glyph for the floating step action pill. */
export const CopyIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="5.4" y="5.4" width="7.8" height="7.8" rx="1.6" />
    <path d="M10.4 5.4V4a1.4 1.4 0 00-1.4-1.4H4A1.4 1.4 0 002.6 4v5A1.4 1.4 0 004 10.4h1.4" />
  </Icon>
);

/** Compact trash glyph for the floating step action pill. */
export const TrashIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3 4.6h10" />
    <path d="M6.2 4.6V3.4A1 1 0 017.2 2.4h1.6a1 1 0 011 1v1.2" />
    <path d="M4.6 4.6l.6 8.1a1.2 1.2 0 001.2 1.1h3.2a1.2 1.2 0 001.2-1.1l.6-8.1" />
  </Icon>
);

/**
 * 20x20 mini-topology icons matching DESIGN.md and ams.md's rooms-and-links visual grammar:
 * agents that can communicate are linked; isolated agents sit in separate boxes with no link.
 */
export function TopologyIcon({ kind, size = 18 }: { kind: ComponentIconKind; size?: number }) {
  return (
    <svg
      className="icon topo-icon"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-icon={kind}
    >
      {kind === 'single' && <circle cx="10" cy="10" r="4.6" />}
      {kind === 'unusual' && (
        <>
          <circle cx="4.2" cy="10" r="2" fill="currentColor" stroke="none" />
          <path d="M6 9L13.5 4.5M6 10h7.5M6 11l7.5 4.5" />
          <circle cx="15.5" cy="4.2" r="1.5" />
          <circle cx="15.5" cy="10" r="1.5" />
          <circle cx="15.5" cy="15.8" r="1.5" />
        </>
      )}
      {kind === 'parallel' && (
        <>
          <rect x="2.2" y="4.2" width="4.2" height="11.6" rx="1.3" />
          <rect x="7.9" y="4.2" width="4.2" height="11.6" rx="1.3" />
          <rect x="13.6" y="4.2" width="4.2" height="11.6" rx="1.3" />
          <circle cx="4.3" cy="10" r="1" fill="currentColor" stroke="none" />
          <circle cx="10" cy="10" r="1" fill="currentColor" stroke="none" />
          <circle cx="15.7" cy="10" r="1" fill="currentColor" stroke="none" />
        </>
      )}
      {kind === 'angles' && (
        <>
          <rect x="2.2" y="4.2" width="4.2" height="11.6" rx="1.3" />
          <rect x="7.9" y="4.2" width="4.2" height="11.6" rx="1.3" />
          <rect x="13.6" y="4.2" width="4.2" height="11.6" rx="1.3" />
          <circle cx="4.3" cy="8.2" r="0.95" fill="currentColor" stroke="none" />
          <path d="M9.1 10h1.8M10 9.1v1.8" strokeWidth="1.3" />
          <path d="M14.8 11.8h1.8" strokeWidth="1.4" />
        </>
      )}
      {kind === 'split-map' && (
        <>
          <rect x="7.2" y="2.2" width="5.6" height="3.8" rx="1" />
          <path d="M10 6v2.2M4.3 10.6V8.6h11.4v2" />
          <rect x="2.2" y="11.2" width="4.2" height="6.2" rx="1.1" />
          <rect x="7.9" y="11.2" width="4.2" height="6.2" rx="1.1" />
          <rect x="13.6" y="11.2" width="4.2" height="6.2" rx="1.1" />
        </>
      )}
      {kind === 'synthesize' && (
        <>
          <path d="M4.2 3.4L8 8.2M10 3v5M15.8 3.4L12 8.2" />
          <rect x="5" y="8.6" width="10" height="8" rx="2.4" />
          <circle cx="8.2" cy="12.6" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="11.8" cy="12.6" r="1.1" fill="currentColor" stroke="none" />
        </>
      )}
      {kind === 'team' && (
        <>
          <path d="M10 6.8L5.8 13.2M10 6.8l4.2 6.4M7.1 14.3h5.8" strokeWidth="1.3" />
          <circle cx="10" cy="4.8" r="2.1" />
          <circle cx="4.8" cy="14.3" r="2.1" />
          <circle cx="15.2" cy="14.3" r="2.1" />
        </>
      )}
      {kind === 'debate' && (
        <>
          <circle cx="4.4" cy="10" r="2.2" />
          <circle cx="15.6" cy="10" r="2.2" />
          <path d="M7.6 8h4.8l-1.5-1.5" strokeWidth="1.35" />
          <path d="M12.4 12H7.6l1.5 1.5" strokeWidth="1.35" />
        </>
      )}
      {kind === 'choose' && (
        <>
          <path d="M4.2 3.5l4.2 4.3M10 3v4.3M15.8 3.5l-4.2 4.3" />
          <path d="M10 7.4l3 3-3 3-3-3z" />
          <path d="M10 13.4v4M8.2 15.8L10 17.6l1.8-1.8" />
        </>
      )}
      {kind === 'human' && (
        <>
          <circle cx="8.2" cy="6.4" r="2.4" />
          <path d="M3.6 15.8c.5-2.7 2.4-4 4.6-4s4.1 1.3 4.6 4" />
          <path d="M15.2 6v5M17.5 6v5" strokeWidth="1.7" />
        </>
      )}
      {kind === 'check' && (
        <>
          <path d="M3.2 5.2v9.6" strokeDasharray="2 2" />
          <rect x="6.4" y="4.2" width="10.8" height="11.6" rx="2.4" />
          <path d="M9.1 10.2l2 2 3.5-4" />
        </>
      )}
      {kind === 'counterfactual' && (
        <>
          <path d="M4.2 7.2h8.2a3.2 3.2 0 010 6.4H7.2" />
          <path d="M6.4 5l-2.4 2.2 2.4 2.2" />
          <path d="M9.4 11.4l-2.4 2.2 2.4 2.2" />
          <circle cx="15.8" cy="5.2" r="1.4" fill="currentColor" stroke="none" />
        </>
      )}
    </svg>
  );
}
