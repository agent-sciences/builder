import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentSystem, RepoIndex } from '../core/schema.ts';
import {
  ALL_STARTERS,
  DEFAULT_STARTER_REPO,
  DEFAULT_STARTER_REF,
  STARTER_CATALOG,
} from '../core/starters.ts';
import { draftSubtitle, repoDraftKey, starterDraftKey, type DraftRecord } from './drafts.ts';
import { ChecksIcon, type ChecksState } from './ChecksChip.tsx';
import { CheckIcon, CloseIcon } from './icons.tsx';

/** A GitHub repository's list of workflows, as loaded from its `index.json`. */
export type LoadedCatalog = {
  repo: string;
  ref: string;
  index: RepoIndex;
};

/** One workflow in a list, whichever catalog it comes from. */
type NavItem = {
  key: string;
  name: string;
  group?: string;
  open: () => void;
};

type NavSection = { label?: string; items: NavItem[] };

const draftName = (record: DraftRecord) => record.system.name || 'Untitled workflow';

/** The built-in starters and a loaded repository are both catalogs, so both become NavItems. */
function starterItems(onStarter: (workflow: AgentSystem) => void): NavItem[] {
  return STARTER_CATALOG.workflows.flatMap((entry) => {
    const workflow = ALL_STARTERS.find((starter) => starter.id === entry.id);
    if (!workflow) return [];
    return [
      {
        key: starterDraftKey(entry.id),
        name: entry.name,
        group: entry.group,
        open: () => onStarter(workflow),
      },
    ];
  });
}

function repoItems(catalog: LoadedCatalog, onCatalog: (path: string) => void): NavItem[] {
  return catalog.index.workflows.map((entry) => ({
    key: repoDraftKey(catalog.repo, catalog.ref, entry.path),
    name: entry.name,
    group: entry.group,
    open: () => onCatalog(entry.path),
  }));
}

/** Ungrouped workflows first, then one section per group, in the order groups first appear. */
function sections(items: NavItem[]): NavSection[] {
  const result: NavSection[] = [{ items: [] }];
  for (const item of items) {
    if (!item.group) {
      result[0].items.push(item);
      continue;
    }
    let section = result.find((s) => s.label === item.group);
    if (!section) {
      section = { label: item.group, items: [] };
      result.push(section);
    }
    section.items.push(item);
  }
  return result.filter((section) => section.items.length > 0);
}

function ItemButton({
  name,
  note,
  edited = false,
  active,
  onClick,
}: {
  name: string;
  note?: string;
  edited?: boolean;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={'menu-item' + (active ? ' active' : '')}
      aria-current={active ? 'true' : undefined}
      onClick={onClick}
    >
      <span className="menu-item-mark">{active && <CheckIcon size={14} />}</span>
      <span className="menu-item-name">
        {name}
        {note && <small>{note}</small>}
      </span>
      {edited && <span className="edited-dot">Edited</span>}
    </button>
  );
}

/** Controls that leave the top bar on a narrow screen and are offered here instead. */
export type MenuTools = {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onRename: () => void;
  onShare: () => void;
  shareDisabled: boolean;
  checks: ChecksState;
  onChecks: () => void;
  /** Set when the workflow has local edits that can be reset. */
  onReset?: () => void;
};

/**
 * The menu behind the workflow title: opening a workflow of your own or starting a blank one,
 * then every workflow the user can switch to (a loaded repository, the starters, their own
 * drafts), then the open workflow's details. It replaces a permanent sidebar, which is where
 * switching files sits in most editors.
 */
