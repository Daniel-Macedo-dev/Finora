package com.finora.api.statementimport;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.statementimport.StatementImportDtos.ConfirmRequest;
import com.finora.api.statementimport.StatementImportDtos.ConfirmResponse;
import com.finora.api.statementimport.StatementImportDtos.ItemResult;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Idempotent batch confirmation: items are materialized independently, each
 * in its own database transaction, so a single invalid row never silently
 * rolls back unrelated valid rows and no request ever holds one enormous
 * transaction across thousands of rows. Retrying (FAILED/SKIPPED items) and
 * repeating a confirmation are safe — the per-item claim plus the partial
 * unique index guarantee at most one live transaction per item.
 *
 * <p>A batch whose denomination is an assumption rather than a declaration
 * needs {@code acknowledgeAccountCurrency} before anything is materialized.
 * That confirmation is consent only: it enters no fingerprint and no identity,
 * so an acknowledged confirmation is exactly as idempotent as any other.
 */
@Service
public class StatementConfirmationService {

    /** Bounded confirmation size per request; the frontend chunks above it. */
    static final int MAX_CONFIRM_ITEMS = 500;

    private static final Logger log = LoggerFactory.getLogger(StatementConfirmationService.class);

    private final StatementImportBatchRepository batches;
    private final StatementImportItemRepository items;
    private final StatementMaterializationService materialization;
    private final StatementBatchStatusService batchStatus;
    private final com.finora.api.identity.CurrentUserProvider currentUser;

    public StatementConfirmationService(StatementImportBatchRepository batches,
                                        StatementImportItemRepository items,
                                        StatementMaterializationService materialization,
                                        StatementBatchStatusService batchStatus,
                                        com.finora.api.identity.CurrentUserProvider currentUser) {
        this.batches = batches;
        this.items = items;
        this.materialization = materialization;
        this.batchStatus = batchStatus;
        this.currentUser = currentUser;
    }

    /**
     * Confirms the requested items (or every eligible one). Deliberately not
     * transactional at this level — each item commits or fails alone.
     */
    public ConfirmResponse confirm(Long batchId, ConfirmRequest request) {
        Long userId = currentUser.currentUserId();
        StatementImportBatch batch = batches.findByIdAndUserId(batchId, userId)
                .orElseThrow(() -> new NotFoundException("Importação de extrato", batchId));
        if (batch.getStatus() != StatementImportStatus.PREVIEW_READY
                && batch.getStatus() != StatementImportStatus.PARTIALLY_COMPLETED
                && batch.getStatus() != StatementImportStatus.COMPLETED) {
            throw new BusinessRuleException("STATEMENT_BATCH_NOT_CONFIRMABLE",
                    batch.getStatus() == StatementImportStatus.NEEDS_MAPPING
                            ? "Configure e processe o mapeamento das colunas antes de confirmar."
                            : "Este lote não está em uma etapa confirmável.");
        }

        List<StatementImportItem> all =
                items.findAllByBatchIdAndUserIdOrderBySourceIndexAsc(batch.getId(), userId);
        List<Long> targetIds;
        if (request != null && request.itemIds() != null && !request.itemIds().isEmpty()) {
            var requested = new java.util.LinkedHashSet<>(request.itemIds());
            targetIds = all.stream()
                    .map(StatementImportItem::getId)
                    .filter(requested::contains)
                    .toList();
            if (targetIds.size() != requested.size()) {
                throw new NotFoundException(
                        "Um ou mais lançamentos não foram encontrados neste lote.");
            }
        } else {
            // Every included pending item is targeted — duplicates and other
            // non-importable rows get structured results instead of being
            // silently omitted.
            targetIds = all.stream()
                    .filter(item -> item.isIncluded()
                            && (item.getStatus() == StatementImportItemStatus.READY
                                    || item.getStatus() == StatementImportItemStatus.FAILED
                                    || item.getStatus() == StatementImportItemStatus.SKIPPED))
                    .map(StatementImportItem::getId)
                    .toList();
        }
        if (targetIds.size() > MAX_CONFIRM_ITEMS) {
            throw new BusinessRuleException("STATEMENT_CONFIRM_TOO_LARGE",
                    "Confirme no máximo %d lançamentos por requisição."
                            .formatted(MAX_CONFIRM_ITEMS));
        }
        requireCurrencyAcknowledgement(batch, all, targetIds,
                request != null && request.acknowledged());

        List<ItemResult> results = new ArrayList<>(targetIds.size());
        for (Long itemId : targetIds) {
            results.add(materializeSafely(userId, batch.getId(), itemId));
        }
        return batchStatus.confirmOutcome(batch.getId(), userId, results);
    }

