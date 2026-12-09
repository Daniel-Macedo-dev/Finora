package com.finora.api.dataexport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;

import com.finora.api.category.CategoryType;
import jakarta.persistence.EntityManager;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.hibernate.engine.spi.SessionImplementor;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;

/**
 * RF-16: {@code all.json} is one streamed, valid JSON document; transactions
 * and exchange rates leave through the same keyset batches of 500 with the
 * persistence context cleared per batch.
 */
class AllJsonExportStreamingTest extends DataExportTestSupport {

    private static final int TRANSACTIONS = 5_000;
    private static final int RATES = 1_200;

    @MockitoSpyBean
    private TransactionBatchReader transactionReader;

    @MockitoSpyBean
    private ExchangeRateBatchReader rateReader;

    @Autowired
    private EntityManager entityManager;

    private TestUser owner;
    private TestUser neighbour;

    private final List<Integer> transactionBatches = Collections.synchronizedList(new ArrayList<>());
    private final List<Integer> transactionManagedAtStart = Collections.synchronizedList(new ArrayList<>());
    private final List<Integer> rateBatches = Collections.synchronizedList(new ArrayList<>());
    private final List<Integer> rateManagedAtStart = Collections.synchronizedList(new ArrayList<>());

    @BeforeEach
    void bulkData() throws Exception {
        owner = registerUser("Titular");
        neighbour = registerUser("Vizinho");
        bulkInsertTransactions(owner.id(), categoryId(owner, "Compras", CategoryType.EXPENSE),
                TRANSACTIONS);
        bulkInsertTransactions(neighbour.id(),
                categoryId(neighbour, "Compras", CategoryType.EXPENSE), 50);
        bulkInsertRates(owner.id(), RATES);
        bulkInsertRates(neighbour.id(), 30);

        doAnswer(invocation -> {
            transactionManagedAtStart.add(managedEntities());
            Object batch = invocation.callRealMethod();
            transactionBatches.add(((List<?>) batch).size());
            return batch;
        }).when(transactionReader).readBatch(any(), anyLong(), anyInt());
        doAnswer(invocation -> {
            rateManagedAtStart.add(managedEntities());
            Object batch = invocation.callRealMethod();
            rateBatches.add(((List<?>) batch).size());
            return batch;
        }).when(rateReader).readBatch(any(), anyLong(), anyInt());
    }

    private int managedEntities() {
        return entityManager.unwrap(SessionImplementor.class)
                .getPersistenceContext().getNumberOfManagedEntities();
    }

    @Test
    void allJsonIsOneValidDocumentWithEverySetAndTheSchemaDeclaration() throws Exception {
        MvcResult result = exportResult("/api/exports/all.json", owner);

        JsonNode root = objectMapper.readTree(result.getResponse().getContentAsString());

        assertThat(root.get("schemaVersion").asInt()).isEqualTo(1);
        assertThat(root.get("coveredSets")).extracting(JsonNode::asString)
                .contains("transactions", "accounts", "categories", "creditCards", "goals",
                        "wishlist", "exchangeRates", "settings");
        assertThat(root.at("/settings/baseCurrency").asString()).isEqualTo("BRL");
        assertThat(root.get("transactions")).hasSize(TRANSACTIONS);
        assertThat(root.get("exchangeRates")).hasSize(RATES);
        assertThat(root.get("transactions").get(0).get("financiallyActive").asBoolean()).isTrue();
    }

    @Test
    void transactionsLeaveInTenFullBatchesPlusTheFinalEmptyRead() throws Exception {
        exportResult("/api/exports/all.json", owner);

        List<Integer> expected = new ArrayList<>(Collections.nCopies(10, 500));
        expected.add(0);
        assertThat(transactionBatches).containsExactlyElementsOf(expected);
        assertThat(transactionManagedAtStart).hasSize(11).containsOnly(0);
    }

    @Test
    void exchangeRatesLeaveInBatchesOf500500And200() throws Exception {
        exportResult("/api/exports/all.json", owner);

        assertThat(rateBatches).containsExactly(500, 500, 200);
        assertThat(rateManagedAtStart).hasSize(3).containsOnly(0);
    }

    @Test
    void aReadThatFailsMidStreamLeavesTruncatedJsonThatDoesNotParse() throws Exception {
        AtomicInteger calls = new AtomicInteger();
        doAnswer(invocation -> {
            if (calls.incrementAndGet() == 2) {
                throw new IllegalStateException("simulated read failure");
            }
            return invocation.callRealMethod();
        }).when(transactionReader).readBatch(any(), anyLong(), anyInt());

        MvcResult started = mockMvc.perform(post("/api/exports/all.json")
                        .cookie(owner.session()).with(csrf()))
                .andExpect(request().asyncStarted())
                .andReturn();
        try {
            started.getAsyncResult(30_000);
        } catch (IllegalStateException | IllegalArgumentException ignored) {
            // the stream failed, which is the point: what matters is the body left behind
        }
        String body = started.getResponse().getContentAsString(StandardCharsets.UTF_8);

        assertThat(body).contains("\"transactions\":[{");
        // A cut after a finished row may end in '}', but never in the closers of the document.
        assertThat(body.stripTrailing()).doesNotEndWith("]}");
        assertThat(body).doesNotContain("\"exchangeRates\":[");
        assertThatThrownBy(() -> objectMapper.readTree(body)).isInstanceOf(JacksonException.class);
    }

    @Test
    void anotherOwnersTransactionsAndRatesNeverEnterTheDocument() throws Exception {
        String body = exportResult("/api/exports/all.json", neighbour).getResponse()
                .getContentAsString();

        JsonNode root = objectMapper.readTree(body);
        assertThat(root.get("transactions")).hasSize(50);
        assertThat(root.get("exchangeRates")).hasSize(30);
        assertThat(transactionBatches).containsExactly(50);
        assertThat(rateBatches).containsExactly(30);
    }
}
