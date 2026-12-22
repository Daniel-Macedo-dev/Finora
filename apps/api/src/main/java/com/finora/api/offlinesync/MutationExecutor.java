package com.finora.api.offlinesync;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.offlinesync.MutationHandler.AppliedMutation;
import com.finora.api.offlinesync.MutationHandler.MutationCommand;
import com.finora.api.offlinesync.OfflineSyncDtos.MutationEnvelope;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityNotFoundException;
import jakarta.persistence.OptimisticLockException;
import com.finora.api.settings.SettingsService;
import jakarta.persistence.PersistenceContext;
import java.sql.SQLException;
import java.util.Set;
import org.hibernate.StaleStateException;
import org.hibernate.exception.ConstraintViolationException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.orm.jpa.JpaObjectRetrievalFailureException;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * Runs exactly one mutation inside exactly one database transaction.
 *
 * <p>The per-mutation boundary is what lets a batch fail partially without
 * collateral damage: a rejected or conflicting operation rolls back only
 * itself, and the independent mutations submitted alongside it stay committed.
 * {@code REQUIRES_NEW} makes that true even if a caller ever wraps the batch in
 * a transaction of its own.
 *
 * <p>The receipt is written here, inside that same transaction, immediately
 * after the domain change. There is no window in which the side effect exists
 * without its proof — which is the entire basis for replaying safely after a
 * lost response.
 */
@Component
public class MutationExecutor {

    /**
     * The unique rules that mean "this very record is already there": the
     * identity a client gave it, and a budget's month and category. Any other
     * violated rule is something else and must not be reported as that.
     */
    private static final Set<String> SAME_RECORD_TWICE = Set.of(
            "uq_transactions_user_client_resource",
            "uq_budgets_user_client_resource",
            "uq_budgets_user_month_category",
            "uq_goals_user_client_resource",
            "uq_wishlist_items_user_client_resource",
            "uq_purchase_options_user_client_resource",
            "uq_price_snapshots_user_request");

    private final MutationReceiptRepository receipts;
    private final ResourceResolver resolver;
    private final ObjectMapper mapper;
    private final SettingsService settings;
    private final TransactionTemplate anotherTransaction;

    @PersistenceContext
    private EntityManager entityManager;

