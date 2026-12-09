package com.finora.api.dataexport;

import com.finora.api.dataexport.ExportRows.ExchangeRateRow;
import com.finora.api.exchangerate.ExchangeRateRepository;
import java.util.List;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Component;

/**
 * Reads the owner's exchange rates for {@code all.json}, one keyset batch per
 * call, through the only repository method the ledger offers for it
 * ({@code findByUserIdAndIdGreaterThanOrderByIdAsc}). Must be called inside a
 * transaction.
 */
@Component
public class ExchangeRateBatchReader {

    private final ExchangeRateRepository rates;

    public ExchangeRateBatchReader(ExchangeRateRepository rates) {
        this.rates = rates;
    }

    public List<ExchangeRateRow> readBatch(Long userId, long afterId, int limit) {
        return rates.findByUserIdAndIdGreaterThanOrderByIdAsc(userId, afterId, PageRequest.of(0, limit))
                .stream()
                .map(ExchangeRateRow::from)
                .toList();
    }
}
