package com.finora.api.legacyconversion;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import jakarta.persistence.EntityManager;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;

/**
 * The preview messages are pt-BR prose read by the user: the account name must
 * reach the text (never a raw {@code %s}) and months are spelled out
 * ("setembro de 2026"), never printed as {@code yyyy-MM}.
 *
 * <p>Legacy CREDIT rows are forged like migration V7 did. Dates derive from the
 * injected clock; the engine commits in its own transaction, so the test
 * transaction is suppressed.
 */
@org.springframework.transaction.annotation.Transactional(
        propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
class LegacyConversionPreviewMessagesTest extends AbstractIntegrationTest {

    private static final String[] PT_BR_MONTHS = {
            "janeiro", "fevereiro", "março", "abril", "maio", "junho",
            "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"};
    private static final Pattern ISO_MONTH_OR_DATE = Pattern.compile("\\d{4}-\\d{2}");

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private EntityManager entityManager;

    @Autowired
    private Clock clock;

    private TestUser user;
    private LocalDate today;
    private LocalDate sourceDate;
    private long accountId;
    private long cardId;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        today = LocalDate.now(clock);
        // Always a closed past cycle, whatever day the suite runs.
        sourceDate = today.minusDays(40);
        accountId = createAccount("Conta Principal");
        cardId = createCard("Cartão Roxo", "10000", "BRL");
    }

    private JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private long createAccount(String name) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/accounts")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "type": "CHECKING", "openingBalance": 5000}
                                """.formatted(name)))
                .andExpect(status().isCreated())
                .andReturn();
        return json(result).get("id").asLong();
    }

    private long createCard(String name, String limit, String currency) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/credit-cards")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "brand": "VISA", "creditLimit": %s,
                                 "closingDay": 10, "dueDay": 17, "currency": "%s"}
                                """.formatted(name, limit, currency)))
                .andExpect(status().isCreated())
                .andReturn();
        return json(result).get("id").asLong();
    }

    private long createTransaction(String amount, Long linkedAccountId, boolean legacy)
            throws Exception {
        String accountField = linkedAccountId != null
                ? ", \"accountId\": %d".formatted(linkedAccountId)
                : "";
        MvcResult result = mockMvc.perform(post("/api/transactions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type": "EXPENSE", "amount": %s,
                                 "description": "Compra antiga no crédito",
                                 "date": "%s", "categoryId": %d%s}
                                """.formatted(amount, sourceDate,
                                categoryId(user, "Compras", CategoryType.EXPENSE),
                                accountField)))
                .andExpect(status().isCreated())
                .andReturn();
        long id = json(result).get("id").asLong();
        if (legacy) {
            jdbc.update("UPDATE transactions SET payment_method = 'CREDIT', "
                    + "legacy_credit = TRUE WHERE id = ?", id);
            entityManager.clear();
        }
        return id;
    }

    private JsonNode preview(long transactionId, long targetCardId, LocalDate effectiveDate,
                             int installments, String firstInvoiceMonth) throws Exception {
        String confirmed = firstInvoiceMonth != null
                ? ", \"firstInvoiceMonth\": \"%s\"".formatted(firstInvoiceMonth)
                : "";
        return json(mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"transactionId": %d, "cardId": %d,
                                 "effectivePurchaseDate": "%s", "installmentCount": %d%s}
                                """.formatted(transactionId, targetCardId, effectiveDate,
                                installments, confirmed)))
                .andExpect(status().isOk())
                .andReturn());
    }

    private static String message(JsonNode preview, String list, String code) {
        for (JsonNode entry : preview.get(list)) {
            if (code.equals(entry.get("code").asString())) {
                return entry.get("message").asString();
            }
        }
        return null;
    }

    private static String ptBrMonth(YearMonth month) {
        return PT_BR_MONTHS[month.getMonthValue() - 1] + " de " + month.getYear();
    }

    @Test
    void sourceOnAnAccountNamesTheAccountInTheCashWarning() throws Exception {
        long sourceId = createTransaction("300.00", accountId, true);

        JsonNode result = preview(sourceId, cardId, sourceDate, 3, null);

        String text = message(result, "warnings", "SOURCE_AFFECTS_ACCOUNT_CASH");
        assertThat(text).isNotNull();
        assertThat(text).contains("conta Conta Principal.");
        assertThat(text).doesNotContain("%s").doesNotContain("%");
        assertThat(text).contains("o dinheiro passa a sair apenas no pagamento das faturas");
    }

    @Test
    void firstInvoiceMismatchNamesBothMonthsInPortuguese() throws Exception {
        long sourceId = createTransaction("300.00", null, true);
        YearMonth calculated = YearMonth.parse(
                preview(sourceId, cardId, sourceDate, 3, null).get("firstInvoiceMonth").asString());
        YearMonth confirmed = calculated.plusMonths(5);

        JsonNode result = preview(sourceId, cardId, sourceDate, 3, confirmed.toString());

        String text = message(result, "blockers", "FIRST_INVOICE_MISMATCH");
        assertThat(text).isNotNull();
        assertThat(text).contains("(" + ptBrMonth(confirmed) + ")");
        assertThat(text).contains("(" + ptBrMonth(calculated) + ")");
        assertThat(text).doesNotContainPattern(ISO_MONTH_OR_DATE);
    }

    @Test
    void expenseChangesMonthWarningNamesTheSourceMonthInPortuguese() throws Exception {
        long sourceId = createTransaction("300.00", null, true);

        JsonNode result = preview(sourceId, cardId, sourceDate, 3, null);

        String text = message(result, "warnings", "MONTHLY_REDISTRIBUTION");
        assertThat(text).isNotNull();
        assertThat(text).contains("hoje ela conta em " + ptBrMonth(YearMonth.from(sourceDate))
                + ";");
        assertThat(text).doesNotContainPattern(ISO_MONTH_OR_DATE);
    }

    @Test
    void conversionNoteWritesTheSourceDateInBrazilianFormat() throws Exception {
        long sourceId = createTransaction("300.00", null, true);
        String firstInvoiceMonth = preview(sourceId, cardId, sourceDate, 1, null)
                .get("firstInvoiceMonth").asString();

        MvcResult converted = mockMvc.perform(post("/api/legacy-conversions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"transactionId": %d, "cardId": %d, "effectivePurchaseDate": "%s",
                                 "installmentCount": 1, "firstInvoiceMonth": "%s"}
                                """.formatted(sourceId, cardId, sourceDate, firstInvoiceMonth)))
                .andExpect(status().isCreated())
                .andReturn();
        long purchaseId = json(converted).get("cardPurchaseId").asLong();

        String notes = jdbc.queryForObject(
                "SELECT notes FROM credit_card_purchases WHERE id = ?", String.class, purchaseId);
        assertThat(notes).isEqualTo("Convertida do crédito legado \"Compra antiga no crédito\" de %02d/%02d/%d."
                .formatted(sourceDate.getDayOfMonth(), sourceDate.getMonthValue(),
                        sourceDate.getYear()));
    }

    @Test
    void noPreviewMessageEverShowsARawPlaceholderOrAnIsoMonth() throws Exception {
        long onAccount = createTransaction("300.00", accountId, true);
        long noAccount = createTransaction("300.00", null, true);
        long tiny = createTransaction("0.02", null, true);
        long ordinary = createTransaction("50.00", null, false);
        long smallCard = createCard("Cartão Pequeno", "100", "BRL");
        long dollarCard = createCard("Cartão Dólar", "10000", "USD");
        long archivedCard = createCard("Cartão Arquivado", "5000", "BRL");
        mockMvc.perform(post("/api/credit-cards/%d/archive".formatted(archivedCard))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk());
        YearMonth calculated = YearMonth.from(sourceDate).plusMonths(1);

        List<JsonNode> previews = new ArrayList<>();
        previews.add(preview(onAccount, cardId, sourceDate, 3, null));
        previews.add(preview(noAccount, cardId, sourceDate, 3, calculated.plusMonths(5).toString()));
        previews.add(preview(noAccount, smallCard, sourceDate, 1, null));
        previews.add(preview(noAccount, dollarCard, sourceDate, 1, null));
        previews.add(preview(noAccount, archivedCard, sourceDate, 1, null));
        previews.add(preview(noAccount, cardId, today.plusDays(30), 1, null));
        previews.add(preview(tiny, cardId, sourceDate, 3, null));
        previews.add(preview(ordinary, cardId, sourceDate, 1, null));

        Set<String> codes = new TreeSet<>();
        List<String> offenders = new ArrayList<>();
        for (JsonNode preview : previews) {
            for (String list : List.of("warnings", "blockers")) {
                for (JsonNode entry : preview.get(list)) {
                    String code = entry.get("code").asString();
                    String text = entry.get("message").asString();
                    codes.add(code);
                    if (text.contains("%") || ISO_MONTH_OR_DATE.matcher(text).find()) {
                        offenders.add(code + ": " + text);
                    }
                }
            }
            // The cash and forecast explanations are user prose too.
            for (String prose : List.of(
                    preview.get("cashFlow").get("explanation").asString(),
                    preview.get("forecastExplanation").asString())) {
                if (prose.contains("%") || ISO_MONTH_OR_DATE.matcher(prose).find()) {
                    offenders.add("explanation: " + prose);
                }
            }
        }

        // The fixture must keep exercising the messages that carry arguments.
        assertThat(codes).contains(
                "SOURCE_AFFECTS_ACCOUNT_CASH", "NO_DEFAULT_PAYMENT_ACCOUNT", "INVOICE_CLOSED",
                "MONTHLY_REDISTRIBUTION", "FIRST_INVOICE_MISMATCH", "INSUFFICIENT_CARD_LIMIT",
                "LEGACY_CONVERSION_CURRENCY_MISMATCH", "CARD_ARCHIVED",
                "EFFECTIVE_DATE_IN_FUTURE", "PURCHASE_INSTALLMENTS_TOO_SMALL");
        assertThat(offenders).isEmpty();
    }
}
