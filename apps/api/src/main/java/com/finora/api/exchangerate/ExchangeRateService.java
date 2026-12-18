package com.finora.api.exchangerate;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.ConflictException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.web.PageResponse;
import com.finora.api.exchangerate.ExchangeRateCsvImporter.Key;
import com.finora.api.exchangerate.ExchangeRateCsvImporter.ParsedFile;
import com.finora.api.exchangerate.ExchangeRateCsvImporter.ValidRow;
import com.finora.api.exchangerate.ExchangeRateDtos.DuplicateReason;
import com.finora.api.exchangerate.ExchangeRateDtos.ExchangeRateRequest;
import com.finora.api.exchangerate.ExchangeRateDtos.ExchangeRateResponse;
import com.finora.api.exchangerate.ExchangeRateDtos.ExchangeRateUpdateRequest;
import com.finora.api.exchangerate.ExchangeRateDtos.ImportDuplicateRow;
import com.finora.api.exchangerate.ExchangeRateDtos.ImportInvalidRow;
import com.finora.api.exchangerate.ExchangeRateDtos.ImportPreviewResponse;
import com.finora.api.exchangerate.ExchangeRateDtos.ImportResultResponse;
import com.finora.api.exchangerate.ExchangeRateDtos.ImportRowResponse;
import com.finora.api.exchangerate.ExchangeRateDtos.OnDuplicate;
import com.finora.api.identity.CurrentUserProvider;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The owner's exchange-rate ledger: create, list, change the rate, delete.
 *
 * <p>The owner always comes from {@link CurrentUserProvider}; another owner's
 * id is indistinguishable from a missing one (404). Rates are validated here
 * (the database only enforces the hard limits), and no converted amount is
 * ever written anywhere: the ledger is a read layer for the converter.
 */
@Service
@Transactional
public class ExchangeRateService {

    /** Decimals of {@code NUMERIC(20,10)}. */
    static final int RATE_SCALE = 10;

    /** Largest value of {@code NUMERIC(20,10)}: ten integer digits, ten decimals. */
    static final BigDecimal MAX_RATE = new BigDecimal("9999999999.9999999999");

    /** Import file limit, checked before the file is read (422 FILE_TOO_LARGE). */
    static final int MAX_FILE_BYTES = 2 * 1024 * 1024;

    private static final int MAX_PAGE_SIZE = 100;

    private static final Logger log = LoggerFactory.getLogger(ExchangeRateService.class);

    private final ExchangeRateRepository rates;
    private final CurrentUserProvider currentUser;
    private final Clock clock;
    private final ReferenceFileImporterRegistry importers;
    private final ExchangeRateCsvImporter csvImporter;

    public ExchangeRateService(ExchangeRateRepository rates,
                               CurrentUserProvider currentUser,
                               Clock clock,
                               ReferenceFileImporterRegistry importers,
                               ExchangeRateCsvImporter csvImporter) {
        this.rates = rates;
        this.currentUser = currentUser;
        this.clock = clock;
        this.importers = importers;
        this.csvImporter = csvImporter;
    }

    @Transactional(readOnly = true)
    public PageResponse<ExchangeRateResponse> list(String from, String to, LocalDate dateFrom,
                                                   LocalDate dateTo, int page, int size) {
        Long userId = currentUser.currentUserId();
        LocalDate today = LocalDate.now(clock);
        return PageResponse.from(rates.search(
                        userId,
                        CurrencyCode.parseOrNull(from),
                        CurrencyCode.parseOrNull(to),
                        dateFrom,
                        dateTo,
                        PageRequest.of(Math.max(page, 0), Math.clamp(size, 1, MAX_PAGE_SIZE)))
                .map(entity -> ExchangeRateResponse.of(entity, today)));
    }

    @Transactional(readOnly = true)
    public ExchangeRateResponse get(Long id) {
        return ExchangeRateResponse.of(find(id), LocalDate.now(clock));
    }

