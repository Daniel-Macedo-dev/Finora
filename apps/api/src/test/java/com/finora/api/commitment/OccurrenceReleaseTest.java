package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.commitment.occurrence.OccurrenceDtos.ProcessDueResponse;
import com.finora.api.commitment.occurrence.OccurrenceMaterializer;
import com.finora.api.commitment.occurrence.OccurrenceService;
import com.finora.api.common.MutableClock;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Taking away the entry linked to a date of an automatic bill leaves the date
 * waiting for the person: the run never posts it by itself.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class OccurrenceReleaseTest extends AbstractIntegrationTest {

    private static final String CODE = "OCCURRENCE_ENTRY_REMOVED";
    private static final String MESSAGE =
            "O lançamento ligado a esta data foi retirado. Lance, pule ou ligue outro.";

    @TestConfiguration
    static class ClockConfig {
        @Bean
        @Primary
        MutableClock releaseTestClock() {
            return new MutableClock(Instant.parse("2027-03-10T12:00:00Z"));
        }
    }

    /** Every way a link is released. */
    private enum Way { IMPORT_UNDONE, ENTRY_DELETED, PURCHASE_CANCELLED, UNLINKED }

    private enum Action { POST, SKIP, LINK }

    private enum Stop { PAUSED, ENDED }

    @FunctionalInterface
    private interface Release {
        void run() throws Exception;
    }

    @Autowired
    private MutableClock clock;

    @Autowired
    private OccurrenceService occurrenceService;

    @Autowired
    private JdbcTemplate jdbc;

    @MockitoSpyBean
    private OccurrenceMaterializer materializer;

    private TestUser user;
    private Long expense;
    private long accountId;
    private long cardId;
    private LocalDate today;
    private LocalDate due;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        due = today.minusDays(2);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        accountId = create("/api/accounts",
                "{\"name\": \"Conta\", \"type\": \"CHECKING\", \"openingBalance\": 1000.00}");
        cardId = create("/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 500.00,
                 "closingDay": 10, "dueDay": 17}
                """);
    }

    // ── an automatic bill: the date waits ────────────────────────────────────

    @ParameterizedTest
    @EnumSource(Way.class)
    void aReleasedDateOfAnAutomaticBillWaitsForThePerson(Way way) throws Exception {
        long bill = bill(way, "AUTOMATIC");
        link(way, bill).run();

        assertWaiting(bill);
        assertThat(failures(bill)).isEqualTo(1);
        int posted = posted();

        assertThat(run()).isEqualTo(new ProcessDueResponse(0, 0, 1));
        assertThat(run()).isEqualTo(new ProcessDueResponse(0, 0, 1));
        assertThat(posted()).isEqualTo(posted);
        assertWaiting(bill);
    }

    @Test
    void anImportUndoneAndImportedAgainMakesTheMoneyLeaveOnce() throws Exception {
        long bill = bill(Way.IMPORT_UNDONE, "AUTOMATIC");
        link(Way.IMPORT_UNDONE, bill).run();

        run();
        assertThat(posted()).isZero();

        importStatement(today);
        assertOk(post(occurrence(bill, "link")),
                "{\"transactionId\": %d}".formatted(newestTransaction()));
        run();

        assertThat(posted()).isEqualTo(1);
        assertThat(read("/api/accounts/" + accountId).get("currentBalance").decimalValue())
                .isEqualByComparingTo(new BigDecimal("900.10"));
        assertThat(failures(bill)).isZero();
    }

    static Stream<Arguments> waysAndActions() {
        return Arrays.stream(Way.values()).flatMap(way ->
                Arrays.stream(Action.values()).map(action -> Arguments.of(way, action)));
    }

    @ParameterizedTest
    @MethodSource("waysAndActions")
    void thePersonSettlesAReleasedDate(Way way, Action action) throws Exception {
        long bill = bill(way, "AUTOMATIC");
        link(way, bill).run();
        assertThat(failures(bill)).isEqualTo(1);
        int posted = posted();

        switch (action) {
            case POST -> {
                assertOk(post(occurrence(bill, "materialize")), null);
                MvcResult again = send(post(occurrence(bill, "materialize")), null);
                assertThat(again.getResponse().getStatus()).isEqualTo(422);
                assertThat(body(again).get("code").asString())
                        .isEqualTo("OCCURRENCE_ALREADY_MATERIALIZED");
                posted++;
                assertThat(item(bill).get("status").asString()).isEqualTo("MATERIALIZED");
                assertThat(item(bill).get("failureCode").isNull()).isTrue();
            }
            case SKIP -> {
                assertOk(post(occurrence(bill, "skip")), null);
                assertThat(item(bill).get("status").asString()).isEqualTo("SKIPPED");
            }
            case LINK -> {
                String request = way == Way.PURCHASE_CANCELLED
                        ? "{\"cardPurchaseId\": %d}".formatted(purchase(today))
                        : "{\"transactionId\": %d}".formatted(entry(today));
                posted = posted();
                assertOk(post(occurrence(bill, "link")), request);
                assertThat(item(bill).get("status").asString()).isEqualTo("MATERIALIZED");
                assertThat(item(bill).get("linked").asBoolean()).isTrue();
                assertThat(item(bill).get("failureCode").isNull()).isTrue();
            }
        }

        assertThat(failures(bill)).isZero();
        run();
        assertThat(posted()).isEqualTo(posted);
    }

    @ParameterizedTest
    @EnumSource(Way.class)
    void aReleasedFutureDateIsNotPostedWhenItsDayComes(Way way) throws Exception {
        due = today.plusDays(5);
        long bill = bill(way, "AUTOMATIC");
        link(way, bill).run();
        int posted = posted();

        advanceDays(5);
        assertThat(run()).isEqualTo(new ProcessDueResponse(0, 0, 1));
        advanceDays(1);
        run();

        assertThat(posted()).isEqualTo(posted);
        assertWaiting(bill);
    }

    @ParameterizedTest
    @EnumSource(Way.class)
    void linkingAndReleasingTwiceStillWaits(Way way) throws Exception {
        long bill = bill(way, "AUTOMATIC");
        link(way, bill).run();
        link(way, bill).run();
        int posted = posted();

        run();

        assertThat(posted()).isEqualTo(posted);
        assertThat(failures(bill)).isEqualTo(1);
        assertWaiting(bill);
    }

    static Stream<Arguments> stoppedBills() {
        return Stream.of(Way.ENTRY_DELETED, Way.UNLINKED).flatMap(way ->
                Arrays.stream(Stop.values()).flatMap(stop ->
                        Stream.of(Arguments.of(way, stop, true), Arguments.of(way, stop, false))));
    }

    @ParameterizedTest
    @MethodSource("stoppedBills")
    void aPausedOrEndedBillKeepsTheReleasedDateWaiting(Way way, Stop stop, boolean stopFirst)
            throws Exception {
        long bill = bill(way, "AUTOMATIC");
        Release release = link(way, bill);
        if (stopFirst) {
            stop(bill, stop);
            release.run();
        } else {
            release.run();
            stop(bill, stop);
        }
        int posted = posted();

        run();
        if (stop == Stop.PAUSED) {
            assertOk(post("/api/commitments/%d/resume".formatted(bill)), null);
            run();
        }

        assertThat(posted()).isEqualTo(posted);
        assertWaiting(bill);
    }

    /** The run reads the date as open, then it is linked and released before the attempt. */
    @ParameterizedTest
    @EnumSource(Way.class)
    void aDateReleasedAfterTheRunChoseItIsNotPosted(Way way) throws Exception {
        long bill = bill(way, "AUTOMATIC");
        int[] posted = new int[1];
        doAnswer(invocation -> {
            CompletableFuture.runAsync(() -> {
                try {
                    link(way, bill).run();
                    posted[0] = posted();
                } catch (Exception failure) {
                    throw new IllegalStateException(failure);
                }
            }).get(30, TimeUnit.SECONDS);
            return invocation.callRealMethod();
        }).when(materializer).attempt(any(), any(), any(), anyBoolean());

        ProcessDueResponse response = run();

        assertThat(posted()).isEqualTo(posted[0]);
        assertThat(response).isEqualTo(new ProcessDueResponse(0, 0, 0));
        assertWaiting(bill);
    }

    // ── any other bill: pending, as before ───────────────────────────────────

    @ParameterizedTest
    @EnumSource(Way.class)
    void aManualBillGetsTheDateBackPendingAndMadeAutomaticDoesNotPostIt(Way way)
            throws Exception {
        long bill = bill(way, "MANUAL");
        link(way, bill).run();
        assertPending(bill);
        int posted = posted();

        makeAutomatic(way, bill);
        run();
        advanceDays(1);
        run();

        assertThat(posted()).isEqualTo(posted);
        assertPending(bill);
    }

    @ParameterizedTest
    @EnumSource(value = Way.class, names = "PURCHASE_CANCELLED", mode = EnumSource.Mode.EXCLUDE)
    void aProjectionOnlyBillGetsTheDateBackPendingAndMadeAutomaticDoesNotPostIt(Way way)
            throws Exception {
        long bill = create("/api/commitments", """
                {"description": "Internet", "amount": 99.90, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s"}
                """.formatted(expense, due));
        link(way, bill).run();
        assertPending(bill);
        int posted = posted();

        makeAutomatic(way, bill);
        run();

        assertThat(posted()).isEqualTo(posted);
        assertPending(bill);
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private long bill(Way way, String mode) throws Exception {
        return create("/api/commitments", definition(way, mode));
    }

    private String definition(Way way, String mode) {
        String target = way == Way.PURCHASE_CANCELLED
                ? "\"targetKind\": \"CREDIT_CARD_PURCHASE\", \"creditCardId\": " + cardId
                : "\"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + accountId;
        return """
                {"description": "Internet", "amount": 99.90, "categoryId": %d, "cadence": "YEARLY",
                 "startDate": "%s", "executionMode": "%s", %s}
                """.formatted(expense, due, mode, target);
    }

    private void makeAutomatic(Way way, long bill) throws Exception {
        assertOk(put("/api/commitments/" + bill), definition(way, "AUTOMATIC"));
    }

    /** Records an entry today, links it to the date and returns how to take it away. */
    private Release link(Way way, long bill) throws Exception {
        String url = occurrence(bill, "link");
        if (way == Way.PURCHASE_CANCELLED) {
            long purchase = purchase(today);
            assertOk(post(url), "{\"cardPurchaseId\": %d}".formatted(purchase));
            return () -> assertOk(post("/api/credit-cards/%d/purchases/%d/cancel"
                    .formatted(cardId, purchase)), null);
        }
        Long batch = way == Way.IMPORT_UNDONE ? importStatement(today) : null;
        long entry = batch != null ? newestTransaction() : entry(today);
        assertOk(post(url), "{\"transactionId\": %d}".formatted(entry));
        return switch (way) {
            case IMPORT_UNDONE -> () ->
                    assertOk(post("/api/statement-imports/%d/undo".formatted(batch)), null);
            case ENTRY_DELETED -> () -> assertThat(
                    send(delete("/api/transactions/" + entry), null).getResponse().getStatus())
                    .isEqualTo(204);
            default -> () -> assertOk(post(occurrence(bill, "unlink")), null);
        };
    }

    private long entry(LocalDate date) throws Exception {
        return create("/api/transactions", """
                {"type": "EXPENSE", "amount": 99.90, "description": "Fibra paga", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(date, expense, accountId));
    }

    private long purchase(LocalDate date) throws Exception {
        return create("/api/credit-cards/%d/purchases".formatted(cardId), """
                {"description": "Fibra", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": 99.90, "installmentCount": 1}
                """.formatted(expense, date));
    }

    private long importStatement(LocalDate date) throws Exception {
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
                <FITID>FIT-RELEASE-1
                <NAME>Fibra
                </STMTTRN>
                </BANKTRANLIST>
                </STMTRS></STMTTRNRS></BANKMSGSRSV1>
                </OFX>
                """.formatted(date.format(DateTimeFormatter.BASIC_ISO_DATE));
        MvcResult upload = mockMvc.perform(multipart("/api/statement-imports")
                        .file(new MockMultipartFile("file", "extrato.ofx",
                                "application/octet-stream", ofx.getBytes(StandardCharsets.UTF_8)))
                        .param("accountId", String.valueOf(accountId))
                        .cookie(user.session()).with(csrf()))
                .andReturn();
        JsonNode batch = body(upload);
        long id = batch.get("id").asLong();
        long itemId = batch.get("items").get(0).get("id").asLong();
        assertOk(patch("/api/statement-imports/%d/items/%d".formatted(id, itemId)),
                "{\"selectedCategoryId\": %d}".formatted(expense));
        assertOk(post("/api/statement-imports/%d/confirm".formatted(id)), null);
        return id;
    }

    private long newestTransaction() {
        return jdbc.queryForObject("select max(id) from transactions where user_id = ?",
                Long.class, user.id());
    }

    private void stop(long bill, Stop stop) throws Exception {
        if (stop == Stop.PAUSED) {
            assertOk(post("/api/commitments/%d/pause".formatted(bill)), null);
        } else {
            assertOk(post("/api/commitments/%d/end".formatted(bill)),
                    "{\"endDate\": \"%s\"}".formatted(today));
        }
    }

    private ProcessDueResponse run() {
        return occurrenceService.processDueForUser(user.id());
    }

    /** Money that left: account entries plus card purchases still standing. */
    private int posted() {
        return jdbc.queryForObject("""
                select (select count(*) from transactions where user_id = ?)
                     + (select count(*) from credit_card_purchases
                        where user_id = ? and status = 'ACTIVE')
                """, Integer.class, user.id(), user.id());
    }

    private void assertWaiting(long bill) throws Exception {
        JsonNode item = item(bill);
        assertThat(item.get("status").asString()).isEqualTo("FAILED");
        assertThat(item.get("failureCode").asString()).isEqualTo(CODE);
        assertThat(item.get("failureMessage").asString()).isEqualTo(MESSAGE);
        assertReleased(item);
    }

    private void assertPending(long bill) throws Exception {
        JsonNode item = item(bill);
        assertThat(item.get("status").asString()).isEqualTo("SCHEDULED");
        assertThat(item.get("failureCode").isNull()).isTrue();
        assertThat(item.get("failureMessage").isNull()).isTrue();
        assertReleased(item);
    }

    private void assertReleased(JsonNode item) {
        assertThat(item.get("linked").asBoolean()).isFalse();
        assertThat(item.get("transactionId").isNull()).isTrue();
        assertThat(item.get("cardPurchaseId").isNull()).isTrue();
        assertThat(item.get("materializedAt").isNull()).isTrue();
    }

    private long failures(long bill) throws Exception {
        return read("/api/commitments/" + bill).get("failedOccurrences").asLong();
    }

    private String occurrence(long bill, String action) {
        return "/api/commitments/%d/occurrences/%s/%s".formatted(bill, due, action);
    }

    private JsonNode item(long bill) throws Exception {
        return read("/api/commitments/%d/occurrences?from=%s&to=%s".formatted(bill, due, due))
                .get("occurrences").get(0);
    }

    private void advanceDays(long days) {
        clock.advance(Duration.ofDays(days));
        today = LocalDate.now(clock);
    }

    private MvcResult send(MockHttpServletRequestBuilder request, String json) throws Exception {
        request.cookie(user.session()).with(csrf());
        if (json != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(json);
        }
        return mockMvc.perform(request).andReturn();
    }

    private JsonNode body(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private void assertOk(MockHttpServletRequestBuilder request, String json) throws Exception {
        MvcResult result = send(request, json);
        assertThat(result.getResponse().getStatus())
                .as(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .isEqualTo(200);
    }

    private JsonNode read(String url) throws Exception {
        MvcResult result = send(get(url), null);
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        return body(result);
    }

    private long create(String url, String json) throws Exception {
        MvcResult result = send(post(url), json);
        assertThat(result.getResponse().getStatus())
                .as(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .isEqualTo(201);
        return body(result).get("id").asLong();
    }
}
