import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  ChunkErrorHandler,
  isChunkLoadError,
  recoverFromChunkError
} from './chunk-error.utils';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, value);
    }
  };
}

describe('chunk-error.utils', () => {
  afterEach(() => {
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  describe('isChunkLoadError', () => {
    it('detects dynamic import errors across browsers and bundlers', () => {
      expect(
        isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://example.com/chunk.js'))
      ).toBe(true);
      expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
      expect(isChunkLoadError(new TypeError('error loading dynamically imported module'))).toBe(true);
      expect(isChunkLoadError(new Error('Loading chunk 42 failed.'))).toBe(true);
      expect(isChunkLoadError(new Error('Loading CSS chunk styles failed.'))).toBe(true);
      expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/app.css'))).toBe(true);

      const chunkError = new Error('Something went wrong');
      chunkError.name = 'ChunkLoadError';
      expect(isChunkLoadError(chunkError)).toBe(true);
    });

    it('unwraps nested rejection, cause, and originalError fields', () => {
      const inner = new TypeError('Failed to fetch dynamically imported module');
      expect(isChunkLoadError({ rejection: inner })).toBe(true);
      expect(isChunkLoadError({ cause: inner })).toBe(true);
      expect(isChunkLoadError({ originalError: inner })).toBe(true);
    });

    it('returns false for regular errors and empty values', () => {
      expect(isChunkLoadError(new Error('Network error'))).toBe(false);
      expect(isChunkLoadError(null)).toBe(false);
      expect(isChunkLoadError(undefined)).toBe(false);
      expect(isChunkLoadError({})).toBe(false);
    });
  });

  describe('recoverFromChunkError', () => {
    it('navigates to a safe relative targetUrl and stores reload timestamp', () => {
      const storage = createMemoryStorage();
      const assign = vi.fn();
      const reload = vi.fn();

      const recovered = recoverFromChunkError('/components/progress', {
        storage,
        assign,
        reload,
        now: () => 1_000_000
      });

      expect(recovered).toBe(true);
      expect(assign).toHaveBeenCalledWith('/components/progress');
      expect(reload).not.toHaveBeenCalled();
      expect(storage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBe('1000000');
    });

    it('calls reload when targetUrl is missing or not a safe relative path', () => {
      const storage = createMemoryStorage();
      const assign = vi.fn();
      const reload = vi.fn();

      expect(recoverFromChunkError(undefined, { storage, assign, reload, now: () => 1_000 })).toBe(true);
      expect(recoverFromChunkError('//evil.com/path', { storage, assign, reload, now: () => 1_000 + CHUNK_RELOAD_COOLDOWN_MS })).toBe(true);
      expect(
        recoverFromChunkError('https://evil.com/path', {
          storage,
          assign,
          reload,
          now: () => 1_000 + CHUNK_RELOAD_COOLDOWN_MS * 2
        })
      ).toBe(true);

      expect(assign).not.toHaveBeenCalled();
      expect(reload).toHaveBeenCalledTimes(3);
    });

    it('prevents infinite reload loops during cooldown and allows reload after cooldown expires', () => {
      const storage = createMemoryStorage({
        [CHUNK_RELOAD_STORAGE_KEY]: '5000'
      });
      const assign = vi.fn();
      const reload = vi.fn();

      expect(
        recoverFromChunkError('/about', {
          storage,
          assign,
          reload,
          now: () => 5000 + CHUNK_RELOAD_COOLDOWN_MS - 1
        })
      ).toBe(false);
      expect(assign).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();

      expect(
        recoverFromChunkError('/about', {
          storage,
          assign,
          reload,
          now: () => 5000 + CHUNK_RELOAD_COOLDOWN_MS
        })
      ).toBe(true);
      expect(assign).toHaveBeenCalledWith('/about');
    });

    it('still reloads safely when storage throws', () => {
      const brokenStorage = {
        getItem: () => {
          throw new Error('SecurityError');
        },
        setItem: () => {
          throw new Error('SecurityError');
        }
      } as unknown as Storage;
      const reload = vi.fn();

      expect(recoverFromChunkError(undefined, { storage: brokenStorage, reload })).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });

  describe('ChunkErrorHandler', () => {
    it('logs non-chunk errors to console.error', () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const handler = new ChunkErrorHandler();
      const err = new Error('Regular runtime error');

      handler.handleError(err);

      expect(consoleSpy).toHaveBeenCalledWith(err);
    });

    it('logs chunk load error to console.error when recovery is throttled by cooldown', () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const handler = new ChunkErrorHandler();
      const err = new TypeError('Failed to fetch dynamically imported module');

      window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(Date.now()));
      handler.handleError(err);

      expect(consoleSpy).toHaveBeenCalledWith(err);
    });
  });
});
