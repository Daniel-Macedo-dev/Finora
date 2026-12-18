# Exportação de dados

O dono leva os próprios dados para fora do servidor: seis conjuntos em CSV e um
JSON completo com as cotações e a moeda base. A exportação é **só do dono
autenticado**, **só online** (o Service Worker nunca cacheia a API) e **nunca
grava nem calcula valor convertido**: cada valor sai na moeda em que foi
registrado. Origem do desenho: seção 5.5 e decisões D-11, D-22 e D-27 de
[design/2026-12-08-cambio-e-relatorios.md](design/2026-12-08-cambio-e-relatorios.md);
pacote `com.finora.api.dataexport`.

## Endpoints

| Rota | Conteúdo |
| --- | --- |
| `POST /api/exports/transactions.csv` | lançamentos do dono |
| `POST /api/exports/accounts.csv` | contas |
| `POST /api/exports/categories.csv` | categorias |
| `POST /api/exports/credit-cards.csv` | cartões de crédito |
| `POST /api/exports/goals.csv` | metas (os aportes já estão em `currentAmount`) |
| `POST /api/exports/wishlist.csv` | itens da lista de desejos |
| `POST /api/exports/all.json` | os seis conjuntos, `exchangeRates` e `settings.baseCurrency` |

- **Método e CSRF.** É `POST` sob a proteção CSRF de sempre (cookie `XSRF-TOKEN`
  reenviado em `X-XSRF-TOKEN`); sem o token a resposta é 403 `CSRF_INVALID`.
  Não pede senha de novo (P-04). `GET` responde 405.
- **Dono.** Sempre de `CurrentUserProvider`; nenhum parâmetro, corpo ou query
  escolhe o dono (`?userId=` é ignorado). Linha de outro usuário nunca aparece.
- **Conjunto desconhecido** (`/api/exports/budgets.csv`, `/api/exports/all.csv`):
  404 em RFC 9457, no mesmo estilo dos demais recursos.
- **Cabeçalhos da resposta.** `Content-Disposition: attachment;
  filename="finora-<conjunto>-<data>.csv|json"` (a data vem do `Clock`
  injetado), `Cache-Control: no-store`, `Content-Type: text/csv;charset=UTF-8`
  ou `application/json`. Os cabeçalhos saem antes do corpo.
- **Aviso (P-02).** O arquivo gerado **não é cifrado** no disco do dono. Quem
  mostra o aviso é a tela de exportação (FX-S11).

## Colunas dos CSV

Cabeçalho em inglês, igual ao nome dos campos da API; a mesma lista dá as
chaves do JSON (`ExportSpecs` é o único lugar onde as colunas estão
definidas). Valor e moeda andam juntos: a coluna `currency` vem logo depois da(s)
coluna(s) de valor.

| Conjunto | Colunas |
| --- | --- |
| `transactions` | `id,type,amount,currency,description,date,categoryId,categoryName,accountId,accountName,paymentMethod,legacyCredit,financiallyActive,wishlistItemId,commitmentId,statementImportItemId,notes,version` |
| `accounts` | `id,name,type,openingBalance,currency,archived,displayOrder` |
| `categories` | `id,name,type,active,isDefault` |
| `credit-cards` | `id,name,issuer,brand,lastFourDigits,closingDay,dueDay,defaultPaymentAccountId,creditLimit,currency,archived` |
| `goals` | `id,name,targetAmount,currentAmount,currency,targetDate,archived,version` |
| `wishlist` | `id,name,notes,categoryId,categoryName,referencePrice,targetPrice,currency,priority,desiredDate,status,version` |

- `transactions.csv` inclui `financiallyActive`: sem ele, a despesa de crédito
  legado já convertida (que fica `false` enquanto a conversão ativa a substitui)
  seria recontada ao reimportar o arquivo.
- `accounts` não leva `currentBalance`: é um valor derivado, calculado pela API,
  e o arquivo só carrega o que está gravado (`openingBalance`).
- Uma meta tem dois valores (`targetAmount`, `currentAmount`) e uma moeda só, na
  coluna seguinte; o mesmo vale para `wishlist` (`referencePrice`, `targetPrice`).

## Regras do CSV

- UTF-8 (sem BOM), vírgula, ponto decimal, `\n` entre as linhas, datas em
  ISO-8601 (`2026-12-08`), booleanos `true`/`false`, célula vazia para ausente.
- **RFC 4180.** A célula com vírgula, aspas ou quebra de linha vai entre aspas, e
  aspas internas são dobradas (`""`).
