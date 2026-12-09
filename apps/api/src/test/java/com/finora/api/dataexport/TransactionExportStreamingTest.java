package com.finora.api.dataexport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;

import com.finora.api.category.CategoryType;
import jakarta.persistence.EntityManager;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.hibernate.engine.spi.SessionImplementor;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;

/**
 * RF-16: 5,000 transactions leave in one streamed response, read in keyset
 * batches of 500 (ten full batches and the empty read that proves the end),
 * with the persistence context emptied after every batch.
 */
class TransactionExportStreamingTest extends DataExportTestSupport {

    private static final int ROWS = 5_000;
    private static final int BATCH = 500;

    @MockitoSpyBean
    private TransactionBatchReader batchReader;

    @Autowired
    private EntityManager entityManager;

    private TestUser owner;
    private TestUser neighbour;

    /** Sizes returned by each batch read, in call order. */
    private final List<Integer> returnedSizes = Collections.synchronizedList(new ArrayList<>());
    /** Entities in the persistence context when each read began. */
    private final List<Integer> managedAtStart = Collections.synchronizedList(new ArrayList<>());
    /** Entities in the persistence context right after each read returned. */
    private final List<Integer> managedAfterRead = Collections.synchronizedList(new ArrayList<>());

    @BeforeEach
    void bulkData() throws Exception {
        owner = registerUser("Titular");
        neighbour = registerUser("Vizinho");
        bulkInsertTransactions(owner.id(), categoryId(owner, "Compras", CategoryType.EXPENSE), ROWS);
        bulkInsertTransactions(neighbour.id(),
                categoryId(neighbour, "Compras", CategoryType.EXPENSE), 120);

        doAnswer(invocation -> {
            managedAtStart.add(managedEntities());
            Object batch = invocation.callRealMethod();
            returnedSizes.add(((List<?>) batch).size());
            managedAfterRead.add(managedEntities());
            return batch;
        }).when(batchReader).readBatch(any(), anyLong(), anyInt());
    }

    private int managedEntities() {
        return entityManager.unwrap(SessionImplementor.class)
                .getPersistenceContext().getNumberOfManagedEntities();
    }

    @Test
    void fiveThousandTransactionsLeaveInOneStreamedResponseInBatchesOf500() throws Exception {
        MvcResult result = exportResult("/api/exports/transactions.csv", owner);

        String body = result.getResponse().getContentAsString();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        assertThat(dataLines(body)).hasSize(ROWS);
        assertThat(dataLines(body)).allMatch(line -> line.contains("synthetic-"));

        // 10 full batches, then the empty read that proves there is nothing left.
        List<Integer> expected = new ArrayList<>(Collections.nCopies(ROWS / BATCH, BATCH));
        expected.add(0);
        assertThat(returnedSizes).containsExactlyElementsOf(expected);
    }

    @Test
    void persistenceContextIsEmptiedAfterEveryBatchSoMemoryStaysBounded() throws Exception {
        exportResult("/api/exports/transactions.csv", owner);

        // Every read starts from an empty context: the previous batch was cleared.
        assertThat(managedAtStart).hasSize(ROWS / BATCH + 1).containsOnly(0);
        // The reads do load managed entities (so the check above can fail), but
        // never more than one batch plus its few parents (category, account).
        assertThat(managedAfterRead.subList(0, ROWS / BATCH)).allMatch(n -> n >= BATCH && n < BATCH + 10);
    }

    @Test
    void anotherOwnersRowsNeverEnterTheStream() throws Exception {
        String body = exportBody("/api/exports/transactions.csv", neighbour);

        assertThat(dataLines(body)).hasSize(120);
        assertThat(returnedSizes).containsExactly(120);
    }
}
