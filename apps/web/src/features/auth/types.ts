export interface AuthUser {
  id: number
  displayName: string
  /** Shown verbatim: an account created before usernames may still look like an e-mail. */
  username: string
  hasRecoveryCode: boolean
  createdAt: string
}

export interface LoginRequest {
  username: string
  password: string
}

export interface RegisterRequest {
  displayName: string
  username: string
  password: string
}

/** The account just created, plus its recovery code, which the API sends only once. */
export interface RegisterResponse extends AuthUser {
  recoveryCode: string
}

export interface RecoverRequest {
  username: string
  recoveryCode: string
  newPassword: string
}

export interface RecoveryCodeRequest {
  currentPassword: string
}

export interface RecoveryCodeResponse {
  recoveryCode: string
}
