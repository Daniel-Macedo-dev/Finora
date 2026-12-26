package com.finora.api.transaction;

import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.time.LocalDate;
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

    private static OwnTransfers.Movement movement(TransactionType type, Long account,
            PaymentMethod method, String amount, long count) {
        return new OwnTransfers.Movement(DAY, CurrencyCode.BRL, type, account, method,
                new BigDecimal(amount), count);
    }
}
