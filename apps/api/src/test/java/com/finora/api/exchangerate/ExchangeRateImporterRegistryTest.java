package com.finora.api.exchangerate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.finora.api.common.error.BusinessRuleException;
import java.io.InputStream;
import java.time.Clock;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The SPI registry picks an adapter by id; FX-S12 adds adapters without editing the service. */
class ExchangeRateImporterRegistryTest {

    private static ReferenceFileImporter adapter(String id) {
        return new ReferenceFileImporter() {
            @Override
            public String id() {
                return id;
            }

            @Override
            public List<SourceRow> parse(InputStream in) {
                return List.of();
            }
        };
    }

    @Test
    void picksTheAdapterByItsId() {
        ReferenceFileImporter internal = new ExchangeRateCsvImporter(Clock.systemUTC());
        ReferenceFileImporter other = adapter("ptax");
        ReferenceFileImporterRegistry registry =
                new ReferenceFileImporterRegistry(List.of(internal, other));

        assertThat(registry.get("ptax")).isSameAs(other);
        assertThat(registry.get("internal")).isSameAs(internal);
    }

    @Test
    void theInternalCsvImporterIsRegisteredAsInternal() {
        assertThat(new ExchangeRateCsvImporter(Clock.systemUTC()).id()).isEqualTo("internal");
        assertThat(ReferenceFileImporterRegistry.DEFAULT_FORMAT).isEqualTo("internal");
    }

    @Test
    void anUnknownFormatIsAnImportError() {
        ReferenceFileImporterRegistry registry =
                new ReferenceFileImporterRegistry(List.of(adapter("internal")));

        assertThatThrownBy(() -> registry.get("nonexistent"))
                .isInstanceOfSatisfying(BusinessRuleException.class,
                        e -> assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID"));
        assertThatThrownBy(() -> registry.get(null))
                .isInstanceOfSatisfying(BusinessRuleException.class,
                        e -> assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID"));
    }

    @Test
    void theErrorMessageDoesNotEchoTheRequestedFormat() {
        ReferenceFileImporterRegistry registry =
                new ReferenceFileImporterRegistry(List.of(adapter("internal")));

        assertThatThrownBy(() -> registry.get("<script>alert(1)</script>"))
                .isInstanceOf(BusinessRuleException.class)
                .message().doesNotContain("script");
    }

    @Test
    void twoAdaptersWithTheSameIdAreAWiringError() {
        assertThatThrownBy(() -> new ReferenceFileImporterRegistry(
                List.of(adapter("ptax"), adapter("ptax"))))
                .isInstanceOf(IllegalStateException.class);
    }
}
