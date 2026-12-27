import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
// Its `popstate` listener has to be added before the router's (Dialog is lazy).
import './components/dialogBusy'
import { BrowserRouter } from 'react-router-dom'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import '@fontsource-variable/inter/index.css'
import './index.css'
import './kit.css'
import App from './App'
import { ApiError } from './lib/api'
import { keepFreshAfterChange } from './lib/freshAfterChange'
import { AUTH_ME_KEY } from './features/auth/api'
import { LoadingCards } from './components/states'
import { AppErrorBoundary, ScreenErrorBoundary } from './components/ErrorBoundaries'
import { rootErrorOptions } from './components/rootErrorOptions'
import { watchSystemTheme } from './lib/theme'
import { PwaProvider } from './pwa/PwaProvider'
import { ConnectionProvider, createQueryClient } from './offline/connection'
import { VaultProvider } from './offline/VaultProvider'
import { keepSettingsCached } from './offline/queryPersistence'

const queryClient: QueryClient = createQueryClient({
  onQueryError: (error) => {
    // A 401 on any protected query means the server session ended: reset the
    // authenticated-user state so RequireAuth redirects to login. A network
    // failure is NOT treated as logged-out.
    if (error instanceof ApiError && error.isUnauthenticated) {
      queryClient.setQueryData(AUTH_ME_KEY, null)
    }
  },
  queries: {
    staleTime: 30_000,
    // Client/validation errors will not change on retry; network glitches might.
    retry: (failureCount, error) => {
      if (error instanceof ApiError && error.status < 500) {
        return false
      }
      return failureCount < 2
    },
  },
})

// Production never builds ['settings'] with the 5 min default: the outbox reads
// the observed base currency from it while the vault is unlocked.
keepSettingsCached(queryClient)
keepFreshAfterChange(queryClient)

watchSystemTheme()

createRoot(document.getElementById('root')!, rootErrorOptions).render(
  <StrictMode>
    {/* Last resort: only a failing provider gets this far. */}
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ConnectionProvider>
          <VaultProvider>
            <PwaProvider>
              <BrowserRouter>
                {/* Below the providers, so a failing shell leaves the vault as it is. */}
                <ScreenErrorBoundary>
                  <Suspense fallback={<LoadingCards count={3} height={120} />}>
                    <App />
                  </Suspense>
                </ScreenErrorBoundary>
              </BrowserRouter>
            </PwaProvider>
          </VaultProvider>
        </ConnectionProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  </StrictMode>,
)
