package com.finora.api.report;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.CurrencyTotals;
import com.finora.api.common.money.CurrencyTotals.Entry;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.dashboard.DatedAmount;
import com.finora.api.dashboard.MonthlyFlowsReader;
import com.finora.api.dashboard.MonthlyFlowsReader.CategoryFlow;
import com.finora.api.dashboard.MonthlyFlowsReader.FlowType;
import com.finora.api.dashboard.MonthlyFlowsReader.MonthlyFlows;
import com.finora.api.dashboard.TotalsConverter;
import com.finora.api.exchangerate.RateBook;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.report.AnnualReportDtos.AnnualReportResponse;
import com.finora.api.report.AnnualReportDtos.CategoryReport;
import com.finora.api.report.AnnualReportDtos.CurrencyCell;
import com.finora.api.report.AnnualReportDtos.MonthReport;
import com.finora.api.report.AnnualReportDtos.ReportTotals;
import com.finora.api.settings.SettingsService;
import java.math.BigDecimal;
import java.text.Collator;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The year at a glance, month by month and category by category, in each
 * currency and converted to the owner's base currency (design 5.5).
 *
 * <p>The flows are the dashboard's own: {@link MonthlyFlowsReader} is the one
 * place that knows what income and expense are, and {@link TotalsConverter} the
 * one that converts a group of dated amounts, so this class owns no money rule
 * of its own. Only the owner's {@code userId} is read, always from
 * {@link CurrentUserProvider}; the date is the injected business {@link Clock}.
 *
 * <p>What is promised, and what is not:
 * <ul>
 *   <li>The <em>native</em> sums of the categories equal {@code totals} exactly;
 *   <li>{@code totals} (and {@code yearTotals}, the sum of the twelve rounded
 *       monthly totals) is the source of truth and matches the dashboard;
 *   <li>the <em>converted</em> cell of a category is converted by its own
 *       {@code (date, category, currency)} groups, so the rounding differs from
 *       the total's {@code (date, currency)} groups and the cells may differ from
 *       the total by at most {@code 0.5 ×} the number of groups. The API never
 *       forces the cells to add up (see {@code docs/annual-report.md}).
 * </ul>
 * Nothing converted is ever stored.
 */
@Service
public class AnnualReportService {

    /** First year the report accepts; the last one is the current year by the clock. */
    static final int FIRST_YEAR = 2000;

    /** The fixed bucket of flows that have no category (a credit adjustment may have none). */
    static final String UNCATEGORIZED = "Sem categoria";

    static final String YEAR_INVALID = "REPORT_YEAR_INVALID";

    private static final int MONTHS = 12;

    private final CurrentUserProvider currentUser;
    private final SettingsService settings;
    private final MonthlyFlowsReader flowsReader;
    private final TotalsConverter converter;
    private final Clock clock;

    public AnnualReportService(CurrentUserProvider currentUser, SettingsService settings,
            MonthlyFlowsReader flowsReader, TotalsConverter converter, Clock clock) {
        this.currentUser = currentUser;
        this.settings = settings;
        this.flowsReader = flowsReader;
        this.converter = converter;
        this.clock = clock;
    }

    /**
     * @param rawYear the {@code year} parameter as received; anything that is not a
     *     whole year from 2000 to the current one is {@code REPORT_YEAR_INVALID}
     */
    @Transactional(readOnly = true)
    public AnnualReportResponse annual(String rawYear) {
        LocalDate today = LocalDate.now(clock);
        int year = parseYear(rawYear, today);
        Long userId = currentUser.currentUserId();
        CurrencyCode base = settings.forUser(userId).getBaseCurrency();

        YearMonth first = YearMonth.of(year, 1);
        YearMonth last = YearMonth.of(year, MONTHS);
        MonthlyFlows flows = flowsReader.read(userId, first, last, today);
        List<CategoryFlow> categoryFlows = flowsReader.readByCategory(userId, first, last, today);

        RateBook book = rateBook(userId, base, flows, categoryFlows, first, last, today);

        List<MonthReport> months = new ArrayList<>(MONTHS);
        for (int number = 1; number <= MONTHS; number++) {
            YearMonth month = YearMonth.of(year, number);
            months.add(new MonthReport(number,
                    categories(base, book, month, categoryFlows),
                    monthTotals(base, book, month, flows)));
        }
        return new AnnualReportResponse(year, base, List.copyOf(months),
                yearTotals(base, months));
    }

