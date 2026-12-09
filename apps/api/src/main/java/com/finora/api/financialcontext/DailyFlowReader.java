package com.finora.api.financialcontext;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.financialcontext.GroupConversion.Group;
import com.finora.api.transaction.TransactionType;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * Income and expense of a period grouped by {@code (day, type, currency)}: the
 * grain a conversion on each transaction's own date needs, without one query
 * per transaction.
 *
 * <p>It reads through the {@code EntityManager} rather than adding a method to
 * {@code TransactionRepository}, which belongs to another slice. The predicate
 * is the one the monthly history query already uses (owner and financially
 * active), so the converted history covers exactly the same transactions as the
 * native one. Every query carries the owner, and nothing is written.
 */
@Component
@Transactional(readOnly = true)
public class DailyFlowReader {

    /** Income and expense groups of one window, in query order. */
    public record Flows(List<Group> income, List<Group> expense) {
    }

    @PersistenceContext
    private EntityManager entityManager;

    public Flows read(Long userId, LocalDate from, LocalDate to) {
        List<Object[]> rows = entityManager.createQuery("""
                select t.occurredOn, t.type, t.currency, sum(t.amount)
                from Transaction t
                where t.userId = :userId
                  and t.financiallyActive = true
                  and t.occurredOn >= :from
                  and t.occurredOn <= :to
                group by t.occurredOn, t.type, t.currency
                order by t.occurredOn
                """, Object[].class)
                .setParameter("userId", userId)
                .setParameter("from", from)
                .setParameter("to", to)
                .getResultList();
        List<Group> income = new ArrayList<>();
        List<Group> expense = new ArrayList<>();
        for (Object[] row : rows) {
            CurrencyCode currency = (CurrencyCode) row[2];
            BigDecimal amount = (BigDecimal) row[3];
            if (currency == null || amount == null) {
                continue;
            }
            Group group = new Group(amount, currency, (LocalDate) row[0]);
            (row[1] == TransactionType.INCOME ? income : expense).add(group);
        }
        return new Flows(List.copyOf(income), List.copyOf(expense));
    }
}
