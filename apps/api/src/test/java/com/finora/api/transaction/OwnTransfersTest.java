package com.finora.api.transaction;

import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class OwnTransfersTest {

    private static final LocalDate DAY = LocalDate.of(2030, 1, 15);

    private static final OwnTransfers.Movement OUT = movement(
            TransactionType.EXPENSE, 1L, PaymentMethod.PIX, "400.00", 1);
    private static final OwnTransfers.Movement IN = movement(
            TransactionType.INCOME, 2L, PaymentMethod.BANK_TRANSFER, "400", 1);

    @Test
    void anExpenseAndAnIncomeBetweenTwoAccountsAreAPairInEitherOrder() {
        assertThat(OwnTransfers.paired(List.of(OUT, IN))).containsExactly(1, 1);
        assertThat(OwnTransfers.paired(List.of(IN, OUT))).containsExactly(1, 1);
    }

    @Test
    void anythingThatDiffersFromATransferIsNotAPair() {
        List<OwnTransfers.Movement> others = List.of(
                new OwnTransfers.Movement(DAY.plusDays(1), CurrencyCode.BRL,
                        TransactionType.INCOME, 2L, PaymentMethod.PIX, new BigDecimal("400"), 1),
                new OwnTransfers.Movement(DAY, CurrencyCode.USD,
                        TransactionType.INCOME, 2L, PaymentMethod.PIX, new BigDecimal("400"), 1),
                movement(TransactionType.EXPENSE, 2L, PaymentMethod.PIX, "400", 1),
                movement(TransactionType.INCOME, 1L, PaymentMethod.PIX, "400", 1),
                movement(TransactionType.INCOME, null, PaymentMethod.PIX, "400", 1),
                movement(TransactionType.INCOME, 2L, PaymentMethod.DEBIT, "400", 1),
                movement(TransactionType.INCOME, 2L, null, "400", 1),
                movement(TransactionType.INCOME, 2L, PaymentMethod.PIX, "399.99", 1));

        assertThat(others).allSatisfy(other ->
                assertThat(OwnTransfers.paired(List.of(OUT, other))).containsExactly(0, 0));
    }

    @Test
    void anExpenseWithNoAccountOrAnotherMethodIsNotALeg() {
        assertThat(OwnTransfers.paired(List.of(
                movement(TransactionType.EXPENSE, null, PaymentMethod.PIX, "400", 1), IN)))
                .containsExactly(0, 0);
        assertThat(OwnTransfers.paired(List.of(
                movement(TransactionType.EXPENSE, 1L, PaymentMethod.CASH, "400", 1), IN)))
                .containsExactly(0, 0);
    }

    @Test
    void oneIncomeCancelsOneExpenseOnly() {
        assertThat(OwnTransfers.paired(List.of(OUT, OUT, IN))).containsExactly(1, 0, 1);
        assertThat(OwnTransfers.paired(List.of(
                movement(TransactionType.EXPENSE, 1L, PaymentMethod.PIX, "400", 3),
                movement(TransactionType.INCOME, 2L, PaymentMethod.PIX, "400", 2))))
                .containsExactly(2, 2);
    }

    @Test
    void aChainOfTwoTransfersIsTwoPairsInEveryOrder() {
        assertEverythingPairedInEveryOrder(List.of(
                expense(1L, 1), income(2L, 1),
                expense(2L, 1), income(3L, 1)));
    }

    @Test
    void aCircleOfThreeTransfersIsThreePairsInEveryOrder() {
        assertEverythingPairedInEveryOrder(List.of(
                expense(1L, 1), income(2L, 1),
                expense(2L, 1), income(3L, 1),
                expense(3L, 1), income(1L, 1)));
    }

    @Test
    void identicalMovementsPairAsManyTimesAsTheirCountAllows() {
        assertEverythingPairedInEveryOrder(List.of(
                expense(1L, 2), expense(2L, 1),
                income(2L, 2), income(3L, 1)));
    }

    @Test
    void theSameAccountNeverPairsAndOneIncomeStillServesOneExpense() {
        assertThat(OwnTransfers.paired(List.of(expense(1L, 2), income(1L, 2))))
                .containsExactly(0, 0);
        assertThat(OwnTransfers.paired(List.of(expense(1L, 1), expense(3L, 1), income(2L, 1))))
                .containsExactly(1, 0, 1);
    }

    /** Against Hall's bound: no account can pair its own two sides. */
    @Test
    void theNumberOfPairsIsTheLargestPossibleForAnyCounts() {
        for (int combination = 0; combination < 1 << 12; combination++) {
            List<OwnTransfers.Movement> movements = new ArrayList<>();
            long expenses = 0;
            long incomes = 0;
            long busiest = 0;
            for (int account = 0; account < 3; account++) {
                int out = combination >> (4 * account) & 3;
                int in = combination >> (4 * account + 2) & 3;
                movements.add(expense((long) account, out));
                movements.add(income((long) account, in));
                expenses += out;
                incomes += in;
                busiest = Math.max(busiest, out + in);
            }
            long largest = Math.min(Math.min(expenses, incomes), expenses + incomes - busiest);

            long[] paired = OwnTransfers.paired(movements);

            long pairedExpenses = 0;
            long pairedIncomes = 0;
            for (int i = 0; i < paired.length; i++) {
                assertThat(paired[i]).isBetween(0L, movements.get(i).count());
                if (movements.get(i).type() == TransactionType.EXPENSE) {
                    pairedExpenses += paired[i];
                } else {
                    pairedIncomes += paired[i];
                }
            }
            assertThat(pairedExpenses).as("%s", movements).isEqualTo(largest);
            assertThat(pairedIncomes).as("%s", movements).isEqualTo(largest);
        }
    }

    private static void assertEverythingPairedInEveryOrder(
            List<OwnTransfers.Movement> movements) {
        for (List<OwnTransfers.Movement> order : orders(movements)) {
            assertThat(OwnTransfers.paired(order)).as("%s", order).containsExactly(
                    order.stream().mapToLong(OwnTransfers.Movement::count).toArray());
        }
    }

    private static <T> List<List<T>> orders(List<T> items) {
        if (items.isEmpty()) {
            return List.of(List.of());
        }
        List<List<T>> orders = new ArrayList<>();
        for (int first = 0; first < items.size(); first++) {
            List<T> rest = new ArrayList<>(items);
            T head = rest.remove(first);
            for (List<T> tail : orders(rest)) {
                List<T> order = new ArrayList<>(List.of(head));
                order.addAll(tail);
                orders.add(order);
            }
        }
        return orders;
    }

    private static OwnTransfers.Movement expense(Long account, long count) {
        return movement(TransactionType.EXPENSE, account, PaymentMethod.PIX, "400", count);
    }

    private static OwnTransfers.Movement income(Long account, long count) {
        return movement(TransactionType.INCOME, account, PaymentMethod.PIX, "400", count);
    }

    private static OwnTransfers.Movement movement(TransactionType type, Long account,
            PaymentMethod method, String amount, long count) {
        return new OwnTransfers.Movement(DAY, CurrencyCode.BRL, type, account, method,
                new BigDecimal(amount), count);
    }
}