    /** The CSV of the same report: one row per native item of the JSON, one to one. */
    @Transactional(readOnly = true)
    public AnnualReportCsv.File csv(String rawYear) {
        return AnnualReportCsv.of(annual(rawYear));
    }

    // ── validation ──────────────────────────────────────────────────────

    private static int parseYear(String raw, LocalDate today) {
        int year;
        try {
            year = Integer.parseInt(raw == null ? "" : raw.trim());
        } catch (NumberFormatException e) {
            throw invalidYear(today);
        }
        if (year < FIRST_YEAR || year > today.getYear()) {
            throw invalidYear(today);
        }
        return year;
    }

    private static BusinessRuleException invalidYear(LocalDate today) {
        return new BusinessRuleException(YEAR_INVALID,
                "Informe um ano de %d a %d.".formatted(FIRST_YEAR, today.getYear()));
    }

    // ── rates ───────────────────────────────────────────────────────────

    /**
     * One rate book for the whole year, loaded with a single query: it spans the
     * first to the last conversion date of any group (never a later date than the
     * flows need, and never after today for card expense).
     */
    private RateBook rateBook(Long userId, CurrencyCode base, MonthlyFlows flows,
            List<CategoryFlow> categoryFlows, YearMonth first, YearMonth last, LocalDate today) {
        Set<CurrencyCode> currencies = EnumSet.noneOf(CurrencyCode.class);
        LocalDate min = null;
        LocalDate max = null;
        List<LocalDate> dates = new ArrayList<>();
        for (CategoryFlow flow : categoryFlows) {
            currencies.add(flow.currency());
            dates.add(flow.date());
        }
        for (YearMonth month = first; !month.isAfter(last); month = month.plusMonths(1)) {
            for (DatedAmount group : flows.incomeGroups(month)) {
                currencies.add(group.currency());
                dates.add(group.date());
            }
            for (DatedAmount group : flows.expenseGroups(month)) {
                currencies.add(group.currency());
                dates.add(group.date());
            }
        }
        for (LocalDate date : dates) {
            min = min == null || date.isBefore(min) ? date : min;
            max = max == null || date.isAfter(max) ? date : max;
        }
        if (min == null) {
            // Nothing happened this year: no conversion will ask for a rate.
            return converter.bookForPeriod(userId, base, currencies, today, today);
        }
        return converter.bookForPeriod(userId, base, currencies, min, max);
    }

    // ── totals ──────────────────────────────────────────────────────────

    private ReportTotals monthTotals(CurrencyCode base, RateBook book, YearMonth month,
            MonthlyFlows flows) {
        ConvertedTotal income = converter.ofDated(book, base, flows.incomeGroups(month));
        ConvertedTotal expense = converter.ofDated(book, base, flows.expenseGroups(month));
        return new ReportTotals(
                flows.income(month, base).withConverted(income),
                flows.expense(month, base).withConverted(expense),
                CurrencyTotals.of(flows.signedResultEntries(month), base)
                        .withConverted(converter.difference(base, income, expense)));
    }

    /**
     * The twelve rounded monthly totals added up; nothing is converted again, so
     * the year can never disagree with the months a reader adds by hand.
     */
    private ReportTotals yearTotals(CurrencyCode base, List<MonthReport> months) {
        ConvertedTotal income = ConvertedSums.sum(base,
                convertedOf(months, ReportTotals::income));
        ConvertedTotal expense = ConvertedSums.sum(base,
                convertedOf(months, ReportTotals::expense));
        ConvertedTotal result = ConvertedSums.sum(base,
                convertedOf(months, ReportTotals::monthResult));
        return new ReportTotals(
                nativeYear(base, months, ReportTotals::income).withConverted(income),
                nativeYear(base, months, ReportTotals::expense).withConverted(expense),
                nativeYear(base, months, ReportTotals::monthResult).withConverted(result));
    }