export function TitleMenu({
  catalog,
  drafts,
  ownDrafts,
  activeKey,
  sourceLabel,
  essayUrl,
  tools,
  onStarter,
  onDraft,
  onCatalog,
  onRemoveDraft,
  onBlank,
  onOpen,
  onDetails,
  onClose,
}: {
  catalog?: LoadedCatalog;
  /** All saved drafts, used to mark edited starters and repository workflows. */
  drafts: Record<string, DraftRecord>;
  /** Drafts with no list of their own: blank, file-loaded and direct-link drafts. */
  ownDrafts: DraftRecord[];
  activeKey: string;
  /** Where the open workflow was loaded from, when it did not ship with the app. */
  sourceLabel?: string;
  essayUrl?: string;
  /** Left out when there is no workflow on screen for these to act on. */
  tools?: MenuTools;
  onStarter: (workflow: AgentSystem) => void;
  onDraft: (record: DraftRecord) => void;
  onCatalog: (path: string) => void;
  onRemoveDraft: (key: string) => void;
  onBlank: () => void;
  onOpen: () => void;
  /** Left out when there is no workflow on screen to show the details of. */
  onDetails?: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // A group opens by itself when the active workflow is inside it; after that the user decides.
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const node = ref.current;
    const first =
      node?.querySelector<HTMLElement>('.menu-item[aria-current]') ??
      node?.querySelector<HTMLElement>('.menu-list .menu-item');
    first?.focus({ preventScroll: true });
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (node && !node.contains(target) && !target.closest('.title-switch')) onClose();
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [onClose]);

  /** Every choice closes the menu first, so the page is settled before it acts. */
  const choose = (action: () => void) => () => {
    onClose();
    // Focus goes back to the title, so a dialog opened from here returns it there on closing.
    document.querySelector<HTMLElement>('.title-switch')?.focus();
    action();
  };

  // The official catalog includes the bundled starters. Show each matching revision once.
  const repositoryWorkflows = catalog && {
    ...catalog,
    index: {
      ...catalog.index,
      workflows: catalog.index.workflows.filter(
        (entry) =>
          catalog.repo.toLowerCase() !== DEFAULT_STARTER_REPO ||
          catalog.ref !== DEFAULT_STARTER_REF ||
          !STARTER_CATALOG.workflows.some(
            (starter) => starter.path === entry.path && starter.revision === entry.revision,
          ),
      ),
    },
  };

  const list = (heading: string, items: NavItem[]): ReactNode => (
    <div className="menu-list" role="group" aria-label={heading}>
      <div className="menu-heading">{heading}</div>
      {sections(items).map((section) => {
        const buttons = section.items.map((item) => (
          <ItemButton
            key={item.key}
            name={item.name}
            edited={Boolean(drafts[item.key])}
            active={activeKey === item.key}
            onClick={choose(item.open)}
          />
        ));
        if (!section.label) return buttons;
        const label = section.label;
        const holdsActive = section.items.some((item) => item.key === activeKey);
        return (
          <details
            key={label}
            className="group-fold"
            open={openGroups[label] ?? holdsActive}
            onToggle={(event) => {
              const open = event.currentTarget.open;
              setOpenGroups((prev) => (prev[label] === open ? prev : { ...prev, [label]: open }));
            }}
          >
            <summary>
              {label} ({section.items.length})
            </summary>
            {buttons}
          </details>
        );
      })}
    </div>
  );

  return (
    <div
      ref={ref}
      className="title-menu"
      role="dialog"
      aria-label="Workflows"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
          document.querySelector<HTMLElement>('.title-switch')?.focus();
        }
      }}
    >
      {sourceLabel && <p className="menu-source muted">From {sourceLabel}</p>}

      {tools && (
        <div className="menu-tools">
          <button type="button" className="menu-tool tool-phone" onClick={choose(tools.onChecks)}>
            <span className={`menu-tool-status sev-${tools.checks.severity}`}>
              <ChecksIcon severity={tools.checks.severity} />
            </span>
            {tools.checks.full}
            {tools.checks.also && ` · ${tools.checks.also.text}`}
          </button>
          <div className="menu-tool-row">
            <button
              type="button"
              className="menu-tool tool-narrow"
              disabled={!tools.canUndo}
              onClick={tools.onUndo}
            >
              Undo
            </button>
            <button
              type="button"
              className="menu-tool tool-narrow"
              disabled={!tools.canRedo}
              onClick={tools.onRedo}
            >
              Redo
            </button>
            <button type="button" className="menu-tool tool-phone" onClick={choose(tools.onRename)}>
              Rename
            </button>
            <button
              type="button"
              className="menu-tool tool-phone"
              disabled={tools.shareDisabled}
              onClick={choose(tools.onShare)}
            >
              Share
            </button>
          </div>
          {tools.onReset && (
            <button type="button" className="menu-tool tool-narrow" onClick={choose(tools.onReset)}>
              Reset my edits
            </button>
          )}
        </div>
      )}

      <div className="menu-actions">
        <button type="button" className="menu-item" onClick={choose(onOpen)}>
          <span className="menu-item-mark" />
          <span className="menu-item-name">Load your own…</span>
        </button>
        <button type="button" className="menu-item" onClick={choose(onBlank)}>
          <span className="menu-item-mark" />
          <span className="menu-item-name">New blank workflow</span>
        </button>
      </div>

      {repositoryWorkflows &&
        repositoryWorkflows.index.workflows.length > 0 &&
        list(
          `${repositoryWorkflows.index.name} (${repositoryWorkflows.repo})`,
          repoItems(repositoryWorkflows, onCatalog),
        )}
      {list(STARTER_CATALOG.name, starterItems(onStarter))}

      {ownDrafts.length > 0 && (
        <div className="menu-list" role="group" aria-label="Your drafts">
          <div className="menu-heading">Your drafts</div>
          {ownDrafts.map((record) => (
            <div key={record.key} className="draft-item-row">
              <ItemButton
                name={draftName(record)}
                note={draftSubtitle(record.origin)}
                active={activeKey === record.key}
                onClick={choose(() => onDraft(record))}
              />
              <button
                type="button"
                className="icon-btn draft-delete-btn"
                aria-label={`Delete draft ${draftName(record)}`}
                title="Delete draft"
                onClick={choose(() => onRemoveDraft(record.key))}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      {onDetails && (
        <div className="menu-actions">
          <button type="button" className="menu-item" onClick={choose(onDetails)}>
            <span className="menu-item-mark" />
            <span className="menu-item-name">Workflow details</span>
          </button>
        </div>
      )}

      <div className="menu-foot">
        {essayUrl && <a href={essayUrl}>Read the essay</a>}
        <a href="https://agent-sciences.org" target="_blank" rel="noreferrer">
          Agent Sciences
        </a>
      </div>
    </div>
  );
}
