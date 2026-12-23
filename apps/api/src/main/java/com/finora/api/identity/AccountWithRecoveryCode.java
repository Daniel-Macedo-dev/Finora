package com.finora.api.identity;

/** A new or claimed account and its recovery code, readable only this once. */
record AccountWithRecoveryCode(User user, String recoveryCode) {

    /** The record's default text would carry the code into any log of it. */
    @Override
    public String toString() {
        return "AccountWithRecoveryCode[userId=" + user.getId() + "]";
    }
}