    /**
     * Refuses a confirmation that would create money under an unacknowledged
     * currency assumption.
     *
     * <p>Thrown before the first item is touched, and deliberately not recorded
     * on the items: a missing acknowledgement makes the <em>request</em>
     * invalid, so marking rows FAILED would blame the data for a consent that
     * was simply never given, and force the user to retry rows that were fine.
     *
     * <p>Only a confirmation that would actually materialize something needs
     * consent. Re-confirming a finished batch, or one whose remaining rows are
     * all duplicates and exclusions, creates nothing and stays available.
     */
    private static void requireCurrencyAcknowledgement(StatementImportBatch batch,
                                                       List<StatementImportItem> all,
                                                       List<Long> targetIds,
                                                       boolean acknowledged) {
        if (acknowledged
                || !batch.getCurrencySource().requiresAccountCurrencyAcknowledgement()) {
            return;
        }
        boolean wouldMaterialize = all.stream()
                .filter(item -> targetIds.contains(item.getId()))
                .anyMatch(StatementImportAssembler::importable);
        if (!wouldMaterialize) {
            return;
        }
        throw new BusinessRuleException("STATEMENT_CURRENCY_ACK_REQUIRED",
                batch.getCurrencySource() == StatementCurrencySource.LEGACY_UNKNOWN
                        ? "Esta importação foi criada antes de o Finora registrar a moeda "
                                + "declarada pelo arquivo. Confirme que os lançamentos "
                                + "restantes devem usar a moeda da conta selecionada."
                        : "Este arquivo não declarou uma moeda. Confirme que os valores "
                                + "devem ser interpretados na moeda da conta selecionada.");
    }

    private ItemResult materializeSafely(Long userId, Long batchId, Long itemId) {
        try {
            return materialization.materialize(userId, batchId, itemId);
        } catch (DataIntegrityViolationException e) {
            // Unique-index race: another confirmation may have won this item.
            ItemResult raced = materialization.afterRace(userId, itemId);
            if (raced != null) {
                return raced;
            }
            // Never log the driver message: PostgreSQL quotes the offending row
            // values in it. The constraint name and SQLState identify the cause.
            ConstraintDiagnostics diagnostics = diagnose(e);
            log.warn("Conflito de integridade ao importar item {} (restrição={}, sqlState={})",
                    itemId, diagnostics.constraint(), diagnostics.sqlState());
            return materialization.markFailed(userId, itemId, "STATEMENT_ITEM_CONFLICT",
                    "O lançamento conflita com dados existentes.");
        } catch (RuntimeException e) {
            // The item's own transaction already rolled back — no orphan
            // transaction exists. Record the failure without internals. No
            // throwable is handed to the logger: a nested driver message would
            // quote the row values. The error id is log-only (the client never
            // sees it): it tells apart log lines of the same item. The itemId
            // is the correlation key the client sees; the exception class,
            // constraint name and SQLState are enough to diagnose.
            ConstraintDiagnostics diagnostics = diagnose(e);
            log.error("Falha ao importar item {} (erro={}, tipo={}, restrição={}, sqlState={})",
                    itemId, UUID.randomUUID().toString(), e.getClass().getName(),
                    diagnostics.constraint(), diagnostics.sqlState());
            return materialization.markFailed(userId, itemId, "STATEMENT_ITEM_FAILED",
                    "Não foi possível importar este lançamento.");
        }
    }

    /** The only two fields of a constraint violation that are safe to log. */
    record ConstraintDiagnostics(String constraint, String sqlState) {
    }

    private static final int MAX_CAUSE_DEPTH = 20;

    /**
     * Walks the cause chain for the violated constraint's name (Hibernate's
     * {@code ConstraintViolationException}, or the PostgreSQL driver's server
     * error message) and the SQLState. Reads no exception message, and is
     * null-safe: a field the chain does not expose stays {@code null}.
     */
    static ConstraintDiagnostics diagnose(Throwable error) {
        String constraint = null;
        String sqlState = null;
        Throwable cause = error;
        for (int depth = 0; cause != null && depth < MAX_CAUSE_DEPTH; depth++) {
            if (constraint == null) {
                constraint = constraintNameOf(cause);
            }
            if (sqlState == null && cause instanceof SQLException sql) {
                sqlState = sql.getSQLState();
            }
            cause = cause.getCause() == cause ? null : cause.getCause();
        }
        return new ConstraintDiagnostics(constraint, sqlState);
    }

    private static String constraintNameOf(Throwable cause) {
        if (cause instanceof org.hibernate.exception.ConstraintViolationException violation) {
            return violation.getConstraintName();
        }
        // The PostgreSQL driver is a runtime-only dependency, so it is read
        // reflectively: PSQLException#getServerErrorMessage().getConstraint().
        if ("org.postgresql.util.PSQLException".equals(cause.getClass().getName())) {
            try {
                Object serverMessage = cause.getClass().getMethod("getServerErrorMessage")
                        .invoke(cause);
                if (serverMessage != null) {
                    Object name = serverMessage.getClass().getMethod("getConstraint")
                            .invoke(serverMessage);
                    return name instanceof String text ? text : null;
                }
            } catch (ReflectiveOperationException | RuntimeException ignored) {
                // Unavailable detail: fall back to the SQLState alone.
            }
        }
        return null;
    }

}
