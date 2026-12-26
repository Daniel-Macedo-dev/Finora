package com.finora.api.transaction;

import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;

/**
 * Transfers between a person's own accounts.
 *
 * <p>There is no transfer entity: a transfer is recorded as an expense and an
 * income. Both sides of one carry a transfer method, the same day, currency and
 * amount, and two different accounts.
 */
public final class OwnTransfers {

    private OwnTransfers() {
    }

    /**
     * {@code count} identical movements of one day on one account.
     *
     * @param accountId null when no account settles it, which is never a leg
     * @param method null when unknown, which is never a leg
     * @param amount unsigned: {@code type} carries the direction
     */
    public record Movement(LocalDate date, CurrencyCode currency, TransactionType type,
            Long accountId, PaymentMethod method, BigDecimal amount, long count) {

        private boolean isTransferTo(Movement income) {
            return type == TransactionType.EXPENSE
                    && income.type == TransactionType.INCOME
                    && movesBetweenAccounts(method)
                    && movesBetweenAccounts(income.method)
                    && date.equals(income.date)
                    && currency == income.currency
                    && amount.compareTo(income.amount) == 0
                    && accountId != null
                    && income.accountId != null
                    && !accountId.equals(income.accountId);
        }

        private static boolean movesBetweenAccounts(PaymentMethod method) {
            return method == PaymentMethod.PIX || method == PaymentMethod.BANK_TRANSFER;
        }
    }

    /**
     * How many of each movement are a leg of a transfer, in the order given.
     * One income cancels one expense only.
     */
    public static long[] paired(List<Movement> movements) {
        long[] left = movements.stream().mapToLong(Movement::count).toArray();
        for (int out = 0; out < left.length; out++) {
            for (int in = 0; in < left.length; in++) {
                if (movements.get(out).isTransferTo(movements.get(in))) {
                    long pairs = Math.min(left[out], left[in]);
                    left[out] -= pairs;
                    left[in] -= pairs;
                }
            }
        }
        long[] paired = new long[left.length];
        for (int i = 0; i < left.length; i++) {
            paired[i] = movements.get(i).count() - left[i];
        }
        return paired;
    }
}
