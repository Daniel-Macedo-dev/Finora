package com.finora.api.dataexport;

import com.finora.api.common.csv.CsvWriter;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.settings.SettingsService;
import jakarta.persistence.EntityManager;
import java.io.BufferedWriter;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import tools.jackson.core.JsonGenerator;
import tools.jackson.core.StreamWriteFeature;
import tools.jackson.databind.ObjectMapper;

/**
 * Builds the export downloads. The owner is resolved here, on the request
 * thread and <em>before</em> the stream exists, because the body runs later on
 * another thread where the security context is not the contract: from then on
 * the user id is a plain value the stream closes over.
 *
 * <p>The body reads in its own read-only transaction (the request's transaction
 * is long gone by then) and writes straight to the response, never holding more
 * than one batch of rows. The log carries counts only, never a value.
 */
@Service
public class DataExportService {

    private static final Logger log = LoggerFactory.getLogger(DataExportService.class);

    static final MediaType CSV = MediaType.parseMediaType("text/csv;charset=UTF-8");
    static final MediaType JSON = MediaType.APPLICATION_JSON;

    /** What the controller needs to answer: the file name, its type and the streamed body. */
    public record Download(String filename, MediaType mediaType, StreamingResponseBody body) {
    }

    private final CurrentUserProvider currentUser;
    private final SettingsService settings;
    private final ExportSpecs specs;
    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final EntityManager entityManager;
    private final TransactionTemplate readOnly;

    public DataExportService(CurrentUserProvider currentUser, SettingsService settings,
            ExportSpecs specs, ObjectMapper objectMapper, Clock clock,
            EntityManager entityManager, PlatformTransactionManager transactionManager) {
        this.currentUser = currentUser;
        this.settings = settings;
        this.specs = specs;
        this.objectMapper = objectMapper;
        this.clock = clock;
        this.entityManager = entityManager;
        this.readOnly = new TransactionTemplate(transactionManager);
        this.readOnly.setReadOnly(true);
        // One point-in-time snapshot for the whole export (PostgreSQL), so a concurrent
        // edit cannot leave a transaction pointing at an account or category the
        // exported arrays do not contain.
        this.readOnly.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }

    /**
     * The CSV of one set.
     *
     * @throws NotFoundException when {@code slug} is not one of the six sets
     */
    public Download csv(String slug) {
        ExportDataset dataset = ExportDataset.fromSlug(slug)
                .orElseThrow(() -> new NotFoundException("Conjunto de exportação não encontrado."));
        Long userId = currentUser.currentUserId();
        ExportSpec<?> spec = specs.of(dataset);
        return new Download(fileName(dataset.slug(), "csv"), CSV,
                out -> inTransaction(() -> writeCsv(dataset, spec, userId, out)));
    }

    /** One JSON document with the six sets, the exchange rates and the base currency. */
    public Download allJson() {
        Long userId = currentUser.currentUserId();
        return new Download(fileName("all", "json"), JSON,
                out -> inTransaction(() -> writeAllJson(userId, out)));
    }

    private String fileName(String name, String extension) {
        return "finora-%s-%s.%s".formatted(name, LocalDate.now(clock), extension);
    }

    private void inTransaction(Runnable work) {
        readOnly.executeWithoutResult(status -> work.run());
    }

    // ── CSV ─────────────────────────────────────────────────────────────

    private <R> void writeCsv(ExportDataset dataset, ExportSpec<R> spec, Long userId,
            OutputStream out) {
        BufferedWriter writer = new BufferedWriter(new OutputStreamWriter(out, StandardCharsets.UTF_8));
        CsvWriter csv = new CsvWriter(writer);
        spec.columnNames().forEach(csv::text);
        csv.endRow();
        long rows = spec.forEachRow(userId, row -> {
            for (ExportSpec.Column<R> column : spec.columns()) {
                column.value().apply(row).toCsv(csv);
            }
            csv.endRow();
        });
        csv.flush();
        log.info("export csv dataset={} rows={}", dataset.slug(), rows);
    }

    // ── all.json ────────────────────────────────────────────────────────

    private void writeAllJson(Long userId, OutputStream out) {
        // Read before the first byte: a failure here can still become a clean error response.
        String baseCurrency = settings.forUser(userId).getBaseCurrency().name();
        // The settings row is a managed entity: drop it so the first batch starts empty.
        entityManager.clear();

        // A failed export must stay detectably broken. With the defaults, close() would
        // write every missing ']' and '}' and hand the client a valid but incomplete
        // document, so both auto-close features are off: on failure nothing is completed.
        try (JsonGenerator json = objectMapper.writer()
                .without(StreamWriteFeature.AUTO_CLOSE_CONTENT)
                .without(StreamWriteFeature.AUTO_CLOSE_TARGET)
                .createGenerator(out)) {
            json.writeStartObject();
            json.writeName("schemaVersion");
            json.writeNumber(ExportPolicy.SCHEMA_VERSION);
            json.writeName("exportedAt");
            json.writeString(Instant.now(clock).toString());
            writeStringArray(json, "coveredSets", ExportPolicy.coveredSets());
            writeStringArray(json, "notCoveredSets", ExportPolicy.NOT_COVERED_SETS);

            json.writeName(ExportPolicy.SETTINGS_KEY);
            json.writeStartObject();
            json.writeName("baseCurrency");
            json.writeString(baseCurrency);
            json.writeEndObject();

            StringBuilder counts = new StringBuilder();
            for (ExportDataset dataset : ExportDataset.values()) {
                long rows = writeArray(json, dataset.jsonKey(), specs.of(dataset), userId);
                counts.append(' ').append(dataset.jsonKey()).append('=').append(rows);
            }
            long rates = writeArray(json, ExportPolicy.EXCHANGE_RATES_KEY, specs.exchangeRates(), userId);
            counts.append(' ').append(ExportPolicy.EXCHANGE_RATES_KEY).append('=').append(rates);

            json.writeEndObject();
            json.flush();
            log.info("export json{}", counts);
        }
    }

    private static void writeStringArray(JsonGenerator json, String name, List<String> values) {
        json.writeName(name);
        json.writeStartArray();
        values.forEach(json::writeString);
        json.writeEndArray();
    }

    private <R> long writeArray(JsonGenerator json, String name, ExportSpec<R> spec, Long userId) {
        json.writeName(name);
        json.writeStartArray();
        long rows = spec.forEachRow(userId, row -> {
            json.writeStartObject();
            for (ExportSpec.Column<R> column : spec.columns()) {
                json.writeName(column.name());
                column.value().apply(row).toJson(json);
            }
            json.writeEndObject();
        });
        json.writeEndArray();
        return rows;
    }
}
