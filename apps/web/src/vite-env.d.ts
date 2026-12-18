/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  /** Throwaway: which "Traço Vivo" signature variant to build ('A' or 'B'). */
  readonly VITE_FINORA_SIG?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
