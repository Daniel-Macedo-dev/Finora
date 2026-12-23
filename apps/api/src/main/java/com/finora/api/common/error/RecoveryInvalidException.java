package com.finora.api.common.error;

/**
 * A recovery that did not happen. It carries no reason on purpose: every cause
 * gets the same answer.
 */
public class RecoveryInvalidException extends RuntimeException {

    public RecoveryInvalidException() {
        super("Usuário ou código de recuperação inválidos.");
    }
}
