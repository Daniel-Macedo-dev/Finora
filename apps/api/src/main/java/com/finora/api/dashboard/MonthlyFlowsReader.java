package com.finora.api.dashboard;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.CurrencyTotals;
import com.finora.api.common.money.CurrencyTotals.Entry;
import com.finora.api.creditcard.adjustment.InvoiceAdjustmentRepository;
import com.finora.api.creditcard.installment.CardInstallmentRepository;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionType;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * The one place that knows what the user's income and expense of a period are,
 * shared by the dashboard and (later) the annual report so the two can never
 * disagree.
 *
 * <p>Card expense is folded into the expense side because that is when a card
 * charge is recognized: active installments plus net adjustments of the invoice
 * month. Invoice payments deliberately never enter: counting them would
 * recognize the same card spending twice.
 *
 * <p>Every amount is read grouped by the currency it is denominated in, and
 * carries the date its conversion is anchored on (design 5.2, item 4): the day of
 * a transaction, and {@code min(last day of the invoice month, today)} for card
 * expense, which has no date of its own. Only the owner's {@code userId} (from
 * {@code CurrentUserProvider}) is ever queried.
 */
@Component
@Transactional(readOnly = true)
public class MonthlyFlowsReader {

    /** Which side of the ledger a flow is on. */
    public enum FlowType {
        INCOME,
        EXPENSE
    }

    /**
     * A flow of one category, month and currency, anchored on a conversion date.
     * {@code categoryId} and {@code categoryName} are null for the bucket without
     * a category (a credit adjustment may have none).
     */
    public record CategoryFlow(FlowType type, YearMonth month, LocalDate date,
            Long categoryId, String categoryName, CurrencyCode currency, BigDecimal amount) {
    }

    private final TransactionRepository transactions;
    private final CardInstallmentRepository installments;
    private final InvoiceAdjustmentRepository adjustments;

    public MonthlyFlowsReader(TransactionRepository transactions,
                              CardInstallmentRepository installments,
                              InvoiceAdjustmentRepository adjustments) {
        this.transactions = transactions;
        this.installments = installments;
        this.adjustments = adjustments;
    }

    /**
     * The date a card charge of an invoice month is converted on: the last day of
     * that month, but never later than today (there is no future quotation).
     */
    public static LocalDate cardConversionDate(YearMonth referenceMonth, LocalDate today) {
        LocalDate endOfMonth = referenceMonth.atEndOfMonth();
        return endOfMonth.isAfter(today) ? today : endOfMonth;
    }

    /** Income and expense of every month from {@code from} to {@code to}, inclusive. */
    public MonthlyFlows read(Long userId, YearMonth from, YearMonth to, LocalDate today) {
        MonthlyFlows flows = new MonthlyFlows();
        for (Object[] row : transactions.sumGroupedByDateTypeAndCurrency(
                userId, from.atDay(1), to.atEndOfMonth())) {
            LocalDate date = (LocalDate) row[0];
            MonthlyFlows.Side side = row[1] == TransactionType.INCOME
                    ? flows.income : flows.regularExpense;
            side.add(YearMonth.from(date), date, (CurrencyCode) row[2], (BigDecimal) row[3]);
        }
        for (Object[] row : installments.sumActiveGroupedByMonthAndCurrency(
                userId, from.atDay(1), to.atDay(1))) {
            YearMonth reference = YearMonth.from((LocalDate) row[0]);
            flows.cardExpense.add(reference, cardConversionDate(reference, today),
                    (CurrencyCode) row[1], (BigDecimal) row[2]);
        }
        for (Object[] row : adjustments.sumActiveNetGroupedByMonthAndCurrency(
                userId, from.atDay(1), to.atDay(1))) {
            YearMonth reference = YearMonth.from((LocalDate) row[0]);
            flows.cardExpense.add(reference, cardConversionDate(reference, today),
                    (CurrencyCode) row[1], (BigDecimal) row[2]);
        }
        return flows;
    }

    /**
     * The same flows split by category, for a report. The sums per currency equal
     * those of {@link #read}: a flow without a category is not dropped but comes
     * back with a null category.
     */
    public List<CategoryFlow> readByCategory(Long userId, YearMonth from, YearMonth to,
            LocalDate today) {
        List<CategoryFlow> flows = new ArrayList<>();
        for (Object[] row : transactions.sumGroupedByDateTypeCategoryAndCurrency(
                userId, from.atDay(1), to.atEndOfMonth())) {
            LocalDate date = (LocalDate) row[0];
            flows.add(new CategoryFlow(
                    row[1] == TransactionType.INCOME ? FlowType.INCOME : FlowType.EXPENSE,
                    YearMonth.from(date), date, (Long) row[2], (String) row[3],
                    (CurrencyCode) row[4], (BigDecimal) row[5]));
        }
        for (Object[] row : installments.sumActiveGroupedByMonthCategoryAndCurrency(
                userId, from.atDay(1), to.atDay(1))) {
            flows.add(cardFlow(row, today));
        }
        for (Object[] row : adjustments.sumActiveNetGroupedByMonthCategoryAndCurrency(
                userId, from.atDay(1), to.atDay(1))) {
            flows.add(cardFlow(row, today));
        }
        return flows;
    }