    public MutationExecutor(MutationReceiptRepository receipts, ResourceResolver resolver,
                            ObjectMapper mapper, SettingsService settings,
                            PlatformTransactionManager transactionManager) {
        this.receipts = receipts;
        this.resolver = resolver;
        this.mapper = mapper;
        this.settings = settings;
        this.anotherTransaction = new TransactionTemplate(transactionManager);
        this.anotherTransaction.setPropagationBehavior(
                TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * Applies the mutation and records its receipt atomically.
     *
     * @param userId          the authenticated owner; never taken from the request
     * @param envelope        the queued mutation as submitted
     * @param handler         the handler registered for this resource type
     * @param canonicalPayload the normalized payload the handler produced
     * @param requestHash     the canonical fingerprint stored on the receipt
     * @return what was applied, as the client needs to see it
     * @throws SyncConflictException      server state moved on; nothing was written
     * @throws SyncRejectedException      permanently invalid; nothing was written
     * @throws DependencyMissingException an offline parent has not landed yet
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public AppliedMutation applyAndRecord(Long userId, MutationEnvelope envelope,
                                          MutationHandler handler, Object canonicalPayload,
                                          String requestHash) {
        AppliedMutation applied;
        // Whatever can refuse the mutation before its receipt belongs in here,
        // so that one place decides what a deleted target answers.
        try {
            if (handler.baseSensitive(envelope.operation(), canonicalPayload)) {
                requireObservedBase(userId, envelope);
            }
            applied = handler.apply(new MutationCommand(userId, envelope.operation(),
                    envelope.target(), envelope.baseVersion(), canonicalPayload, resolver,
                    entityManager::flush, observedBase(envelope)));
            // Force the write out now. Left to commit time it would escape this
            // block entirely and surface as a 500 that the client would treat as
            // a retryable transport failure — for a mutation that must never be
            // retried blindly.
            entityManager.flush();
            // An update that changed nothing writes nothing, so it gets this far
            // even when its record was deleted while it ran.
            if (envelope.operation() == SyncOperation.UPDATE) {
                requireTargetNotDeleted(userId, envelope);
            }
        } catch (RuntimeException e) {
            // Whatever failed, something deleted is what the user has to
            // resolve, so that is asked before the failure is read as anything
            // else.
            if (!isRemoteDelete(e)) {
                requireNothingDeleted(userId, envelope, handler, canonicalPayload, e);
            }
            throw answerFor(e);
        }

        MutationReceipt receipt = new MutationReceipt(userId, envelope.clientMutationId(),
                envelope.resourceType(), envelope.operation(), requestHash,
                SyncStatus.APPLIED.name(), mapper.writeValueAsString(new StoredResult(
                        applied.clientResourceId(), applied.resourceId(), applied.version(),
                        applied.result())));
        receipt.setClientResourceId(applied.clientResourceId());
        receipt.setResourceId(applied.resourceId());
        receipt.setResourceVersion(applied.version());
        // saveAndFlush surfaces the owner/idempotency unique violation here,
        // inside this transaction, instead of at an unrelated commit later.
        receipts.saveAndFlush(receipt);
        return applied;
    }

    /** What a failure answers once nothing it names is known to be gone. */
    private static RuntimeException answerFor(RuntimeException failure) {
        if (failure instanceof ObjectOptimisticLockingFailureException
                || failure instanceof OptimisticLockException
                || failure instanceof StaleStateException) {
            // The row changed between the version comparison and the flush.
            // Hibernate reports this in three shapes depending on the path; all
            // three must become the same typed conflict, not a server error.
            return new SyncConflictException(ConflictType.VERSION_MISMATCH,
                    "Este registro foi alterado no servidor enquanto a sincronização acontecia.",
                    null, null, java.util.List.of(ResolutionOption.KEEP_SERVER,
                            ResolutionOption.APPLY_LOCAL, ResolutionOption.EDIT_AND_RETRY,
                            ResolutionOption.DISCARD_LOCAL));
        }
        if (failure instanceof BusinessRuleException rule) {
            return new SyncRejectedException(rule.getCode(), rule.getMessage());
        }
        if (failure instanceof NotFoundException) {
            // A resource the mutation refers to is missing. Owner-scoped lookups
            // already turned "another user's" into "absent".
            return new SyncRejectedException("SYNC_REFERENCE_NOT_FOUND", failure.getMessage());
        }
        if (failure instanceof EntityNotFoundException
                || failure instanceof JpaObjectRetrievalFailureException) {
            // The same, found out by Hibernate while loading a lazy reference.
            // Its message names Java classes, so it is not shown.
            return new SyncRejectedException("SYNC_REFERENCE_NOT_FOUND",
                    "Um registro relacionado não existe mais no servidor.");
        }
        if (isIntegrityViolation(failure)) {
            // The constraint name decides the answer and never leaves here.
            String constraint = violatedConstraint(failure);
            if (constraint != null && SAME_RECORD_TWICE.contains(constraint)) {
                return new SyncConflictException(ConflictType.RESOURCE_ALREADY_EXISTS,
                        "Este registro já foi criado por outra sincronização.",
                        null, null, java.util.List.of(ResolutionOption.KEEP_SERVER,
                                ResolutionOption.DISCARD_LOCAL));
            }
            return new SyncRejectedException("SYNC_CONFLICTING_WRITE",
                    "A operação conflita com outros dados no servidor e não foi aplicada.");
        }
        return failure;
    }

    /** The handler already found the target gone, and said so in its own words. */
    private static boolean isRemoteDelete(RuntimeException failure) {
        return failure instanceof SyncConflictException conflict
                && conflict.getConflictType() == ConflictType.REMOTE_DELETED;
    }

    /** PostgreSQL aborts the transaction on a failed statement: no query may follow. */
    private static boolean isDatabaseError(Throwable failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof SQLException) {
                return true;
            }
        }
        return false;
    }