    public ExchangeRateResponse create(ExchangeRateRequest request) {
        Long userId = currentUser.currentUserId();
        CurrencyCode from = CurrencyCode.parse(request.from());
        CurrencyCode to = CurrencyCode.parse(request.to());
        if (from == to) {
            throw new BusinessRuleException("EXCHANGE_RATE_SAME_CURRENCY",
                    "A moeda de origem e a de destino devem ser diferentes.");
        }
        BigDecimal rate = requireValidRate(request.rate());
        LocalDate today = LocalDate.now(clock);
        if (request.rateDate().isAfter(today)) {
            throw new BusinessRuleException("EXCHANGE_RATE_FUTURE_DATE",
                    "A data da cotação não pode ser posterior a hoje.");
        }
        ExchangeRateDates.requireNotTooOld(request.rateDate());
        if (rates.existsByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
                userId, from, to, request.rateDate())) {
            throw duplicate();
        }
        try {
            return ExchangeRateResponse.of(rates.saveAndFlush(new ExchangeRate(
                    userId, from, to, request.rateDate(), rate, RateSource.MANUAL)), today);
        } catch (DataIntegrityViolationException e) {
            // Another request inserted the same identity between the check and the flush.
            throw duplicate();
        }
    }

    public ExchangeRateResponse update(Long id, ExchangeRateUpdateRequest request) {
        ExchangeRate entity = find(id);
        BigDecimal rate = requireValidRate(request.rate());
        if (request.version() != entity.getVersion()) {
            throw new ConflictException("EXCHANGE_RATE_VERSION_CONFLICT",
                    "A cotação foi alterada por outra operação. Recarregue e tente de novo.");
        }
        entity.setRate(rate);
        return ExchangeRateResponse.of(rates.saveAndFlush(entity), LocalDate.now(clock));
    }

    public void delete(Long id) {
        rates.delete(find(id));
    }

    // ── CSV import ──────────────────────────────────────────────────────

    /**
     * What importing {@code content} would do, without writing anything:
     * valid rows, invalid rows with their reason, and duplicates (inside the
     * file or already in the owner's ledger).
     */
    @Transactional(readOnly = true)
    public ImportPreviewResponse previewImport(String format, byte[] content) {
        Long userId = currentUser.currentUserId();
        ReadFile read = readFile(userId, format, content);
        ParsedFile file = read.file();

        List<ImportRowResponse> valid = new ArrayList<>();
        List<ImportDuplicateRow> duplicates = new ArrayList<>();
        for (ValidRow row : file.valid()) {
            ExchangeRate stored = read.existing().get(row.key());
            if (stored == null) {
                valid.add(new ImportRowResponse(row.line(), row.from().name(), row.to().name(),
                        row.rateDate(), ExchangeRateDtos.formatRate(row.rate())));
            } else {
                duplicates.add(duplicateRow(row, DuplicateReason.DUPLICATE_IN_DATABASE,
                        ExchangeRateDtos.formatRate(stored.getRate())));
            }
        }
        for (ValidRow row : file.duplicatesInFile()) {
            duplicates.add(duplicateRow(row, DuplicateReason.DUPLICATE_IN_FILE, null));
        }
        duplicates.sort(Comparator.comparingInt(ImportDuplicateRow::line));
        return new ImportPreviewResponse(read.format(), file.totalRows(), valid,
                file.invalid().stream()
                        .map(i -> new ImportInvalidRow(i.line(), i.code(), i.message()))
                        .toList(),
                duplicates);
    }

    /**
     * Writes the file read exactly as {@link #previewImport} reads it. A row
     * that collides with the database is kept ({@code SKIP}) or replaces the
     * stored rate ({@code OVERWRITE}); repeats inside the file never get here.
     * All or nothing: one transaction.
     */
    public ImportResultResponse importFile(String format, byte[] content, OnDuplicate onDuplicate) {
        Long userId = currentUser.currentUserId();
        ReadFile read = readFile(userId, format, content);
        ParsedFile file = read.file();

        List<ExchangeRate> toCreate = new ArrayList<>();
        int overwritten = 0;
        int skipped = 0;
        for (ValidRow row : file.valid()) {
            ExchangeRate stored = read.existing().get(row.key());
            if (stored == null) {
                toCreate.add(new ExchangeRate(userId, row.from(), row.to(), row.rateDate(),
                        row.rate(), RateSource.CSV_IMPORT));
            } else if (onDuplicate == OnDuplicate.OVERWRITE) {
                stored.setRate(row.rate());
                stored.setSource(RateSource.CSV_IMPORT);
                overwritten++;
            } else {
                skipped++;
            }
        }
        try {
            rates.saveAllAndFlush(toCreate);
        } catch (DataIntegrityViolationException e) {
            // A concurrent request inserted one of the identities after the batch read.
            throw duplicate();
        }
        log.info("exchange-rate import format={} rows={} created={} overwritten={} skipped={} "
                        + "duplicatesInFile={} invalid={}", read.format(), file.totalRows(),
                toCreate.size(), overwritten, skipped, file.duplicatesInFile().size(),
                file.invalid().size());
        return new ImportResultResponse(read.format(), file.totalRows(), toCreate.size(),
                overwritten, skipped, file.duplicatesInFile().size(), file.invalid().size());
    }

    private record ReadFile(String format, ParsedFile file, Map<Key, ExchangeRate> existing) {
    }

    /** The single reading path of preview and import: size, format, one parse, one batch lookup. */
    private ReadFile readFile(Long userId, String format, byte[] content) {
        if (content.length > MAX_FILE_BYTES) {
            throw new BusinessRuleException("EXCHANGE_RATE_FILE_TOO_LARGE",
                    "O arquivo excede o limite de 2 MB.");
        }
        ReferenceFileImporter adapter = importers.get(format);
        ParsedFile file = csvImporter.read(adapter, content);
        return new ReadFile(adapter.id(), file, existingFor(userId, file.valid()));
    }

    /**
     * The owner's rows an import batch may collide with, by exact identity.
     * One query for the batch; the repository returns a superset (cross
     * product of the currencies and the date span) so the exact keys are
     * matched here.
     */
    private Map<Key, ExchangeRate> existingFor(Long userId, List<ValidRow> valid) {
        if (valid.isEmpty()) {
            return Map.of();
        }
        Set<CurrencyCode> froms = new HashSet<>();
        Set<CurrencyCode> tos = new HashSet<>();
        LocalDate min = valid.get(0).rateDate();
        LocalDate max = min;
        for (ValidRow row : valid) {
            froms.add(row.from());
            tos.add(row.to());
            min = row.rateDate().isBefore(min) ? row.rateDate() : min;
            max = row.rateDate().isAfter(max) ? row.rateDate() : max;
        }
        Set<Key> wanted = new HashSet<>();
        valid.forEach(row -> wanted.add(row.key()));
        Map<Key, ExchangeRate> existing = new HashMap<>();
        for (ExchangeRate stored : rates.findForImport(userId, froms, tos, min, max)) {
            Key key = new Key(stored.getFromCurrency(), stored.getToCurrency(), stored.getRateDate());
            if (wanted.contains(key)) {
                existing.put(key, stored);
            }
        }
        return existing;
    }

    private static ImportDuplicateRow duplicateRow(ValidRow row, DuplicateReason reason,
                                                   String existingRate) {
        return new ImportDuplicateRow(row.line(), row.from().name(), row.to().name(),
                row.rateDate(), ExchangeRateDtos.formatRate(row.rate()), reason, existingRate);
    }

    /** The owner's rate, or 404 for a missing id and for another owner's. */
    private ExchangeRate find(Long id) {
        return rates.findByIdAndUserId(id, currentUser.currentUserId())
                .orElseThrow(() -> new NotFoundException("Cotação", id));
    }

    private static BusinessRuleException duplicate() {
        return new BusinessRuleException("EXCHANGE_RATE_DUPLICATE",
                "Já existe uma cotação para este par nesta data.");
    }

    /**
     * The rate with ten decimals, or 422 {@code EXCHANGE_RATE_INVALID}.
     */
    static BigDecimal requireValidRate(BigDecimal rate) {
        if (!isValidRate(rate)) {
            throw new BusinessRuleException("EXCHANGE_RATE_INVALID",
                    "A taxa deve ser maior que zero, ter no máximo %d casas decimais e não passar de %s."
                            .formatted(RATE_SCALE, MAX_RATE.toPlainString()));
        }
        return rate.setScale(RATE_SCALE, RoundingMode.UNNECESSARY);
    }

    /** Positive, at most ten decimals, at most {@link #MAX_RATE}. */
    static boolean isValidRate(BigDecimal rate) {
        return rate != null
                && rate.signum() > 0
                && rate.stripTrailingZeros().scale() <= RATE_SCALE
                && rate.compareTo(MAX_RATE) <= 0;
    }
}