- **Casas decimais da moeda.** Todo valor sai com as casas da sua moeda: duas
  para BRL, USD, EUR, GBP, CAD, AUD e CHF (`1234.50`), nenhuma para JPY (`1500`).
  Nunca `normalize(..).toPlainString()` (D-17).
- **Proteção contra fórmula, só em texto.** `common/csv/CsvWriter` tem dois
  métodos de escrita: `text(...)` e `number(...)`.
  - Célula de **texto** cujo primeiro caractere é `=`, `+`, `-`, `@`, tab ou CR sai
    prefixada por `'` (`=SOMA(A1)` vira `'=SOMA(A1)`). O prefixo vem antes das
    aspas do RFC 4180.
  - Célula **numérica** (`BigDecimal` ou `long` pelo método `number`) **nunca** é
    prefixada, nem a negativa: ali o `-` é sinal, e um `'` transformaria `-12.50`
    em texto e quebraria toda soma da coluna.
  - O tipo é decidido pela coluna (`ExportValue`), não por adivinhação do conteúdo.

## Fluxo e lotes

- A resposta é **um** `StreamingResponseBody`: o corpo é escrito direto na
  resposta, sem montar a lista inteira em memória.
- A leitura é por **chave**, em lotes de 500 (`ExportPolicy.BATCH_SIZE`):
  `id > :último order by id`, no máximo 500 linhas. Um lote cheio provoca mais uma
  leitura, e um lote menor encerra: 5.000 lançamentos são 10 leituras de 500 mais a
  leitura final vazia; 1.200 cotações são 500, 500 e 200.
- Depois de cada lote o `EntityManager` é limpo (`clear()`), então a memória fica
  constante por lote, qualquer que seja o tamanho do histórico. As linhas são
  cópias (`ExportRows`), sem referência a entidade gerenciada.
- Os leitores são próprios do pacote (`TransactionBatchReader`,
  `OwnerSetReader`, JPQL via `EntityManager`) e **não editam nenhum repositório de
  outro domínio**. As cotações usam só
  `ExchangeRateRepository.findByUserIdAndIdGreaterThanOrderByIdAsc`
  (`ExchangeRateBatchReader`).
- O corpo roda em outra thread, fora da requisição. Por isso o dono é lido em
  `CurrentUserProvider` **antes** de criar o fluxo e a leitura roda numa transação
  própria, somente leitura (`TransactionTemplate`).
- **Instantâneo único.** A transação de leitura é `REPEATABLE READ` (somente
  leitura): no PostgreSQL, todos os lotes e conjuntos de uma exportação enxergam
  o mesmo instante. Sem isso, uma edição concorrente poderia deixar um
  lançamento apontando para uma conta ou categoria que não está nos arrays
  exportados.
- **Falha no meio da exportação.** O status 200 e os cabeçalhos já foram
  enviados, então o cliente não recebe um erro HTTP: recebe um arquivo
  **truncado e inválido**. O CSV termina no meio das linhas. O `all.json` fica
  sem os `]` e `}` finais e **não passa em nenhum parser** (o gerador do Jackson é
  criado sem `AUTO_CLOSE_CONTENT` nem `AUTO_CLOSE_TARGET`, justamente para não
  fechar o documento e parecer completo). Quem importa deve tratar JSON que não
  parseia como exportação incompleta e baixar de novo. O que ainda pode virar
  erro limpo é só o que roda antes do primeiro byte, como a leitura da moeda
  base. Nada é gravado no servidor por causa da falha.
- **Log só de contagens** (`rows=…`), nunca de valor.

## `all.json`

Um único documento, escrito com um `JsonGenerator` do Jackson, sem DTO montado em
memória:

```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-12-08T22:00:00Z",
  "coveredSets": ["transactions", "accounts", "categories", "creditCards", "goals", "wishlist", "exchangeRates", "settings"],
  "notCoveredSets": ["budgets", "commitments", "…"],
  "settings": { "baseCurrency": "BRL" },
  "transactions": [ { "id": 1, "amount": 42.00, "currency": "BRL", "...": "..." } ],
  "accounts": [], "categories": [], "creditCards": [], "goals": [], "wishlist": [],
  "exchangeRates": [ { "id": 1, "fromCurrency": "USD", "toCurrency": "BRL", "rateDate": "2026-12-08", "rate": "5.4321000000", "source": "MANUAL", "version": 0 } ]
}
```

- Valor de dinheiro é **número JSON** com as casas da moeda; só `rate` é **string**
  decimal (as dez casas guardadas), como em D-17.
