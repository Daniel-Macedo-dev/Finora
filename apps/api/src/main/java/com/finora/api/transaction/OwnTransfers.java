package com.finora.api.transaction;

import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.IntStream;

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

        private boolean canBeLeg() {
            return accountId != null && movesBetweenAccounts(method);
        }

        /** Only legs of the same day, currency and amount can pair. */
        private List<Object> group() {
            return List.of(date, currency, amount.stripTrailingZeros());
        }
    }

    /**
     * How many of each movement are a leg of a transfer, in the order given.
     * One income cancels one expense only, and the pairs are as many as the
     * movements allow.
     */
    public static long[] paired(List<Movement> movements) {
        long[] left = movements.stream().mapToLong(Movement::count).toArray();
        IntStream.range(0, left.length)
                .filter(i -> movements.get(i).canBeLeg())
                .boxed()
                .collect(Collectors.groupingBy(i -> movements.get(i).group()))
                .values()
                .forEach(group -> pair(movements, group, left));
        long[] paired = new long[left.length];
        for (int i = 0; i < left.length; i++) {
            paired[i] = movements.get(i).count() - left[i];
        }
        return paired;
    }

    /**
     * Takes the pairs of one group out of {@code left}, one at a time, always
     * between the two accounts with the most movements still unpaired (the
     * first in list order on a tie). Taking whatever fits first can leave the
     * middle account of a chain with only its own two sides, which never pair.
     */
    private static void pair(List<Movement> movements, List<Integer> group, long[] left) {
        Map<Long, Long> unpaired = new HashMap<>();
        group.forEach(i -> unpaired.merge(movements.get(i).accountId(), left[i], Long::sum));
        while (true) {
            int out = -1;
            int in = -1;
            long most = 0;
            for (int i : group) {
                for (int j : group) {
                    if (left[i] > 0 && left[j] > 0
                            && movements.get(i).isTransferTo(movements.get(j))) {
                        long both = unpaired.get(movements.get(i).accountId())
                                + unpaired.get(movements.get(j).accountId());
                        if (both > most) {
                            out = i;
                            in = j;
                            most = both;
                        }
                    }
                }
            }
            if (most == 0) {
                return;
            }
            left[out]--;
            left[in]--;
            unpaired.merge(movements.get(out).accountId(), -1L, Long::sum);
            unpaired.merge(movements.get(in).accountId(), -1L, Long::sum);
        }
    }
}
