# Razão de cotações

Esqueleto escrito em FX-S1 (persistência); API e importação em FX-S2. A seção
de tela é preenchida por FX-S3; a conversão é documentada em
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

## API e importação (FX-S2)

Todas as rotas ficam sob `/api/exchange-rates`, exigem sessão e, nas mutações
(`POST`, `PUT`, `DELETE`), o token CSRF. O dono vem de `CurrentUserProvider`;
`?userId=` é ignorado. Rotas de câmbio não entram na fila offline.

### Rotas

| Rota | Efeito |
| --- | --- |
| `GET /api/exchange-rates?from&to&dateFrom&dateTo&page&size` | lista paginada (`PageResponse`) do dono, `rate_date` mais recente primeiro; filtros opcionais, datas inclusivas (`AAAA-MM-DD`); `size` é limitado a 1..100 (padrão 20) |
| `GET /api/exchange-rates/{id}` | uma cotação do dono |
| `POST /api/exchange-rates` | cria `{from, to, rateDate, rate}` com `source = MANUAL`; 201 |
| `PUT /api/exchange-rates/{id}` | altera só `rate`; corpo `{rate, version}` com `version` obrigatória |
| `DELETE /api/exchange-rates/{id}` | remove; 204 |
| `POST /api/exchange-rates/import/preview` | CSV `multipart` (parte `file`, parâmetro opcional `format`, padrão `internal`); **não grava** |
| `POST /api/exchange-rates/import` | relê o mesmo arquivo e grava; parâmetros `format` e `onDuplicate=SKIP\|OVERWRITE` (padrão `SKIP`) |

A resposta de uma cotação é `{id, from, to, rateDate, rate, source, version,
ageDays, freshness, createdAt, updatedAt}`. `rate` é **string decimal com 10 casas** (`"5.4321000000"`),
porque um número JSON perderia precisão; no pedido, `rate` pode ser número ou
string. Nenhum valor convertido é gravado em lugar nenhum.

`ageDays` é a data de hoje pelo relógio da aplicação (`Clock` injetado) menos
`rateDate`, em dias, com mínimo 0 para uma linha com data futura. `freshness`
sai de `RatePolicy` sobre `ageDays`: `FRESH` até 7 dias, `STALE` de 8 a 30 e
`WITHHELD` acima de 30. Os dois campos vêm em toda rota que devolve uma cotação
(lista, leitura, criação e alteração). A tela "Câmbio" os exibe em "Cotações
mais recentes" e não calcula idade nem estado.

### Erros (RFC 9457)

422 (`BusinessRuleException`, campo `code`), na ordem em que são verificados:

| `code` | Quando |
| --- | --- |
| `CURRENCY_UNSUPPORTED` | moeda fora do catálogo de 8 códigos (também nos filtros de lista) |
| `EXCHANGE_RATE_SAME_CURRENCY` | `from == to` |
| `EXCHANGE_RATE_INVALID` | taxa `<= 0`, com mais de 10 casas ou acima de `9999999999.9999999999` |
| `EXCHANGE_RATE_FUTURE_DATE` | `rateDate` posterior a hoje pelo `Clock` injetado (hoje vale) |
| `EXCHANGE_RATE_DATE_TOO_OLD` | `rateDate` (e `date` do `convert`) anterior a 0001-01-01; abaixo disso o banco não é um limite seguro |
| `EXCHANGE_RATE_DUPLICATE` | o dono já tem o triplo `(from, to, rateDate)`; uma corrida no `UNIQUE` (violação de integridade no flush) vira o mesmo código |
| `EXCHANGE_RATE_FILE_TOO_LARGE` | arquivo de importação com mais de 2 MB, conferido pelo serviço **antes** de ler; o limite do servlet (5 MB) continua respondendo 413 pelo manipulador existente |
| `EXCHANGE_RATE_IMPORT_INVALID` | cabeçalho ausente ou diferente de `date,from,to,rate`, mais de 20.000 linhas de dados, arquivo que não é UTF-8, aspas malformadas ou `format` desconhecido |

