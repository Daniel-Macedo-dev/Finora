package com.finora.api.forecast;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * User-facing forecast and due-event titles are pt-BR prose: a date or a month
 * is never printed in its ISO form ({@code 2026-09-05}, {@code 2026-09}).
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class ForecastDisplayTextTest extends AbstractIntegrationTest {

    private static final Pattern ISO_MONTH_OR_DATE = Pattern.compile("\\d{4}-\\d{2}");

    private final LocalDate today = LocalDate.now();
    private TestUser user;
    private Long expenseCategory;
    private long accountId;
    private long cardId;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        expenseCategory = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        MvcResult account = mockMvc.perform(post("/api/accounts")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Conta Texto", "type": "CHECKING",
                                 "openingBalance": 100.00}
                                """))
                .andExpect(status().isCreated())
                .andReturn();
        accountId = json(account).get("id").asLong();

        LocalDate closing = today.plusDays(8);
        LocalDate dueDate = today.plusDays(15);
        MvcResult card = mockMvc.perform(post("/api/credit-cards")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Cartão Texto", "brand": "VISA", "creditLimit": 2000.00,
                                 "closingDay": %d, "dueDay": %d,
                                 "defaultPaymentAccountId": %d}
                                """.formatted(closing.getDayOfMonth(), dueDate.getDayOfMonth(),
                                accountId)))
                .andExpect(status().isCreated())
                .andReturn();
        cardId = json(card).get("id").asLong();

        // A purchase larger than the balance: the invoice outflow makes cash
        // go negative inside the window.
        mockMvc.perform(post("/api/credit-cards/%d/purchases".formatted(cardId))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Compra grande", "categoryId": %d,
                                 "purchaseDate": "%s", "totalAmount": 400.00,
                                 "installmentCount": 1}
                                """.formatted(expenseCategory, today)))
                .andExpect(status().isCreated());
    }

    private JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    @Test
    void invoiceForecastEventTitleNamesTheMonthInPortugueseNotIso() throws Exception {
        MvcResult result = mockMvc.perform(get("/api/forecast?days=40").cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn();

        String title = null;
        for (JsonNode event : json(result).get("events")) {
            if ("CARD_INVOICE".equals(event.get("source").asString())) {
                title = event.get("description").asString();
            }
        }
        assertThat(title).as("invoice forecast event").isNotNull();
        assertThat(title).startsWith("Fatura Cartão Texto · ");
        assertThat(title).doesNotContainPattern(ISO_MONTH_OR_DATE);
        assertThat(title).matches("Fatura Cartão Texto · [a-zç]+ de \\d{4}");
    }

    @Test
    void insufficientCashDueEventTitleNamesTheDateInBrazilianFormat() throws Exception {
        LocalDate to = today.plusDays(30);
        MvcResult result = mockMvc.perform(get("/api/events/due")
                        .param("from", today.toString()).param("to", to.toString())
                        .cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn();

        String title = null;
        for (JsonNode event : json(result).get("events")) {
            if ("INSUFFICIENT_CASH_PROJECTED".equals(event.get("type").asString())) {
                title = event.get("title").asString();
            }
        }
        assertThat(title).as("insufficient cash due event").isNotNull();
        assertThat(title).doesNotContainPattern(ISO_MONTH_OR_DATE);
        // The first negative day is the invoice due date.
        assertThat(title).isEqualTo("Saldo projetado fica negativo em %02d/%02d/%d".formatted(
                today.plusDays(15).getDayOfMonth(), today.plusDays(15).getMonthValue(),
                today.plusDays(15).getYear()));
    }
}
