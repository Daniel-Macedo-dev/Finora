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
import org.hibernate.StaleStateException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.orm.jpa.JpaObjectRetrievalFailureException;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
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

    private final MutationReceiptRepository receipts;
    private final ResourceResolver resolver;
    private final ObjectMapper mapper;
    private final SettingsService settings;

    @PersistenceContext
    private EntityManager entityManager;

    public MutationExecutor(MutationReceiptRepository receipts, ResourceResolver resolver,
                            ObjectMapper mapper, SettingsService settings) {
        this.receipts = receipts;
        this.resolver = resolver;
        this.mapper = mapper;
        this.settings = settings;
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
        if (handler.baseSensitive(envelope.operation(), canonicalPayload)) {
            requireObservedBase(userId, envelope);
        }
        AppliedMutation applied;
        try {
            applied = handler.apply(new MutationCommand(userId, envelope.operation(),
                    envelope.target(), envelope.baseVersion(), canonicalPayload, resolver,
                    entityManager::flush, observedBase(envelope)));
            // Force the write out now. Left to commit time it would escape this
            // block entirely and surface as a 500 that the client would treat as
            // a retryable transport failure — for a mutation that must never be
            // retried blindly.
            entityManager.flush();
        } catch (ObjectOptimisticLockingFailureException | OptimisticLockException
                 | StaleStateException e) {
            // The row changed — or vanished — between the version comparison and
            // the flush. Hibernate reports this in three shapes depending on the
            // path; all three mean the same thing to the user, and all three
            // must become the same typed conflict rather than a server error.
            requireTargetNotDeleted(userId, envelope);
            throw new SyncConflictException(ConflictType.VERSION_MISMATCH,
                    "Este registro foi alterado no servidor enquanto a sincronização acontecia.",
                    null, null, java.util.List.of(ResolutionOption.KEEP_SERVER,
                            ResolutionOption.APPLY_LOCAL, ResolutionOption.EDIT_AND_RETRY,
                            ResolutionOption.DISCARD_LOCAL));
        } catch (DataIntegrityViolationException e) {
            // A concurrent request created the same resource first: the
            // owner-scoped partial unique index on client_resource_id caught it.
            throw new SyncConflictException(ConflictType.RESOURCE_ALREADY_EXISTS,
                    "Este registro já foi criado por outra sincronização.",
                    null, null, java.util.List.of(ResolutionOption.KEEP_SERVER,
                            ResolutionOption.DISCARD_LOCAL));
        } catch (BusinessRuleException e) {
            // A rule may have judged a record that is no longer there.
            requireTargetNotDeleted(userId, envelope);
            throw new SyncRejectedException(e.getCode(), e.getMessage());
        } catch (NotFoundException e) {
            // Either the target was deleted after the handler found it, or a
            // resource it refers to is missing. Owner-scoped lookups already
            // turned "another user's" into "absent".
            requireTargetNotDeleted(userId, envelope);
            throw new SyncRejectedException("SYNC_REFERENCE_NOT_FOUND", e.getMessage());
        } catch (EntityNotFoundException | JpaObjectRetrievalFailureException e) {
            // The same, found out by Hibernate while loading a lazy reference.
            // Its message names Java classes, so it is not shown.
            requireTargetNotDeleted(userId, envelope);
            throw new SyncRejectedException("SYNC_REFERENCE_NOT_FOUND",
                    "Um registro relacionado não existe mais no servidor.");
        } catch (SyncRejectedException | DependencyMissingException e) {
            // A child's parent lookup fails on its own, and the parent's
            // deletion may be what took the target with it.
            requireTargetNotDeleted(userId, envelope);
            throw e;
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

    /**
     * Turns a failed UPDATE or DELETE into REMOTE_DELETED when its own target
     * was deleted while it ran: whatever failed, the deletion is what the user
     * has to resolve. Returns normally when the target is still there.
     *
     * <p>The persistence context is discarded first, without flushing, so a
     * half-applied change never reaches the database and a cached entity cannot
     * answer for a deleted row. Only call this on the way to throwing.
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