Outros: 400 para campo ausente (incluindo `version` no `PUT`) e `onDuplicate`
inválido; 404 para id inexistente **ou de outro dono**, indistinguíveis; 409
`EXCHANGE_RATE_VERSION_CONFLICT` quando `version` do `PUT` difere da gravada
(`ConflictException`, conferida em `ExchangeRateService`).

`GlobalExceptionHandler` ganhou dois manipuladores: `ConflictException` → 409
com o `code` da exceção, e `ObjectOptimisticLockingFailureException` → 409
`EXCHANGE_RATE_VERSION_CONFLICT` **só** quando a entidade que falhou é
`ExchangeRate`, e 409 `VERSION_CONFLICT` para as demais entidades com `@Version`
(antes esse caso fora do replay offline era um erro de servidor). Provado em
`OptimisticLockMappingTest`.

### Contrato do CSV de importação

- Cabeçalho exato `date,from,to,rate` (maiúsculas e espaços ao redor são
  tolerados); UTF-8 estrito (BOM tolerado); separador vírgula, aspas RFC 4180;
  CRLF, LF ou CR; linhas em branco são ignoradas (mas contadas na numeração).
- `date` em `AAAA-MM-DD`; `from` e `to` em código de 3 letras do catálogo
  (minúsculas são aceitas); `rate` decimal com ponto, sem sinal nem expoente.
- Limites: 2 MB e 20.000 linhas de dados por arquivo; `CsvReader`
  (`common/csv`) interrompe a leitura na linha 20.001.
- **Linha inválida não derruba o arquivo**: vira item de `invalid` com o número da
  linha, um `code` estável (`ROW_FIELD_COUNT_INVALID`, `DATE_INVALID`,
  `CURRENCY_UNSUPPORTED`, `EXCHANGE_RATE_SAME_CURRENCY`, `EXCHANGE_RATE_INVALID`,
  `EXCHANGE_RATE_FUTURE_DATE`) e uma mensagem que **nunca ecoa** o conteúdo da
  célula (`docs/security.md`, "Modelo de posse").

### Pré-visualização e importação: uma só leitura (RF-20)

A pré-visualização e a importação passam pela **mesma função de leitura**,
`ExchangeRateCsvImporter.read`, que mantém um conjunto dos
`(from, to, date)` já vistos:

- a **primeira** linha válida de cada identidade segue o fluxo normal;
- as seguintes saem como `DUPLICATE_IN_FILE` (com o número da linha), nas duas
  rotas, e **nunca chegam ao banco**: o `UNIQUE` não é atingido por linha do
  mesmo arquivo. Uma linha inválida não registra a identidade, então uma linha
  válida posterior da mesma identidade ainda vale;
- as linhas válidas são cruzadas com o banco numa só consulta por lote
  (`findForImport`, um superconjunto que o serviço filtra pela chave exata em
  memória). Uma colisão é `DUPLICATE_IN_DATABASE`, com a taxa guardada
  (`existingRate`).

`onDuplicate` só decide o que fazer com a colisão **com o banco**: `SKIP` mantém a
taxa guardada (conta em `skipped`); `OVERWRITE` troca a taxa e marca a origem
como `CSV_IMPORT` (conta em `overwritten`). A importação é uma transação: tudo
ou nada.

Resposta da pré-visualização: `{format, totalRows, valid[], invalid[],
duplicates[]}` (cada duplicata traz `reason`). Resposta da importação:
`{format, totalRows, created, overwritten, skipped, duplicatesInFile, invalid}`.
O log registra só contagens.

### SPI de adaptadores de arquivo

