package com.finora.api.identity;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.convert.ConversionService;
import org.springframework.core.convert.converter.Converter;
import org.springframework.core.convert.support.GenericConversionService;
import org.springframework.core.serializer.support.DeserializingConverter;
import org.springframework.core.serializer.support.SerializingConverter;
import org.springframework.session.config.SessionRepositoryCustomizer;
import org.springframework.session.jdbc.JdbcIndexedSessionRepository;

/**
 * A stored session that cannot be deserialized (corrupt, or written by an
 * incompatible build) is treated as anonymous instead of failing the request.
 */
@Configuration(proxyBeanMethods = false)
class UnreadableSessionConfig {

    private static final Logger log = LoggerFactory.getLogger(UnreadableSessionConfig.class);

    /** The bean name Spring Session looks up for its attribute (de)serialization. */
    @Bean("springSessionConversionService")
    ConversionService springSessionConversionService() {
        DeserializingConverter deserializer =
                new DeserializingConverter(getClass().getClassLoader());
        Converter<byte[], Object> tolerant = bytes -> {
            try {
                return deserializer.convert(bytes);
            } catch (RuntimeException ex) {
                // Only the type: the message could echo stored content.
                log.warn("Ignoring an unreadable session attribute: {}",
                        ex.getClass().getSimpleName());
                return null;
            }
        };
        GenericConversionService conversion = new GenericConversionService();
        conversion.addConverter(Object.class, byte[].class, new SerializingConverter());
        conversion.addConverter(byte[].class, Object.class, tolerant);
        return conversion;
    }

    /**
     * An unreadable security context yields no principal name, and saving the
     * session must not erase the one stored: it is how the owner's sessions are
     * found and ended.
     */
    @Bean
    SessionRepositoryCustomizer<JdbcIndexedSessionRepository> keepStoredPrincipalName() {
        return repository -> repository.setUpdateSessionQuery("""
                UPDATE SPRING_SESSION
                SET SESSION_ID = ?, LAST_ACCESS_TIME = ?, MAX_INACTIVE_INTERVAL = ?,
                    EXPIRY_TIME = ?, PRINCIPAL_NAME = COALESCE(?, PRINCIPAL_NAME)
                WHERE PRIMARY_ID = ?
                """);
    }
}
