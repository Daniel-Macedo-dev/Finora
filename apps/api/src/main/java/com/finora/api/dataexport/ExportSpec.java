package com.finora.api.dataexport;

import jakarta.persistence.EntityManager;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.ToLongFunction;

/**
 * Everything the exporter needs to know about one set: its columns (the CSV
 * header and the JSON keys are the same names), where its rows come from and
 * how to walk them.
 *
 * <p>The walk is the same for every set: keyset batches
 * ({@code id > :last order by id}, at most {@link ExportPolicy#BATCH_SIZE}
 * rows), and the persistence context is emptied after each batch so memory
 * stays flat however many rows the owner has. A batch shorter than the limit is
 * the last one; a full batch makes one more read, which is how an exact
 * multiple of the batch size ends with an empty read.
 *
 * @param <R> the detached row type, never a managed entity
 */
record ExportSpec<R>(
        List<Column<R>> columns,
        BatchSource<R> source,
        ToLongFunction<R> idOf,
        EntityManager entityManager) {

    /** A named column of a row. */
    record Column<R>(String name, Function<R, ExportValue> value) {
    }

    /** One keyset read: the owner's rows with {@code id > afterId}, by id, at most {@code limit}. */
    @FunctionalInterface
    interface BatchSource<R> {
        List<R> read(Long userId, long afterId, int limit);
    }

    static <R> Column<R> column(String name, Function<R, ExportValue> value) {
        return new Column<>(name, value);
    }

    List<String> columnNames() {
        return columns.stream().map(Column::name).toList();
    }

    /** Hands every row of {@code userId} to {@code sink}, batch by batch; returns the row count. */
    long forEachRow(Long userId, Consumer<R> sink) {
        long count = 0;
        long lastId = 0;
        while (true) {
            List<R> batch = source.read(userId, lastId, ExportPolicy.BATCH_SIZE);
            for (R row : batch) {
                sink.accept(row);
                lastId = idOf.applyAsLong(row);
            }
            count += batch.size();
            entityManager.clear();
            if (batch.size() < ExportPolicy.BATCH_SIZE) {
                return count;
            }
        }
    }
}