`ReferenceFileImporter` (`id()`, `parse(InputStream)` que devolve `SourceRow`s no
contrato interno, ainda como texto) e `ReferenceFileImporterRegistry` (recebe a
`List<ReferenceFileImporter>` do Spring e escolhe pelo parâmetro `format`;
formato desconhecido é 422 `EXCHANGE_RATE_IMPORT_INVALID`, sem ecoar o valor; dois
adaptadores com o mesmo `id` impedem a subida). O CSV interno é o adaptador
`internal`. Um adaptador novo (PTAX, BCE; FX-S12) é só um bean: validação,
limites, duplicatas e gravação são os mesmos para todos, porque `read` os aplica
às linhas que o adaptador devolve. Uma linha que o adaptador não consegue separar
em colunas sai como `SourceRow.malformed(line)`.

### Provas

`ExchangeRateApiIntegrationTest` (RF-01, RF-02, RF-19), `ExchangeRateOwnershipTest`
(RF-03), `ExchangeRateImportApiTest` (RF-20, SPI de ponta a ponta com um adaptador
de teste), `ExchangeRateImporterRegistryTest`, `ExchangeRateCsvReaderTest`,
`ExchangeRateServiceRaceTest` (corrida no `UNIQUE`, com repositório simulado, porque
um teste de uma só transação não a provoca) e `OptimisticLockMappingTest`.

## Conversão

A preencher em FX-S4 (`docs/exchange-rate-conversion.md`).

## Tela "Câmbio"

Rota `/exchange-rates`, item "Câmbio" no menu Ajustes do cabeçalho e em "Ir
para…". O Início (a primeira tela) diz em palavras qual cotação falta e leva até aqui, sem
mostrar um total geral incompleto. É só online: a rota
não entra em `offlineRouteSupported`, como as demais de câmbio (decisão D-12). O
código vive em `apps/web/src/features/exchange-rates/`.

O que a tela faz:

- **Mostra quão velha é a cotação de cada par** em "Cotações mais recentes": um
  item por par (`pairs.ts`), com o par, a taxa e a linha de idade. `FRESH`:
  "de 12/12 · há 2 dias" ("hoje" com `ageDays` 0, "há 1 dia" com 1). `STALE`:
  "Cotação antiga · há 9 dias". `WITHHELD`: "há 40 dias · ainda converte, mas
  análises e orçamentos ficam sem veredito". Um par `STALE` ou `WITHHELD` tem o
  botão "Atualizar", que abre "Nova cotação" com o par preenchido. A coluna faz a
  própria consulta, sem filtro e com `size=100` (o máximo do servidor), então não
  muda com os filtros nem com a página da lista. Com mais de 100 cotações um par
  antigo pode faltar, e uma nota diz "Pares das 100 cotações mais novas".
- **Lista** as cotações do usuário, da data mais recente para a mais antiga, 20
  por página (`Anterior`/`Próxima`, "Página X de Y"), em "Cotações registradas".
  Cada linha mostra o par ("USD → BRL"), a data, a taxa sozinha e, só nas
  importadas, a marca "Importada (CSV)". Os filtros (moeda de origem, moeda de
  destino, data inicial e final) vão como parâmetros para o servidor e voltam à
  primeira página. Os títulos das colunas ficam sob a barra do app enquanto as
  linhas rolam. Em telas estreitas a tabela usa `table.data.reflow`, sem rolagem
  lateral.
- **Organiza em duas colunas** a partir de 60,5rem: o histórico à esquerda e as
  cotações mais recentes à direita, fixas à vista. No documento a coluna da
  direita vem primeiro, então o Tab passa por ela antes dos filtros. Abaixo
  dessa largura os blocos empilham nessa ordem.
- **Registra** uma cotação (origem, destino, data, taxa). A data aceita no máximo
  o dia de hoje do usuário (`max` do campo); quem decide o que é "hoje" para a
  regra é a API.
- **Edita só a taxa**: o par e a data aparecem como leitura. A requisição leva a
  `version` que o diálogo viu.
