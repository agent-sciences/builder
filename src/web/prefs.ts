import { DEFAULT_PLATFORM, PLATFORMS, type PlatformId } from '../core/platforms.ts';
import type { StorageLike } from './drafts.ts';

export const STORAGE_PLATFORM = 'agent-systems:v3:platform';
export const STORAGE_ALSO_CHECK = 'agent-systems:v3:also-check';
/** Earlier v2 builds used v2 keys; read them as one-way fallbacks when v3 keys are absent. */
const LEGACY_V2_PLATFORM = 'agent-systems:v2:platform';
const LEGACY_V2_PLATFORMS = 'agent-systems:v2:platforms';
const LEGACY_V2_ALSO_CHECK = 'agent-systems:v2:also-check';

function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === 'string' && value in PLATFORMS;
}

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

function read(key: string, storage: StorageLike | undefined): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string, storage: StorageLike | undefined): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    /* Ignore storage errors. */
  }
}

/** The one platform the user said they will run on. */
export function loadPlatform(storage: StorageLike | undefined = defaultStorage()): PlatformId {
  const saved = read(STORAGE_PLATFORM, storage);
  if (isPlatformId(saved)) return saved;

  const legacySingle = read(LEGACY_V2_PLATFORM, storage);
  if (isPlatformId(legacySingle)) return legacySingle;

  try {
    const legacy = JSON.parse(read(LEGACY_V2_PLATFORMS, storage) ?? 'null') as unknown;
    if (Array.isArray(legacy)) {
      const first = legacy.find(isPlatformId);
      if (first) return first;
    }
  } catch {
    /* Ignore an unreadable legacy value. */
  }
  return DEFAULT_PLATFORM;
}

export function savePlatform(
  platform: PlatformId,
  storage: StorageLike | undefined = defaultStorage(),
): void {
  write(STORAGE_PLATFORM, platform, storage);
}

/** Other platforms an author wants a workflow checked against before sharing it. */
export function loadAlsoCheck(storage: StorageLike | undefined = defaultStorage()): PlatformId[] {
  const raw = read(STORAGE_ALSO_CHECK, storage) ?? read(LEGACY_V2_ALSO_CHECK, storage);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter(isPlatformId) : [];
  } catch {
    return [];
  }
}

export function saveAlsoCheck(
  platforms: PlatformId[],
  storage: StorageLike | undefined = defaultStorage(),
): void {
  write(STORAGE_ALSO_CHECK, JSON.stringify(platforms), storage);
}
