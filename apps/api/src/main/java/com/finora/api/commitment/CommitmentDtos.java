package com.finora.api.commitment;

import com.finora.api.category.CategoryType;
import com.finora.api.transaction.PaymentMethod;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import com.finora.api.common.money.CurrencyTotals;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;

public final class CommitmentDtos {

    private CommitmentDtos() {
    }

    public record CommitmentRequest(
            @NotBlank(message = "Informe a descrição.")
            @Size(max = 200, message = "A descrição pode ter no máximo 200 caracteres.")
            String description,

            @NotNull(message = "Informe o valor.")
            @Positive(message = "O valor deve ser maior que zero.")
            @Digits(integer = 12, fraction = 2, message = "Use no máximo 2 casas decimais.")
            BigDecimal amount,

            @NotNull(message = "Informe a categoria.")
            Long categoryId,

            @NotNull(message = "Informe a recorrência.")
            CommitmentCadence cadence,

            @Min(value = 1, message = "O dia de vencimento deve estar entre 1 e 31.")
            @Max(value = 31, message = "O dia de vencimento deve estar entre 1 e 31.")
            Integer dueDay,

            @NotNull(message = "Informe a data de início.")
            LocalDate startDate,

            LocalDate endDate,

            Boolean active,

            PaymentMethod paymentMethod,

            /** Defaults to MANUAL when omitted (backward compatible). */
            ExecutionMode executionMode,

            /** Defaults to PROJECTION_ONLY when omitted (backward compatible). */
            RecurrenceTarget targetKind,

            /** Required for ACCOUNT_TRANSACTION targets. */
            Long accountId,

            /** Required for CREDIT_CARD_PURCHASE targets. */
            Long creditCardId,

            @Min(value = 1, message = "O número de parcelas deve estar entre 1 e 120.")
            @Max(value = 120, message = "O número de parcelas deve estar entre 1 e 120.")
            Integer installmentCount,

            /**
             * ISO code this commitment settles in.
             *
             * <p>For an account or card target the currency belongs to that
             * destination and an explicitly different code is rejected. A
             * projection-only commitment may name any supported currency;
             * omitting it means the user's base currency.
             */
            String currency) {
    }

    /** Maps a legacy CREDIT definition to a real card; only the target changes. */
    public record MapLegacyCreditRequest(
            @NotNull(message = "Escolha o cartão que receberá as compras deste recorrente.")
            Long creditCardId,

            @NotNull(message = "Informe o número de parcelas.")
            @Min(value = 1, message = "O número de parcelas deve estar entre 1 e 120.")
            @Max(value = 120, message = "O número de parcelas deve estar entre 1 e 120.")
            Integer installmentCount,

            @NotNull(message = "Escolha o modo de execução.")
            ExecutionMode executionMode) {
    }

    public record CommitmentCategory(Long id, String name, CategoryType type) {
    }

    public record CommitmentResponse(
            Long id,
            String description,
            BigDecimal amount,
            CommitmentCategory category,
            CommitmentCadence cadence,
            Integer dueDay,
            LocalDate startDate,
            LocalDate endDate,
            boolean active,
            PaymentMethod paymentMethod,
            LocalDate nextDueDate,
            ExecutionMode executionMode,
            RecurrenceTarget targetKind,
            Long accountId,
            String accountName,
            Long creditCardId,
            String creditCardName,
            int installmentCount,
            /** True for pre-automation rows kept projection-only for safety. */
            boolean legacyProjectionOnly,
            long failedOccurrences,
            /** Authoritative currency of {@code amount}. */
            String currency) {
    }

    public record UpcomingCommitment(
            Long commitmentId,
            String description,
            BigDecimal amount,
            /** Currency of {@code amount}; upcoming items are never summed across currencies. */
            String currency,
            CommitmentCategory category,
            /** Effective date: the rescheduled one, if the occurrence was moved. */
            LocalDate dueDate,
            PaymentMethod paymentMethod,
            /** Occurrence identity used by the occurrence routes. */
            LocalDate scheduledDate) {
    }

    /**
     * Upcoming commitments in a window.
     *
     * <p>Bills ({@code expenseTotals}) and income ({@code incomeTotals}), by the
     * category's type, are never added together nor netted. Each is grouped by
     * currency: a single figure is only offered when there is nothing left to
     * convert.
     */
    public record UpcomingResponse(
            LocalDate from,
            LocalDate to,
            CurrencyTotals expenseTotals,
            CurrencyTotals incomeTotals,
            List<UpcomingCommitment> items) {
    }
}
