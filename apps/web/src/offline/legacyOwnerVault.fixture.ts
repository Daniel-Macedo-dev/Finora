import type { EncryptedVault } from './vaultCrypto'

/**
 * A stored record sealed by the build in which the vault owner was
 * `{ id, displayName, email }`. It is a literal on purpose: readers of today must
 * open exactly what was written then, so it must never be generated again.
 *
 * Synthetic content only. Offline password: `senha-local-segura`. Owner:
 * `{ id: 7, displayName: 'Dona Antiga', email: 'antiga@example.test' }`, with one
 * queued goal ("Reserva").
 */
export const LEGACY_OWNER_VAULT: EncryptedVault = {
  vaultSchemaVersion: 2,
  dataSchemaVersion: 3,
  kdf: 'PBKDF2-HMAC-SHA-256',
  iterations: 310000,
  salt: 'lChpiOsPcw3sXXv2NbyBGw==',
  iv: 'f3sQLRaA536UNgj8',
  ciphertext:
    'WYn/FAt1VNYmteAMgOCCf+piv+w3PgkUUUSh+54fNos3zZN6nmaJjKWs00YcFwZBcZgNyJXOeGaxsoIFHLv9e6Zf5R5Z9WT9kF3kGR2J9sJRPe5QTr9DwW+a5SduealUiQ4YgYA0QDF75T0w73lz9z+LyWGWAn2sHUN9S+o4QWndcFB96vTFiXGgi6egfel8tc0z2SUfFlvj7uh3U9rljJUy6HRSdzfuqUSBjDsH1vViylE8hapTRhNOmCGDqv1d9+K08xbEpLL5fUwiYf2Rrv7kpf2CD6M6iupdQwWdjj30Hu96v5I8DWohIC8HX3UKC6QVZNf9KtWZPWIcydPsH0ojn9DbvXr1z9mUCqHebGQwK6dIlyp2WwGyGuZGHvV4DjwJ51fFJG+MbHSzy4OjNT2oIJ2NygJ+pEWeInjTChlvzzb5EcZLj21t2+vxB/Xn5JdtyOV7VqxiCr3QrrMqJ0SxFiM987MGbE8PelyaEA20pqcTgMSxNUyRqwlr6ogPWEvmcWKfj2HBJLcMA/AynFCkILFXpxXb2b0q22lTJDNuxJvP8J+vzchAEH9i61BbF5eJ2OT8LiU4BPk/Qw5mMe4/Sgx9zHVP34/0+g17lFIeTdh/yVejATDv97BBS3bceNLTOKetVY/AlwJrjnZ4orZKeXb/FzILsxZqejHag/82S3EQPX5IWNhvJaPCxOHkv3VLZJiUP4LYdN8VH2Be1RwSAZxBpbrQeK9+Ah23pF4UcDAFAuG+sY7YXwq41p3sW3v/V3iqwTsY7Ohbtdimsivm4AB0Lj5jgewwG1hcwwpLRBvFbXT8hPdIOv3GgsowU0QxEAJzUrdulHqfWhOqGcxFnS1JhAPmFgMxGQi/fSNxd5GlEr2POoF2G0mXhQQ8dHkJmjdiCLPrkT01w1AZmVAFpXrXYaAelfRr7opGFRVgxnzLK3uGjikYKinM1SMw4eEtgReqdHzCscZTlX339dOJck2Vgm16R5TtVQ3Qk86+',
  createdAt: '2026-07-25T12:00:00.000Z',
  updatedAt: '2026-12-22T09:14:23.482Z',
}