    private static List<ConvertedTotal> convertedOf(List<MonthReport> months,
            Function<ReportTotals, CurrencyTotals> side) {
        return months.stream().map(month -> side.apply(month.totals()).converted()).toList();
    }

    private static CurrencyTotals nativeYear(CurrencyCode base, List<MonthReport> months,
            Function<ReportTotals, CurrencyTotals> side) {
        List<Entry> entries = new ArrayList<>();
        for (MonthReport month : months) {
            for (CurrencyTotals.CurrencyAmount amount : side.apply(month.totals()).byCurrency()) {
                entries.add(new Entry(amount.amount(), CurrencyCode.valueOf(amount.currency())));
            }
        }
        return CurrencyTotals.of(entries, base);
    }

    // ── categories ──────────────────────────────────────────────────────

    private record CategoryKey(FlowType type, Long id) {
    }

    /** What one category holds in one currency while it is being gathered. */
    private static final class CellBuilder {
        private BigDecimal amount = BigDecimal.ZERO;
        private final List<DatedAmount> groups = new ArrayList<>();
    }

    private static final class CategoryBuilder {
        private final String name;
        private final Map<CurrencyCode, CellBuilder> cells = new EnumMap<>(CurrencyCode.class);

        private CategoryBuilder(String name) {
            this.name = name;
        }
    }

    private List<CategoryReport> categories(CurrencyCode base, RateBook book, YearMonth month,
            List<CategoryFlow> categoryFlows) {
        Map<CategoryKey, CategoryBuilder> builders = new LinkedHashMap<>();
        for (CategoryFlow flow : categoryFlows) {
            if (!flow.month().equals(month)) {
                continue;
            }
            CategoryBuilder category = builders.computeIfAbsent(
                    new CategoryKey(flow.type(), flow.categoryId()),
                    key -> new CategoryBuilder(
                            key.id() == null || flow.categoryName() == null
                                    ? UNCATEGORIZED : flow.categoryName()));
            CellBuilder cell = category.cells.computeIfAbsent(
                    flow.currency(), currency -> new CellBuilder());
            cell.amount = cell.amount.add(flow.amount());
            cell.groups.add(new DatedAmount(flow.date(), flow.currency(), flow.amount()));
        }

        Collator collator = Collator.getInstance(Locale.forLanguageTag("pt-BR"));
        Comparator<Map.Entry<CategoryKey, CategoryBuilder>> order = Comparator
                .<Map.Entry<CategoryKey, CategoryBuilder>, FlowType>comparing(
                        entry -> entry.getKey().type())
                .thenComparing(entry -> entry.getKey().id() == null)
                .thenComparing(entry -> entry.getValue().name, collator)
                .thenComparing(entry -> entry.getKey().id(),
                        Comparator.nullsLast(Comparator.naturalOrder()));

        return builders.entrySet().stream()
                .sorted(order)
                .map(entry -> category(base, book, entry.getKey(), entry.getValue()))
                .toList();
    }

    private CategoryReport category(CurrencyCode base, RateBook book, CategoryKey key,
            CategoryBuilder builder) {
        List<CurrencyCell> cells = new ArrayList<>();
        for (Map.Entry<CurrencyCode, CellBuilder> entry : builder.cells.entrySet()) {
            ConvertedTotal converted = converter.ofDated(book, base, entry.getValue().groups);
            cells.add(new CurrencyCell(entry.getKey(),
                    MoneyRules.normalize(entry.getValue().amount, entry.getKey()), converted));
        }
        ConvertedTotal converted = ConvertedSums.sum(base,
                cells.stream().map(CurrencyCell::converted).toList());
        return new CategoryReport(key.id(), builder.name, key.type(), List.copyOf(cells),
                converted);
    }
}
