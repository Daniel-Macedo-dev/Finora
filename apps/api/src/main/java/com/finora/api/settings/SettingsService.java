package com.finora.api.settings;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.settings.SettingsDtos.SettingsRequest;
import com.finora.api.settings.SettingsDtos.SettingsResponse;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional
public class SettingsService {

    private final SettingsRepository repository;
    private final CurrentUserProvider currentUser;
    private final BaseCurrencyGuard baseCurrencyGuard;

    public SettingsService(SettingsRepository repository, CurrentUserProvider currentUser,
            BaseCurrencyGuard baseCurrencyGuard) {
        this.repository = repository;
        this.currentUser = currentUser;
        this.baseCurrencyGuard = baseCurrencyGuard;
    }

    /** The authenticated user's settings row (created at registration). */
    @Transactional(readOnly = true)
    public AppSettings current() {
        return forUser(currentUser.currentUserId());
    }

    /** Settings for an explicit owner — used by services that already resolved identity. */
    @Transactional(readOnly = true)
    public AppSettings forUser(Long userId) {
        return repository.findByUserId(userId)
                .orElseThrow(() -> missingSettings(userId));
    }

    private static IllegalStateException missingSettings(Long userId) {
        return new IllegalStateException(
                "settings row missing for user " + userId + "; registration must create it");
    }

    @Transactional(readOnly = true)
    public SettingsResponse get() {
        AppSettings settings = current();
        return SettingsResponse.from(settings, isBaseCurrencyChangeable(settings));
    }

    /**
     * The base currency a write is about to denominate a row in, read under a
     * shared lock on the user's settings row.
     *
     * <p>The lock lives until the <em>caller's</em> transaction ends, which is
     * the point: the base-currency switch takes the same row exclusively before
     * it probes the ledger, so it either waits for this write to commit (and
     * then sees its row and refuses) or runs first (and this write then reads
     * the new base). Hence the method must join the caller's transaction
     * (default propagation) and cannot be read-only: PostgreSQL refuses
     * {@code FOR SHARE} in a read-only transaction. Callers must therefore be
     * read-write themselves.
     *
     * <p>Readers keep using {@link #forUser(Long)}, which takes no lock.
     */
    @Transactional
    public CurrencyCode baseCurrencyForWrite(Long userId) {
        return repository.findByUserIdForShare(userId)
                .orElseThrow(() -> missingSettings(userId))
                .getBaseCurrency();
    }

    public SettingsResponse update(SettingsRequest request) {
        // Exclusive lock first: the probe below and the switch must not
        // interleave with a base-dependent write (see baseCurrencyForWrite).
        Long userId = currentUser.currentUserId();
        AppSettings settings = repository.findByUserIdForUpdate(userId)
                .orElseThrow(() -> missingSettings(userId));
        applyBaseCurrency(settings, request.baseCurrency());
        settings.setMinimumCashBuffer(request.minimumCashBuffer());
        settings.setMaxInstallmentCommitmentRatio(request.maxInstallmentCommitmentRatio());
        settings.setMonthlyOpportunityRate(request.monthlyOpportunityRate());
        settings.setBudgetWarningThreshold(request.budgetWarningThreshold());
        return SettingsResponse.from(settings, isBaseCurrencyChangeable(settings));
    }

    /**
     * Applies a requested base currency.
     *
     * <p>Omitting the field keeps the current currency, so a client that
     * predates multi-currency cannot reset anyone to BRL. Re-sending the
     * current value is a no-op rather than a blocked change: only an actual
     * switch has to prove the ledger is empty.
     */
    private void applyBaseCurrency(AppSettings settings, String requested) {
        CurrencyCode target = CurrencyCode.parseOrNull(requested);
        if (target == null || target == settings.getBaseCurrency()) {
            return;
        }
        baseCurrencyGuard.assertChangeAllowed(settings.getUserId(), settings);
        settings.setBaseCurrency(target);
    }

    /**
     * Asks the guard directly instead of catching its exception: an exception
     * crossing a transactional boundary marks the transaction rollback-only,
     * which would turn a plain settings read into a failed commit.
     */
    private boolean isBaseCurrencyChangeable(AppSettings settings) {
        return baseCurrencyGuard.blockingReasons(settings.getUserId(), settings).isEmpty();
    }
}