- Cada linha tem as mesmas chaves das colunas do CSV do conjunto.
- `schemaVersion: 1` e `coveredSets`/`notCoveredSets` declaram o que o arquivo
  cobre, para um export parcial nunca se passar por completo.

## O que fica de fora

- **Nunca exportado:** hash de senha, token de sessão, recibos de mutação offline,
  arquivos brutos de extrato e conteúdo de notificações. As linhas nem leem essas
  entidades.
- **Não coberto nesta versão (P-03):** `budgets`, `commitments` e
  `commitment_occurrences`, `category_mapping_rules`, compras, parcelas, faturas,
  pagamentos e ajustes de cartão, conversões de crédito legado, opções de compra,
  histórico de preço da lista de desejos, preferências de notificação e as demais
  chaves de `app_settings`. Cobrir o razão completo é uma opção futura, não
  uma promessa; se o mantenedor a pedir, entra a fatia FX-S14 (leitores novos em
  `dataexport/`, `DataExportFull*Test`), que move nomes de
  `ExportPolicy.NOT_COVERED_SETS` para a lista coberta sem mudar o `schemaVersion`
  dos conjuntos que já existem.

## Padrões em vigor

Os pontos que o desenho deixou como perguntas são hoje os **padrões do produto**.
Cada um tem um único lugar no código e pode mudar depois:

- **P-02, arquivo sem criptografia e aviso na tela.** O arquivo baixado não é
  cifrado, e a tela de exportação (`DataExportSettings`) avisa isso: "O arquivo
  baixado não é criptografado."
- **P-03, seis conjuntos com cobertura declarada.** `ExportDataset` lista os seis
  conjuntos de CSV; `ExportPolicy.EXTRA_JSON_SETS` acrescenta `exchangeRates` e
  `settings`, que só o `all.json` leva; `ExportPolicy.NOT_COVERED_SETS` diz o que o
  arquivo deixa de fora; tudo sob `ExportPolicy.SCHEMA_VERSION` (hoje `1`).
- **P-04, `POST` com CSRF e sem pedir a senha de novo.** Os `@PostMapping` de
  `DataExportController`.
- **P-05, idade da cotação.** Não é desta fatia (a exportação não converte nada),
  mas é o padrão dos consumidores que convertem: `RatePolicy.STALE_WARN_DAYS` = 7
  (aviso) e `RatePolicy.STALE_WITHHOLD_DAYS` = 30 (veredito acionável retido). Ver
  [multi-currency-core.md](multi-currency-core.md).

## Os pontos de decisão, num lugar só

| Decisão | Onde está |
| --- | --- |
| P-02, aviso de arquivo sem criptografia | `DataExportSettings` (a tela de exportação) |
| P-03, amplitude | `ExportDataset` (os seis conjuntos), `ExportPolicy.EXTRA_JSON_SETS` e `ExportPolicy.NOT_COVERED_SETS` |
| P-04, método e senha | os `@PostMapping` de `DataExportController`; sem reautenticação |
| Versão do JSON | `ExportPolicy.SCHEMA_VERSION` |
| Tamanho do lote | `ExportPolicy.BATCH_SIZE` |
| P-05, idade da cotação | `RatePolicy.STALE_WARN_DAYS` e `RatePolicy.STALE_WITHHOLD_DAYS`; a exportação não converte nada |

## Testes

`CsvWriterTest` (6 casos de injeção em texto, 2 de número negativo, aspas e
quebras), `DataExportOwnershipTest` (7 chamadas × 2 usuários, mais POST sem CSRF),
`DataExportFormatTest` (cabeçalhos, casas por moeda, fórmula ponta a ponta,
404/405/401, dono nunca vindo da query), `TransactionExportStreamingTest` (5.000
lançamentos, leituras contadas por um espião no leitor de lotes e contexto de
persistência vazio no início de cada leitura) e `AllJsonExportStreamingTest` (5.000
lançamentos e 1.200 cotações, JSON válido de ponta a ponta; e, com uma leitura que
falha no segundo lote, corpo truncado que não parseia e não termina em `}`). Prova:
`apps/api/mvnw -f apps/api/pom.xml -B test -Dtest="DataExport*Test,CsvWriterTest,TransactionExportStreamingTest,AllJsonExportStreamingTest"`.
Os testes de fluxo rodam sem a transação de teste (o corpo lê numa transação
própria e só enxerga dado já gravado) e criam usuários novos a cada teste.
