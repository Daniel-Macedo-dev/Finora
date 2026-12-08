# Razão de cotações

Esqueleto escrito em FX-S1 (persistência). As seções de API, importação e tela
são preenchidas por FX-S2 e FX-S3; a conversão é documentada em
`docs/exchange-rate-conversion.md` (FX-S4). Desenho completo em
`docs/design/2026-12-08-cambio-e-relatorios.md`.

## Visão geral

O razão guarda, por usuário, cotações `(moeda de origem, moeda de destino, data,
taxa)`. **1 unidade de `from_currency` vale `rate` unidades de `to_currency` em
`rate_date`.** É uma camada de leitura usada pelo conversor: nenhum valor gravado
em conta, lançamento, orçamento, cartão ou meta é reescrito; todos continuam na
moeda original.

- Sem rede e sem provedor externo: a cotação entra por digitação ou por CSV.
- O dono vem sempre de `CurrentUserProvider`, nunca do corpo ou da query.
  Cotação de outro usuário responde 404, indistinguível de inexistente.
- A taxa é `BigDecimal` com 10 casas (`NUMERIC(20,10)`); nunca ponto flutuante.
- O catálogo de moedas é o de `CurrencyCode` (8 códigos), repetido em `CHECK`.

## Tabela `exchange_rates` (migração V18)

| Coluna | Tipo | Regra |
| --- | --- | --- |
| `id` | `BIGSERIAL` | chave primária |
| `user_id` | `BIGINT NOT NULL` | FK `fk_exchange_rates_user` para `users(id)` |
| `from_currency`, `to_currency` | `VARCHAR(3) NOT NULL` | `CHECK` no catálogo de 8 códigos |
| `rate_date` | `DATE NOT NULL` | data da cotação |
| `rate` | `NUMERIC(20,10) NOT NULL` | `CHECK (rate > 0)` |
| `source` | `VARCHAR(16) NOT NULL` | `CHECK IN ('MANUAL','CSV_IMPORT')` |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | `AuditableEntity` |
| `version` | `BIGINT NOT NULL DEFAULT 0` | otimismo (`@Version`) |

- `CHECK (from_currency <> to_currency)`.
- **Um único índice além da chave primária:** `UNIQUE (user_id, from_currency,
  to_currency, rate_date DESC)`. Ele garante "no máximo 1 cotação por dono, par
  e data" (RF-02) e atende "maior `rate_date <= D` do par" com uma varredura
  descendente. Um segundo índice igual só dobraria o custo da importação.
- `rate_date <= hoje` **não** é `CHECK`: depende do `Clock` injetado e é regra
  de serviço (FX-S2).
- A V18 só cria uma tabela vazia. A prova a partir de banco populado é
  `MigrationFromPopulatedV17Test`.

## Persistência (FX-S1)

Entidade `com.finora.api.exchangerate.ExchangeRate` (estende `AuditableEntity`;
dono como `userId`, igual a `Budget` e `Account`; `source` é `RateSource`).
Só `rate` e `source` mudam depois de criada: par e data são a identidade.

### Métodos de `ExchangeRateRepository` e fatia que usa cada um

Todos filtram pelo dono. Conjuntos de moedas passados às consultas em lote não
podem ser vazios (o chamador trata o caso vazio antes).

| Método | Para que serve | Fatia |
| --- | --- | --- |
| `search(userId, from, to, dateFrom, dateTo, Pageable)` | lista paginada do dono, `rate_date` mais recente primeiro; filtro `null` é ignorado; datas inclusivas | FX-S2 |
| `findByUserIdAndFromCurrencyAndToCurrencyAndRateDate` | cotação pela identidade `(dono, par, data)` | FX-S2 |
| `existsByUserIdAndFromCurrencyAndToCurrencyAndRateDate` | detecta `EXCHANGE_RATE_DUPLICATE` | FX-S2 |
| `findByIdAndUserId` | `PUT`/`DELETE`: id de outro dono vira vazio, logo 404 | FX-S2 |
| `deleteByIdAndUserId` | remoção do dono; devolve 0 para id alheio | FX-S2 |
| `findForImport(userId, fromCurrencies, toCurrencies, minDate, maxDate)` | linhas existentes que um lote de importação pode colidir; é um superconjunto (produto cartesiano dos dois conjuntos), e o chamador casa as chaves exatas em memória; 1 consulta por lote | FX-S2 (e FX-S12) |
| `findRateBook(userId, currencies, asOf)` | toda cotação do dono com as duas pernas em `currencies` e `rate_date <= asOf`, ordenada por `(from, to, rate_date desc)` | FX-S4 |
| `findRateWindow(userId, currencies, minDate, maxDate)` | por par, a última cotação `<= minDate` mais todas em `[minDate, maxDate]`; sem corte por idade (a cotação antiga sai marcada `stale` pelo conversor) | FX-S4 |
| `findByUserIdAndIdGreaterThanOrderByIdAsc(userId, lastId, Pageable)` | lote por chave para a exportação (`id > :lastId`, ordem por id); começa em `lastId = 0` | FX-S10 |
| `findAllByUserIdOrderByIdAsc` | todas as linhas do dono em ordem de id, para exportações pequenas | FX-S10 |

## API e importação

A preencher em FX-S2.

## Conversão

A preencher em FX-S4 (`docs/exchange-rate-conversion.md`).

## Tela "Câmbio"

A preencher em FX-S3.