- **Exclui** depois de uma confirmação que nomeia a cotação. Valores já gravados
  em contas e lançamentos não mudam. Se o servidor recusa, o motivo fica dentro do
  diálogo.
- **Importa CSV** (formato interno, sem seletor de formato) em três passos:
  escolher o arquivo (`.csv`, até 2 MB, conferido antes de ir ao servidor), ler
  (`POST /exchange-rates/import/preview`, não grava) e gravar
  (`POST /exchange-rates/import?onDuplicate=SKIP|OVERWRITE`, que lê o mesmo arquivo
  de novo). A pré-visualização conta linhas lidas, válidas, inválidas e
  duplicadas e lista cada grupo (até 100 linhas por tabela, com aviso do total).
  Duplicata dentro do arquivo vale a primeira ocorrência; duplicata contra o razão
  mostra a taxa guardada ao lado da do arquivo, e só nesse caso aparece a escolha
  "Manter a taxa guardada" (padrão) ou "Substituir pela taxa do arquivo". O
  resultado mostra as contagens que o servidor devolveu.

A taxa nunca vira número no navegador: é texto do teclado ao pedido (`rate.ts`).
Vírgula ou ponto aceitos na digitação ("5,4321" vira "5.4321"); antes da vírgula,
só dígitos ou milhar bem agrupado com pontos, e depois dela só dígitos ("1,500.00"
é recusado). Mais de 10 casas segue como foi digitado, e a API responde
`EXCHANGE_RATE_INVALID`. Na exibição, zeros à direita do armazenamento de 10 casas
somem, mas ficam pelo menos 2 casas ("5,00").

Estados: carregando (esqueleto), vazio de primeiro uso (convite com "Nova
cotação" e "Importar CSV", sem a coluna das mais recentes), vazio por filtro (com
"Limpar filtros"), erro com "Tentar novamente", e a lista. Se só a consulta das
mais recentes falha, o aviso e o "Tentar novamente" ficam na própria coluna.
Depois de excluir, o foco vai ao título da lista; se a página fica vazia, a tela
volta uma página. Quando "Atualizar" some porque o par ficou em dia, o foco vai ao
título "Cotações mais recentes".

Erros do servidor viram frases em pt-BR (`messages.ts`), mostradas junto do campo
só depois que o usuário confirma um valor, e somem quando ele edita o campo:

| Código | Onde aparece |
|---|---|
| `EXCHANGE_RATE_SAME_CURRENCY` | campo "Moeda de destino" |
| `EXCHANGE_RATE_INVALID` | campo "Taxa" |
| `EXCHANGE_RATE_FUTURE_DATE` | campo "Data da cotação" |
| `EXCHANGE_RATE_DUPLICATE` | campo "Data da cotação" (diz para editar a existente) |
| `CURRENCY_UNSUPPORTED` | alerta do formulário |
| `EXCHANGE_RATE_VERSION_CONFLICT` e 404 na edição | alerta do formulário: "desatualizada" ou "não existe mais", com o botão "Recarregar cotações" |
| `EXCHANGE_RATE_IMPORT_INVALID`, `EXCHANGE_RATE_FILE_TOO_LARGE`, 413 | campo "Arquivo CSV" |

Uma mutação bem-sucedida invalida `exchange-rates` e também `dashboard`,
`accounts`, `budgets` e `insights`, que mostram totais convertidos.

Provas: `exchange-rates.test.tsx` (lista, filtros, paginação, criar, editar,
excluir e o mapa de erros), `exchange-rates-import.test.tsx` (arquivo,
pré-visualização, `onDuplicate`, contagens), `rate.test.ts` e `messages.test.ts`,
sobre uma API simulada que guarda estado (`fakeApi.tsx`). E2E em
`apps/web/e2e/exchange-rates.spec.ts` (fluxos reais; o bloco `visual`, só com
`VISUAL_QA=1`, grava capturas em `qa-screenshots/exchange-rates/`).