    private static boolean isIntegrityViolation(Throwable failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof DataIntegrityViolationException
                    || cause instanceof ConstraintViolationException) {
                return true;
            }
        }
        return false;
    }

    private static String violatedConstraint(Throwable failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof ConstraintViolationException violation) {
                return violation.getConstraintName();
            }
        }
        return null;
    }

    /** Whether the database itself reported refusing a statement. */
    private static boolean isRefusedStatement(Throwable failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof SQLException sql && sql.getSQLState() != null) {
                return true;
            }
        }
        return false;
    }

    /**
     * Throws the answer for a deletion behind a failure: the mutation's own
     * target first, then — when the failure can be explained by one — whatever
     * else it names. Returns normally when the failure stands for itself.
     *
     * <p>A refused statement leaves this transaction aborted, so the question
     * is asked in another one. A database error that reports no SQL state says
     * nothing about what happened, and is left alone.
     */
    private void requireNothingDeleted(Long userId, MutationEnvelope envelope,
                                       MutationHandler handler, Object canonicalPayload,
                                       RuntimeException failure) {
        boolean integrity = isIntegrityViolation(failure);
        Runnable lookup = () -> {
            requireTargetNotDeleted(userId, envelope);
            if (integrity || failure instanceof NotFoundException) {
                entityManager.clear();
                handler.requireReferences(userId, envelope.operation(), canonicalPayload,
                        resolver);
            }
        };
        if (integrity || isRefusedStatement(failure)) {
            anotherTransaction.executeWithoutResult(status -> lookup.run());
        } else if (!isDatabaseError(failure)) {
            lookup.run();
        }
    }

    /**
     * Answers REMOTE_DELETED for an UPDATE or DELETE whose own target was
     * deleted while it ran. Returns normally when the target is still there.
     *
     * <p>The persistence context is discarded first, without flushing, so a
     * half-applied change never reaches the database and a cached entity cannot
     * answer for a deleted row. Only call this once nothing is left to write:
     * after the flush, or on the way to throwing.
     */
    private void requireTargetNotDeleted(Long userId, MutationEnvelope envelope) {
        if (envelope.operation() == SyncOperation.CREATE) {
            return;
        }
        entityManager.clear();
        if (!resolver.targetExists(userId, envelope.resourceType(), envelope.target())) {
            throw ResourceResolver.remoteDeleted("Este registro não existe mais no servidor.");
        }
    }

    /**
     * Refuses a base-sensitive mutation queued under a base currency the user no
     * longer has.
     *
     * <p>The base is read through {@link SettingsService#baseCurrencyForWrite},
     * which takes a shared lock on the settings row that lasts until this
     * transaction ends. A concurrent base switch needs that row exclusively, so
     * it either waits for this mutation to commit (and then refuses, because the
     * ledger is no longer empty) or commits first (and this check sees the new
     * base). Either way nothing is applied under a base the client never saw.
     *
     * <p>A client that predates {@code baseCurrency} sends none, which is read
     * as BRL: that was the only base such a client could have had.
     */
    private void requireObservedBase(Long userId, MutationEnvelope envelope) {
        CurrencyCode current = settings.baseCurrencyForWrite(userId);
        CurrencyCode observed = observedBase(envelope);
        if (observed != current) {
            throw baseCurrencyConflict(
                    ("Esta operação foi criada offline com a moeda base %s, mas a moeda base "
                            + "atual é %s. Revise os valores na moeda atual e envie "
                            + "novamente, ou descarte a operação local.")
                            .formatted(observed, current));
        }
    }

    /** The base the client saw when queuing; BRL for a client that sends none. */
    private static CurrencyCode observedBase(MutationEnvelope envelope) {
        return envelope.baseCurrency() == null
                ? CurrencyCode.BRL : CurrencyCode.parse(envelope.baseCurrency());
    }

    /**
     * The one conflict a mutation queued under a different currency than the one
     * it would be written in gets: the user re-enters the values or drops it.
     */
    static SyncConflictException baseCurrencyConflict(String detail) {
        return new SyncConflictException(ConflictType.BASE_CURRENCY_CHANGED, detail,
                null, null, java.util.List.of(ResolutionOption.EDIT_AND_RETRY,
                        ResolutionOption.DISCARD_LOCAL));
    }

    /**
     * The stored shape of a successful mutation, replayed verbatim when the
     * same key arrives again. Kept minimal on purpose: only what the client
     * needs to update its cache, never entity internals or owner ids.
     */
    public record StoredResult(java.util.UUID clientResourceId, Long resourceId, Long version,
                               Object result) {
    }
}
