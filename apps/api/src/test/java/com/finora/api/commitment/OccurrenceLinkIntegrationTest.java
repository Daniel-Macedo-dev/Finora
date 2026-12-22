package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.time.Clock;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/** "Já está lançado": a pending bill tied to an entry the person recorded counts once. */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class OccurrenceLinkIntegrationTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private DataSource dataSource;

    private TestUser user;
    private Long expense;
    private long accountId;
    private LocalDate today;
    private LocalDate due;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        accountId = create("/api/accounts",
                "{\"name\": \"Conta\", \"type\": \"CHECKING\", \"openingBalance\": 1000.00}");
        today = LocalDate.now(clock);
        due = today.minusDays(2);
    }

    private record Reply(int status, JsonNode body) {
    }

    private Reply send(TestUser who, MockHttpServletRequestBuilder request, String json)
            throws Exception {
        request.cookie(who.session()).with(csrf());
        if (json != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(json);
        }
        MvcResult result = mockMvc.perform(request).andReturn();
        String text = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        return new Reply(result.getResponse().getStatus(),
                text.isBlank() ? null : objectMapper.readTree(text));
    }

    private JsonNode read(String url) throws Exception {
        Reply reply = send(user, get(url), null);
        assertThat(reply.status()).isEqualTo(200);
        return reply.body();
    }

    private long create(String url, String json) throws Exception {
        Reply reply = send(user, post(url), json);
        assertThat(reply.status()).isEqualTo(201);
        return reply.body().get("id").asLong();
    }

    private long bill(String amount) throws Exception {
        return create("/api/commitments", """
                {"description": "Internet", "amount": %s, "categoryId": %d, "cadence": "YEARLY",
                 "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(amount, expense, due, accountId));
    }

    private long entry(String amount, LocalDate date) throws Exception {
        return create("/api/transactions", """
                {"type": "EXPENSE", "amount": %s, "description": "Fibra paga", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(amount, date, expense, accountId));
    }

    private String occurrence(long bill, String action) {
        return "/api/commitments/%d/occurrences/%s/%s".formatted(bill, due, action);
    }

    private Reply link(long bill, long transactionId) throws Exception {
        return send(user, post(occurrence(bill, "link")),
                "{\"transactionId\": %d}".formatted(transactionId));
    }

    private List<String> dueTypes(long bill) throws Exception {
        List<String> types = new ArrayList<>();
        for (JsonNode event : read("/api/events/due").get("events")) {
            if (event.get("resourceType").asString().equals("COMMITMENT")
                    && event.get("resourceId").asLong() == bill) {
                types.add(event.get("type").asString());
            }
        }
        return types;
    }

    private long transactionCount() throws Exception {
        return read("/api/transactions").get("totalElements").asLong();
    }

    private double balance() throws Exception {
        return read("/api/accounts/" + accountId).get("currentBalance").asDouble();
    }

    private void assertRefused(Reply reply, String code) {
        assertThat(reply.status()).isEqualTo(422);
        assertThat(reply.body().get("code").asString()).isEqualTo(code);
    }

    @Test
    void likelyEntryTurnsThePendingBillIntoAQuestion() throws Exception {
        long bill = bill("99.90");
        assertThat(dueTypes(bill)).containsExactly("RECURRING_OVERDUE");

        long entry = entry("99.90", due.plusDays(1));
        entry("50.00", due);

        assertThat(dueTypes(bill)).containsExactly("RECURRING_CONFIRM_POSTED");
        JsonNode candidates = read(occurrence(bill, "link-candidates"));
        assertThat(candidates).hasSize(2);
        assertThat(candidates.get(0).get("id").asLong()).isEqualTo(entry);
        assertThat(candidates.get(0).get("likely").asBoolean()).isTrue();
        assertThat(candidates.get(0).get("currency").asString()).isEqualTo("BRL");
        assertThat(candidates.get(1).get("likely").asBoolean()).isFalse();
    }

    @Test
    void linkingCountsTheBillOnceAndUnlinkingRestoresIt() throws Exception {
        long bill = bill("99.90");
        long entry = entry("99.90", due);
        assertThat(send(user, post("/api/notifications/sync"), null).status()).isEqualTo(200);
        assertThat(read("/api/notifications").toString()).contains("RECURRING_CONFIRM_POSTED");
        long count = transactionCount();
        double balance = balance();
        // 1000 opening - 99.90 entry = 900.10 cash; the pending bill takes it to 800.20.
        assertThat(closingBalance()).isEqualByComparingTo("800.20");

        Reply linked = link(bill, entry);

        assertThat(linked.status()).isEqualTo(200);
        assertThat(linked.body().get("status").asString()).isEqualTo("MATERIALIZED");
        assertThat(linked.body().get("linked").asBoolean()).isTrue();
        assertThat(linked.body().get("transactionId").asLong()).isEqualTo(entry);
        assertThat(dueTypes(bill)).isEmpty();
        assertThat(send(user, post("/api/notifications/sync"), null).status()).isEqualTo(200);
        assertThat(read("/api/notifications").toString()).doesNotContain("Internet");
        assertThat(closingBalance()).isEqualByComparingTo("900.10");
        assertThat(transactionCount()).isEqualTo(count);
        assertThat(balance()).isEqualTo(balance);
        assertThat(read("/api/transactions/" + entry).get("commitmentId").isNull()).isTrue();

        // Reverse would delete the person's entry: refused.
        assertRefused(send(user, post(occurrence(bill, "reverse")), null), "OCCURRENCE_LINKED");

        Reply unlinked = send(user, post(occurrence(bill, "unlink")), null);
        assertThat(unlinked.status()).isEqualTo(200);
        assertThat(unlinked.body().get("status").asString()).isEqualTo("SCHEDULED");
        assertThat(unlinked.body().get("linked").asBoolean()).isFalse();
        assertThat(unlinked.body().get("transactionId").isNull()).isTrue();
        assertThat(transactionCount()).isEqualTo(count);
        assertThat(dueTypes(bill)).containsExactly("RECURRING_CONFIRM_POSTED");
        assertThat(closingBalance()).isEqualByComparingTo("800.20");
        assertRefused(send(user, post(occurrence(bill, "unlink")), null),
                "OCCURRENCE_NOT_LINKED");
    }

    @Test
    void anotherUsersEntryIsNotFound() throws Exception {
        long bill = bill("99.90");
        long mine = entry("99.90", due);
        TestUser other = registerUser();
        Reply reply = send(other, post(occurrence(bill, "link")),
                "{\"transactionId\": %d}".formatted(mine));
        assertThat(reply.status()).isEqualTo(404);
        assertThat(link(bill, 999_999_999L).status()).isEqualTo(404);

        long theirAccount = send(other, post("/api/accounts"),
                "{\"name\": \"Outra\", \"type\": \"CHECKING\", \"openingBalance\": 0}")
                .body().get("id").asLong();
        long theirs = send(other, post("/api/transactions"), """
                {"type": "EXPENSE", "amount": 99.90, "description": "Alheio", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(due, categoryId(other, "Assinaturas", CategoryType.EXPENSE),
                theirAccount)).body().get("id").asLong();
        assertThat(link(bill, theirs).status()).isEqualTo(404);
    }

    @Test
    void ineligibleEntriesAreRefusedWithTypedCodes() throws Exception {
        long bill = bill("99.90");
        long income = create("/api/transactions", """
                {"type": "INCOME", "amount": 99.90, "description": "Entrada", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(due, categoryId(user, "Salário", CategoryType.INCOME), accountId));
        assertRefused(link(bill, income), "OCCURRENCE_LINK_KIND_MISMATCH");

        long dollars = create("/api/transactions", """
                {"type": "EXPENSE", "amount": 99.90, "description": "Em dólar", "date": "%s",
                 "categoryId": %d, "currency": "USD"}
                """.formatted(due, expense));
        assertRefused(link(bill, dollars), "OCCURRENCE_LINK_CURRENCY_MISMATCH");

        long entry = entry("99.90", due);
        long second = bill("99.90");
        assertThat(link(second, entry).status()).isEqualTo(200);
        assertRefused(link(bill, entry), "OCCURRENCE_LINK_ENTRY_TAKEN");
        assertThat(read(occurrence(bill, "link-candidates"))).isEmpty();

        // Already posted, skipped.
        long other = entry("99.90", due);
        assertRefused(link(second, other), "OCCURRENCE_ALREADY_MATERIALIZED");
        assertThat(read(occurrence(second, "link-candidates"))).isEmpty();
        assertThat(send(user, post(occurrence(bill, "skip")), null).status()).isEqualTo(200);
        assertRefused(link(bill, other), "OCCURRENCE_SKIPPED");
        assertThat(read(occurrence(bill, "link-candidates"))).isEmpty();
    }

    @Test
    void concurrentLinksEndInExactlyOne() throws Exception {
        long bill = bill("99.90");
        long first = entry("99.90", due);
        long second = entry("99.90", due);

        CompletableFuture<Reply> a = CompletableFuture.supplyAsync(() -> attempt(bill, first));
        CompletableFuture<Reply> b = CompletableFuture.supplyAsync(() -> attempt(bill, second));

        assertThat(List.of(a.get().status(), b.get().status()))
                .containsExactlyInAnyOrder(200, 422);
        boolean firstWon = a.get().status() == 200;
        assertRefused(firstWon ? b.get() : a.get(), "OCCURRENCE_ALREADY_MATERIALIZED");
        JsonNode persisted = item(bill, due);
        assertThat(persisted.get("transactionId").asLong()).isEqualTo(firstWon ? first : second);
        assertThat(persisted.get("linked").asBoolean()).isTrue();
    }

    private BigDecimal closingBalance() throws Exception {
        return read("/api/forecast?days=30").get("byCurrency").get(0)
                .get("closingBalance").decimalValue();
    }

    private JsonNode item(long bill, LocalDate date) throws Exception {
        return read("/api/commitments/%d/occurrences?from=%s&to=%s".formatted(bill, date, date))
                .get("occurrences").get(0);
    }

    private void markFailed(long bill) throws Exception {
        assertThat(send(user, post(occurrence(bill, "skip")), null).status()).isEqualTo(200);
        jdbc.update("""
                update commitment_occurrences
                set status = 'FAILED', failure_code = 'ACCOUNT_ARCHIVED', failure_message = 'x'
                where commitment_id = ?
                """, bill);
    }

    @Test
    void failedBillWithLikelyEntryIsAQuestionNotAFailure() throws Exception {
        long bill = bill("99.90");
        markFailed(bill);
        assertThat(dueTypes(bill)).containsExactly("RECURRING_FAILED");
        assertThat(item(bill, due).get("confirmationDue").asBoolean()).isFalse();

        entry("99.90", due);

        assertThat(dueTypes(bill)).containsExactly("RECURRING_CONFIRM_POSTED");
        assertThat(item(bill, due).get("confirmationDue").asBoolean()).isTrue();
    }

    @Test
    void upcomingBillWithLikelyEntryIsAlreadyAQuestion() throws Exception {
        due = today.plusDays(1);
        long bill = bill("99.90");
        assertThat(dueTypes(bill)).containsExactly("RECURRING_DUE_SOON");
        assertThat(item(bill, due).get("confirmationDue").asBoolean()).isFalse();

        entry("99.90", today);

        assertThat(dueTypes(bill)).containsExactly("RECURRING_CONFIRM_POSTED");
        assertThat(item(bill, due).get("confirmationDue").asBoolean()).isTrue();
    }

    @Test
    void theEntryWindowFollowsTheOccurrenceNotTheCaller() throws Exception {
        due = today;
        long bill = bill("99.90");
        LocalDate moved = today.minusDays(40);
        assertThat(send(user, post(occurrence(bill, "reschedule")),
                "{\"newDate\": \"%s\"}".formatted(moved)).status()).isEqualTo(200);
        entry("99.90", moved);

        // Default due feed, notification sync and preview must give one answer.
        assertThat(dueTypes(bill)).containsExactly("RECURRING_CONFIRM_POSTED");
        assertThat(send(user, post("/api/notifications/sync"), null).status()).isEqualTo(200);
        assertThat(read("/api/notifications").toString()).contains("RECURRING_CONFIRM_POSTED");
        assertThat(item(bill, due).get("confirmationDue").asBoolean()).isTrue();
    }

    @Test
    void purchaseConvertedFromALinkedEntryCannotSettleASecondBill() throws Exception {
        long card = create("/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 500.00,
                 "closingDay": 10, "dueDay": 17}
                """);
        long source = entry("39.90", due);
        assertThat(link(bill("39.90"), source).status()).isEqualTo(200);
        long purchase = create("/api/credit-cards/%d/purchases".formatted(card), """
                {"description": "Convertida", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": 39.90, "installmentCount": 1}
                """.formatted(expense, due));
        jdbc.update("update credit_card_purchases set legacy_transaction_id = ? where id = ?",
                source, purchase);
        long cardBill = create("/api/commitments", """
                {"description": "Streaming", "amount": 39.90, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s", "targetKind": "CREDIT_CARD_PURCHASE",
                 "creditCardId": %d, "installmentCount": 1}
                """.formatted(expense, due, card));

        assertThat(read(occurrence(cardBill, "link-candidates"))).isEmpty();
        assertRefused(send(user, post(occurrence(cardBill, "link")),
                "{\"cardPurchaseId\": %d}".formatted(purchase)), "OCCURRENCE_LINK_ENTRY_TAKEN");
    }

    @Test
    void anotherUsersPurchaseIsNeverLocked() throws Exception {
        TestUser other = registerUser();
        long card = send(other, post("/api/credit-cards"), """
                {"name": "Alheio", "brand": "VISA", "creditLimit": 500.00,
                 "closingDay": 10, "dueDay": 17}
                """).body().get("id").asLong();
        long theirs = send(other, post("/api/credit-cards/%d/purchases".formatted(card)), """
                {"description": "Alheia", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": 39.90, "installmentCount": 1}
                """.formatted(categoryId(other, "Assinaturas", CategoryType.EXPENSE), due))
                .body().get("id").asLong();
        long bill = bill("39.90");
        try (Connection holder = dataSource.getConnection()) {
            holder.setAutoCommit(false);
            holder.createStatement().execute(
                    "select 1 from credit_card_purchases where id = " + theirs + " for update");
            CompletableFuture<Integer> answer = CompletableFuture.supplyAsync(() -> {
                try {
                    return send(user, post(occurrence(bill, "link")),
                            "{\"cardPurchaseId\": %d}".formatted(theirs)).status();
                } catch (Exception failure) {
                    throw new IllegalStateException(failure);
                }
            });
            try {
                assertThat(answer.get(10, TimeUnit.SECONDS)).isEqualTo(404);
            } finally {
                holder.rollback();
            }
        }
    }

    @Test
    void undoingAStatementImportReturnsTheLinkedBillToPending() throws Exception {
        long bill = bill("99.90");
        long batch = importStatement();
        long imported = read("/api/transactions").get("content").get(0).get("id").asLong();
        assertThat(link(bill, imported).status()).isEqualTo(200);

        assertThat(send(user, post("/api/statement-imports/%d/undo".formatted(batch)), null)
                .status()).isEqualTo(200);

        assertThat(item(bill, due).get("status").asString()).isEqualTo("SCHEDULED");
        assertThat(item(bill, due).get("linked").asBoolean()).isFalse();
        assertThat(transactionCount()).isZero();

        // Imported again it is a new entry: offered, never tied by itself.
        importStatement();
        assertThat(read(occurrence(bill, "link-candidates"))).hasSize(1);
        assertThat(item(bill, due).get("status").asString()).isEqualTo("SCHEDULED");
    }

    private long importStatement() throws Exception {
        String ofx = """
                OFXHEADER:100
                DATA:OFXSGML

                <OFX>
                <BANKMSGSRSV1><STMTTRNRS><STMTRS>
                <CURDEF>BRL
                <BANKTRANLIST>
                <STMTTRN>
                <TRNTYPE>DEBIT
                <DTPOSTED>%s
                <TRNAMT>-99.90
                <FITID>FIT-LINK-1
                <NAME>Fibra
                </STMTTRN>
                </BANKTRANLIST>
                </STMTRS></STMTTRNRS></BANKMSGSRSV1>
                </OFX>
                """.formatted(due.format(DateTimeFormatter.BASIC_ISO_DATE));
        MvcResult upload = mockMvc.perform(multipart("/api/statement-imports")
                        .file(new MockMultipartFile("file", "extrato.ofx",
                                "application/octet-stream", ofx.getBytes(StandardCharsets.UTF_8)))
                        .param("accountId", String.valueOf(accountId))
                        .cookie(user.session()).with(csrf()))
                .andReturn();
        JsonNode batch = objectMapper.readTree(
                upload.getResponse().getContentAsString(StandardCharsets.UTF_8));
        long id = batch.get("id").asLong();
        long itemId = batch.get("items").get(0).get("id").asLong();
        assertThat(send(user, patch("/api/statement-imports/%d/items/%d".formatted(id, itemId)),
                "{\"selectedCategoryId\": %d}".formatted(expense)).status()).isEqualTo(200);
        assertThat(send(user, post("/api/statement-imports/%d/confirm".formatted(id)), null)
                .status()).isEqualTo(200);
        return id;
    }

    private Reply attempt(long bill, long entry) {
        try {
            return link(bill, entry);
        } catch (Exception failure) {
            throw new IllegalStateException(failure);
        }
    }

    @Test
    void deletingTheLinkedEntryReturnsTheBillToPending() throws Exception {
        long bill = bill("99.90");
        long entry = entry("99.90", due);
        assertThat(link(bill, entry).status()).isEqualTo(200);

        assertThat(send(user, delete("/api/transactions/" + entry), null).status())
                .isEqualTo(204);

        JsonNode item = read("/api/commitments/%d/occurrences?from=%s&to=%s"
                .formatted(bill, due, due)).get("occurrences").get(0);
        assertThat(item.get("status").asString()).isEqualTo("SCHEDULED");
        assertThat(item.get("linked").asBoolean()).isFalse();
        assertThat(item.get("materializedAt").isNull()).isTrue();
        assertThat(dueTypes(bill)).containsExactly("RECURRING_OVERDUE");
    }

    @Test
    void cardPurchaseCanBeLinkedAndCancellingItReleasesTheBill() throws Exception {
        long card = create("/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 500.00,
                 "closingDay": 10, "dueDay": 17}
                """);
        long bill = create("/api/commitments", """
                {"description": "Streaming", "amount": 39.90, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s", "targetKind": "CREDIT_CARD_PURCHASE",
                 "creditCardId": %d, "installmentCount": 1}
                """.formatted(expense, due, card));
        long purchase = create("/api/credit-cards/%d/purchases".formatted(card), """
                {"description": "Streaming", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": 39.90, "installmentCount": 1}
                """.formatted(expense, due));
        assertThat(dueTypes(bill)).containsExactly("RECURRING_CONFIRM_POSTED");
        assertRefused(link(bill, entry("39.90", due)), "OCCURRENCE_LINK_KIND_MISMATCH");

        Reply linked = send(user, post(occurrence(bill, "link")),
                "{\"cardPurchaseId\": %d}".formatted(purchase));
        assertThat(linked.status()).isEqualTo(200);
        assertThat(linked.body().get("cardPurchaseId").asLong()).isEqualTo(purchase);
        assertThat(dueTypes(bill)).isEmpty();

        assertThat(send(user, post("/api/credit-cards/%d/purchases/%d/cancel"
                .formatted(card, purchase)), null).status()).isEqualTo(200);

        JsonNode item = read("/api/commitments/%d/occurrences?from=%s&to=%s"
                .formatted(bill, due, due)).get("occurrences").get(0);
        assertThat(item.get("status").asString()).isEqualTo("SCHEDULED");
        assertThat(item.get("cardPurchaseId").isNull()).isTrue();
        assertThat(item.get("linked").asBoolean()).isFalse();
    }
}
