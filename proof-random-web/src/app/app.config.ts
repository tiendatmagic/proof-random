import { ApplicationConfig, ErrorHandler, provideBrowserGlobalErrorListeners } from '@angular/core';
import { NavigationError, provideRouter, withNavigationErrorHandler } from '@angular/router';

import {
  ChunkErrorHandler,
  isChunkLoadError,
  recoverFromChunkError
} from './core/utils/chunk-error.utils';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useClass: ChunkErrorHandler },
    provideRouter(
      routes,
      withNavigationErrorHandler((error: NavigationError) => {
        if (isChunkLoadError(error.error)) {
          recoverFromChunkError(error.url);
        }
      })
    )
  ]
};
