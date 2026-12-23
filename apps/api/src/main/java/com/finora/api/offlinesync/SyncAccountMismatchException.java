package com.finora.api.offlinesync;

/**
 * The batch names another account than the session's as the owner of its queue,
 * so nothing in it is processed and no receipt is written.
 *
 * <p>The answer carries nothing about the named account: whether it exists is
 * never looked up.
 */
public class SyncAccountMismatchException extends RuntimeException {

    static final String CODE = "SYNC_ACCOUNT_MISMATCH";

    public SyncAccountMismatchException() {
        super("Estas alterações pertencem a outra conta. Nada foi aplicado.");
    }
}
