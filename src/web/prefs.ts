import { DEFAULT_PLATFORM, PLATFORMS, type PlatformId } from '../core/platforms.ts';

const STORAGE_PLATFORM = 'agent-systems:v2:platform';
const STORAGE_ALSO_CHECK = 'agent-systems:v2:also-check';
/** Earlier builds stored a multi-selection; its first entry becomes the chosen platform. */
const LEGACY_STORAGE_PLATFORMS = 'agent-systems:v2:platforms';

function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === 'string' && value in PLATFORMS;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Ignore storage errors. */
  }
}

/** The one platform the user said they will run on. */
export function loadPlatform(): PlatformId {
  const saved = read(STORAGE_PLATFORM);
  if (isPlatformId(saved)) return saved;
  try {
    const legacy = JSON.parse(read(LEGACY_STORAGE_PLATFORMS) ?? 'null') as unknown;
    if (Array.isArray(legacy)) {
      const first = legacy.find(isPlatformId);
      if (first) return first;
    }
  } catch {
    /* Ignore an unreadable legacy value. */
  }
  return DEFAULT_PLATFORM;
}

export function savePlatform(platform: PlatformId): void {
  write(STORAGE_PLATFORM, platform);
}

/** Other platforms an author wants a workflow checked against before sharing it. */
export function loadAlsoCheck(): PlatformId[] {
  try {
    const parsed = JSON.parse(read(STORAGE_ALSO_CHECK) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter(isPlatformId) : [];
  } catch {
    return [];
  }
}

export function saveAlsoCheck(platforms: PlatformId[]): void {
  write(STORAGE_ALSO_CHECK, JSON.stringify(platforms));
}