    private static CategoryFlow cardFlow(Object[] row, LocalDate today) {
        YearMonth reference = YearMonth.from((LocalDate) row[0]);
        return new CategoryFlow(FlowType.EXPENSE, reference,
                cardConversionDate(reference, today), (Long) row[1], (String) row[2],
                (CurrencyCode) row[3], (BigDecimal) row[4]);
    }

    /**
     * Income and expense of a window. Native views (what the user has always seen)
     * and dated views (what a conversion needs) come from the same rows.
     */
    public static final class MonthlyFlows {

        /** One side's amounts per month and currency, plus its dated groups per month. */
        private static final class Side {
            private final Map<YearMonth, Map<CurrencyCode, BigDecimal>> byMonth =
                    new LinkedHashMap<>();
            private final Map<YearMonth, List<DatedAmount>> dated = new LinkedHashMap<>();

            void add(YearMonth month, LocalDate date, CurrencyCode currency, BigDecimal amount) {
                if (currency == null || amount == null) {
                    return;
                }
                byMonth.computeIfAbsent(month, key -> new EnumMap<>(CurrencyCode.class))
                        .merge(currency, amount, BigDecimal::add);
                dated.computeIfAbsent(month, key -> new ArrayList<>())
                        .add(new DatedAmount(date, currency, amount));
            }

            List<Entry> entries(YearMonth month) {
                return byMonth.getOrDefault(month, Map.of()).entrySet().stream()
                        .map(entry -> new Entry(entry.getValue(), entry.getKey()))
                        .toList();
            }
        }

        private final Side income = new Side();
        private final Side regularExpense = new Side();
        private final Side cardExpense = new Side();

        private MonthlyFlows() {
        }

        // ── native views ────────────────────────────────────────────────

        public Map<YearMonth, Map<CurrencyCode, BigDecimal>> income() {
            return income.byMonth;
        }

        public CurrencyTotals income(YearMonth month, CurrencyCode base) {
            return CurrencyTotals.of(income.entries(month), base);
        }

        public CurrencyTotals expense(YearMonth month, CurrencyCode base) {
            return CurrencyTotals.of(expenseEntries(month), base);
        }

        public CurrencyTotals cardExpense(YearMonth month, CurrencyCode base) {
            return CurrencyTotals.of(cardExpense.entries(month), base);
        }

        /** Regular plus card expense, still tagged with each amount's currency. */
        public List<Entry> expenseEntries(YearMonth month) {
            List<Entry> entries = new ArrayList<>(regularExpense.entries(month));
            entries.addAll(cardExpense.entries(month));
            return entries;
        }

        public Map<CurrencyCode, BigDecimal> expenseByCurrency(YearMonth month) {
            EnumMap<CurrencyCode, BigDecimal> merged = new EnumMap<>(CurrencyCode.class);
            for (Entry entry : expenseEntries(month)) {
                merged.merge(entry.currency(), entry.amount(), BigDecimal::add);
            }
            return merged;
        }

        /** Income minus expense, kept signed and separated by currency. */
        public List<Entry> signedResultEntries(YearMonth month) {
            List<Entry> entries = new ArrayList<>(income.entries(month));
            for (Entry entry : expenseEntries(month)) {
                entries.add(new Entry(entry.amount().negate(), entry.currency()));
            }
            return entries;
        }

        /** Every currency that moved anywhere in the window. */
        public Set<CurrencyCode> currenciesInWindow() {
            EnumSet<CurrencyCode> present = EnumSet.noneOf(CurrencyCode.class);
            for (Side side : List.of(income, regularExpense, cardExpense)) {
                side.byMonth.values().forEach(byCurrency -> present.addAll(byCurrency.keySet()));
            }
            return present;
        }

        // ── dated views, the input of a conversion ──────────────────────

        public List<DatedAmount> incomeGroups(YearMonth month) {
            return income.dated.getOrDefault(month, List.of());
        }

        /** Regular plus card expense, each anchored on its own conversion date. */
        public List<DatedAmount> expenseGroups(YearMonth month) {
            List<DatedAmount> groups = new ArrayList<>(
                    regularExpense.dated.getOrDefault(month, List.of()));
            groups.addAll(cardExpense.dated.getOrDefault(month, List.of()));
            return groups;
        }

        public List<DatedAmount> cardExpenseGroups(YearMonth month) {
            return cardExpense.dated.getOrDefault(month, List.of());
        }
    }
}
