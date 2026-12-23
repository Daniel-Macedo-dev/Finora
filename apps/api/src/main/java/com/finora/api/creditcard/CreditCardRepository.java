package com.finora.api.creditcard;

import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;

public interface CreditCardRepository
        extends JpaRepository<CreditCard, Long>, CreditCardLockRepository {

    List<CreditCard> findAllByUserIdOrderByArchivedAscNameAsc(Long userId);

    Optional<CreditCard> findByIdAndUserId(Long id, Long userId);

    Optional<CreditCard> findByUserIdAndNameIgnoreCase(Long userId, String name);
}
