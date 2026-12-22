import { ErrorHandler, Injectable } from '@angular/core';

export const CHUNK_RELOAD_STORAGE_KEY = 'angular_web3_chunk_reload_at';
export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const CHUNK_LOAD_ERROR_PATTERN =
  /(failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|loading (?:css )?chunk .* failed|unable to preload css)/i;

export interface ChunkReloadDeps {
  storage?: Storage;
  assign?: (url: string) => void;
  reload?: () => void;
  now?: () => number;
}

function getErrorRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function isSafeRelativeUrl(url: string | undefined): url is string {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//');
}

export function isChunkLoadError(error: unknown): boolean {
  const visited = new Set<object>();
  let current: unknown = error;

  while (current !== null && current !== undefined) {
    if (typeof current === 'string') {
      return CHUNK_LOAD_ERROR_PATTERN.test(current);
    }

    const record = getErrorRecord(current);
    if (!record || visited.has(record)) {
      return false;
    }
    visited.add(record);

    if (record['name'] === 'ChunkLoadError') {
      return true;
    }

    if (typeof record['message'] === 'string' && CHUNK_LOAD_ERROR_PATTERN.test(record['message'])) {
      return true;
    }

    current = record['rejection'] ?? record['cause'] ?? record['originalError'];
  }

  return false;
}

export function recoverFromChunkError(targetUrl?: string, deps: ChunkReloadDeps = {}): boolean {
  if (typeof window === 'undefined' && !deps.assign && !deps.reload) {
    return false;
  }

  const now = deps.now ?? (() => Date.now());
  const storage = deps.storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
  const assign = deps.assign ?? ((url: string) => window.location.assign(url));
  const reload = deps.reload ?? (() => window.location.reload());
  const currentTime = now();

  if (storage) {
    try {
      const rawLastReload = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
      if (rawLastReload !== null) {
        const lastReloadAt = Number(rawLastReload);
        if (Number.isFinite(lastReloadAt) && currentTime - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS) {
          return false;
        }
      }
      storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(currentTime));
    } catch {
      // Proceed with reload if storage is unavailable or blocked.
    }
  }

  if (isSafeRelativeUrl(targetUrl)) {
    assign(targetUrl);
  } else {
    reload();
  }

  return true;
}

@Injectable()
export class ChunkErrorHandler implements ErrorHandler {
  handleError(error: unknown): void {
    if (isChunkLoadError(error) && recoverFromChunkError()) {
      return;
    }

    console.error(error);
  }
}
