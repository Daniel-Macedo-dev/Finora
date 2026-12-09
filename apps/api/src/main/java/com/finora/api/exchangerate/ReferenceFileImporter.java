package com.finora.api.exchangerate;

import java.io.IOException;
import java.io.InputStream;
import java.util.List;

/**
 * Service provider interface for files that carry exchange rates.
 *
 * <p>An implementation turns one file format (the internal CSV, a central
 * bank's published file, ...) into rows of the internal contract
 * {@code date,from,to,rate}. It only reads: validation (catalogue, limits,
 * future dates), duplicate handling and writing are the same for every format
 * and live in {@link ExchangeRateCsvImporter#read} and the service, so an
 * adapter can be added as a new bean without editing them. Registered
 * implementations are picked by {@link #id()} through
 * {@link ReferenceFileImporterRegistry}.
 */
public interface ReferenceFileImporter {

    /** Stable format name, the value of the {@code format} request parameter. */
    String id();

    /**
     * Reads the whole file. A file-level problem (wrong header, not text, too
     * many rows) is a {@link com.finora.api.common.error.BusinessRuleException}
     * with code {@code EXCHANGE_RATE_IMPORT_INVALID} whose message does not
     * echo file content; a single unusable row is returned as
     * {@link SourceRow#malformed(int)} instead of failing the file.
     */
    List<SourceRow> parse(InputStream in) throws IOException;

    /**
     * One row in the internal contract, still unvalidated text.
     *
     * @param line the line of the source file, for the report
     */
    record SourceRow(int line, String date, String from, String to, String rate) {

        /** A row that could not even be split into the four columns. */
        public static SourceRow malformed(int line) {
            return new SourceRow(line, null, null, null, null);
        }

        public boolean isMalformed() {
            return date == null && from == null && to == null && rate == null;
        }
    }
}
