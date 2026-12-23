package com.finora.api.creditcard;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * An archived card is left out of the due lists (the forecast still counts its
 * saved invoices), so it refuses what would raise its balance and still takes
 * what lowers it.
 */
class CardArchivedBalanceIntegrationTest extends AbstractIntegrationTest {

    /** The three operations that raise the balance through an existing invoice. */
    enum Raise {
        DEBIT_ADJUSTMENT("Este cartão está arquivado. Desarquive-o para lançar um débito."),
        CREDIT_REVERSAL("Este cartão está arquivado. Desarquive-o para estornar o crédito."),
        PAYMENT_REVERSAL("Este cartão está arquivado. Desarquive-o para estornar o pagamento.");

        private final String message;

        Raise(String message) {
            this.message = message;
        }
    }

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long categoryId;
    private long cardId;
    private long accountId;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        categoryId = categoryId(user, "Compras", CategoryType.EXPENSE);
        cardId = createdId(post("/api/credit-cards"), """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 1000.00,
                 "closingDay": 20, "dueDay": 27}
                """);
        accountId = createdId(post("/api/accounts"), """
                {"name": "Conta", "type": "CHECKING", "openingBalance": 1000.00}
                """);
    }

    @ParameterizedTest
    @EnumSource(Raise.class)
    void anArchivedCardRefusesWhatRaisesItsBalance(Raise raise) throws Exception {
        MockHttpServletRequestBuilder request = prepare(raise);
        archive();
        Map<String, Object> before = savedState();

        send(request)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CARD_ARCHIVED"))
                .andExpect(jsonPath("$.detail").value(raise.message));

        assertThat(savedState()).isEqualTo(before);
    }

    @ParameterizedTest
    @EnumSource(Raise.class)
    void anUnarchivedCardAcceptsItAgain(Raise raise) throws Exception {
        MockHttpServletRequestBuilder request = prepare(raise);
        archive();
        send(post("/api/credit-cards/%d/unarchive".formatted(cardId)))
                .andExpect(status().isOk());

        send(request).andExpect(status().is2xxSuccessful());

        assertThat(usedLimit()).isEqualByComparingTo("50");
    }

    @Test
    void anArchivedCardWithABalanceStillTakesWhatLowersIt() throws Exception {
        long invoiceId = invoiceWithPurchase();
        long feeId = createdId(post(adjustmentsOf(invoiceId)), adjustment("FEE", "10.00"));
        // The state a card archived before this rule can already be in.
        jdbc.update("UPDATE credit_cards SET archived = TRUE WHERE id = ?", cardId);
        // What is owed stays readable, so it can be paid.
        mockMvc.perform(get("/api/credit-cards/%d/invoices/%d".formatted(cardId, invoiceId))
                        .cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.invoice.outstandingAmount").value(60.00));

        createdId(post(paymentsOf(invoiceId)), payment("20.00"));
        createdId(post(adjustmentsOf(invoiceId)), adjustment("CREDIT", "5.00"));
        send(post("%s/%d/reverse".formatted(adjustmentsOf(invoiceId), feeId)))
                .andExpect(status().isOk());
        send(post(paymentsOf(invoiceId)), payment("25.00"))
                .andExpect(status().isCreated());

        assertThat(usedLimit()).isEqualByComparingTo("0");
    }

    @ParameterizedTest
    @EnumSource(Raise.class)
    void anotherUsersArchivedCardStaysNotFound(Raise raise) throws Exception {
        MockHttpServletRequestBuilder request = prepare(raise);
        archive();
        Map<String, Object> before = savedState();
        TestUser stranger = registerUser();

        mockMvc.perform(request
                        .cookie(stranger.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON))
                .andExpect(status().isNotFound());

        assertThat(savedState()).isEqualTo(before);
    }

    /**
     * Leaves the used limit at zero and returns the request that takes it to
     * 50.00.
     */
    private MockHttpServletRequestBuilder prepare(Raise raise) throws Exception {
        long purchaseId = createdId(post("/api/credit-cards/%d/purchases".formatted(cardId)),
                purchase());
        long invoiceId = invoiceId();
        return switch (raise) {
            case DEBIT_ADJUSTMENT -> {
                send(post("/api/credit-cards/%d/purchases/%d/cancel".formatted(cardId, purchaseId)))
                        .andExpect(status().isOk());
                yield post(adjustmentsOf(invoiceId)).content(adjustment("FEE", "50.00"));
            }
            case CREDIT_REVERSAL -> {
                long creditId = createdId(post(adjustmentsOf(invoiceId)),
                        adjustment("CREDIT", "50.00"));
                yield post("%s/%d/reverse".formatted(adjustmentsOf(invoiceId), creditId));
            }
            case PAYMENT_REVERSAL -> {
                long paymentId = createdId(post(paymentsOf(invoiceId)), payment("50.00"));
                yield post("%s/%d/reverse".formatted(paymentsOf(invoiceId), paymentId));
            }
        };
    }

    private long invoiceWithPurchase() throws Exception {
        createdId(post("/api/credit-cards/%d/purchases".formatted(cardId)), purchase());
        return invoiceId();
    }

    private long invoiceId() {
        return jdbc.queryForObject("SELECT id FROM credit_card_invoices WHERE card_id = ?",
                Long.class, cardId);
    }

    private String purchase() {
        return """
                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": 50.00, "installmentCount": 1}
                """.formatted(categoryId, today());
    }

    private String adjustment(String kind, String amount) {
        return """
                {"kind": "%s", "description": "Ajuste", "amount": %s, "categoryId": %d}
                """.formatted(kind, amount, categoryId);
    }

    private String payment(String amount) {
        return """
                {"accountId": %d, "amount": %s, "paidOn": "%s"}
                """.formatted(accountId, amount, today());
    }

    private String adjustmentsOf(long invoiceId) {
        return "/api/credit-cards/%d/invoices/%d/adjustments".formatted(cardId, invoiceId);
    }

    private String paymentsOf(long invoiceId) {
        return "/api/credit-cards/%d/invoices/%d/payments".formatted(cardId, invoiceId);
    }

    private void archive() throws Exception {
        send(post("/api/credit-cards/%d/archive".formatted(cardId)))
                .andExpect(status().isOk());
    }

    private Map<String, Object> savedState() {
        return jdbc.queryForMap("""
                SELECT
                  (SELECT archived FROM credit_cards WHERE id = ?) AS archived,
                  (SELECT string_agg(concat_ws(':', a.id, a.status, a.amount), ',' ORDER BY a.id)
                     FROM credit_card_adjustments a
                     JOIN credit_card_invoices v ON v.id = a.invoice_id
                     WHERE v.card_id = ?) AS adjustments,
                  (SELECT string_agg(concat_ws(':', p.id, p.status, p.amount), ',' ORDER BY p.id)
                     FROM credit_card_payments p
                     JOIN credit_card_invoices v ON v.id = p.invoice_id
                     WHERE v.card_id = ?) AS payments
                """, cardId, cardId, cardId);
    }

    private BigDecimal usedLimit() throws Exception {
        String response = mockMvc.perform(get("/api/credit-cards/" + cardId)
                        .cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("limit").get("usedLimit").decimalValue();
    }

    private LocalDate today() {
        return LocalDate.now(clock);
    }

    private ResultActions send(MockHttpServletRequestBuilder request) throws Exception {
        return mockMvc.perform(request
                .cookie(user.session()).with(csrf())
                .contentType(MediaType.APPLICATION_JSON));
    }

    private ResultActions send(MockHttpServletRequestBuilder request, String body)
            throws Exception {
        return send(request.content(body));
    }

    private long createdId(MockHttpServletRequestBuilder request, String body) throws Exception {
        String response = send(request, body)
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }
}
