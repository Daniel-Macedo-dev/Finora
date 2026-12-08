# Câmbio, conversão em moeda base, relatórios anuais e exportação: design doc

- **Tipo:** design doc
- **Status:** rascunho
- **Data:** 2026-12-08
- **Base de código:** `main` em `5f50f64` (última migração: `V17__notification_currency_provenance.sql`)
- **Decisões:** as técnicas estão na seção 7; o que depende do mantenedor (custo, contas ou provedores externos, privacidade de dado que sai do dispositivo) está na seção 8, marcado `[Daniel]`.

Convenção de citação: `arquivo:linha` sobre o estado de `5f50f64`. Caminhos de
Java são relativos a `apps/api/src/main/java/com/finora/api/`.

## 1. Contexto e problema

1. O roadmap reserva a próxima grande etapa a "razão histórico de câmbio,
   conversão determinística e analytics em moeda base", seguida de "relatórios
   anuais e exportação" (`docs/roadmap.md:291-298`). A etapa só começa com o
   núcleo multi-moeda concluído (`docs/multi-currency-core.md:251-252`).
2. Hoje **não existe cotação**: nenhuma conversão, nenhum total consolidado
   entre moedas, nenhuma análise de compra em moeda estrangeira
   (`docs/multi-currency-core.md:221-222`).
3. `CurrencyTotals` agrupa por moeda e só expõe `baseTotal` quando tudo já está
   na moeda base; caso contrário `baseTotal` é nulo e `unconvertedCurrencies`
   lista "exatamente o que uma etapa de câmbio precisaria converter"
   (`common/money/CurrencyTotals.java:40-60`, `docs/multi-currency-core.md:105-112`).
4. Cinco consumidores recusam ou escondem resultado por falta de cotação:
   - Painel: taxa de poupança e variação mensal ficam nulas se um operando não é
     completo em moeda base (`dashboard/DashboardService.java:134-150`).
   - Orçamentos: `INCOMPLETE`, com `remainingAmount` e `percentUsed` nulos
     (`budget/BudgetService.java:259-281`; `docs/multi-currency-core.md:167-187`).
   - Insights: regras agregadas retidas e reportadas em `aggregateCoverage`
     (`insight/InsightService.java:144-152`, `:248`, `:289`, `:375`;
     `docs/multi-currency-core.md:230-233`).
   - Análise de compra: `EXCHANGE_RATE_REQUIRED` no lugar de `BUY`/`WAIT`
     (`purchaseanalysis/PurchaseAnalysisDtos.java:16-28`;
     `purchaseanalysis/PurchaseAnalysisService.java:148-180`).
   - Previsão: uma corrida independente por moeda, sem consolidação
     (`docs/multi-currency-core.md:147-152`).
5. A moeda base não pode mudar depois que existe dado financeiro
   (`settings/BaseCurrencyGuard.java:64-88`; `docs/multi-currency-core.md:46-53`),
   porque nada é convertido. A cotação não altera essa regra: ela é uma camada
   de leitura sobre valores que continuam gravados na moeda original.
6. O agregado mensal existente agrupa por mês, tipo e moeda
   (`transaction/TransactionRepository.java:68-77`). Não há consulta por dia, que
   a conversão por data exige.
7. Não existe relatório anual nem exportação de dados: as rotas do web
   (`apps/web/src/App.tsx:45-61`) cobrem painel, lançamentos, importação,
   cartões, orçamentos, previsão e demais telas, sem relatório ou exportação.
   O proprietário não consegue tirar os próprios dados do Finora.

Quem sofre: o usuário que recebe ou gasta em mais de uma moeda e hoje lê, no
painel, uma linha por moeda e razões em branco.

## 2. Proposta

- **Solução.** Um razão de cotações por usuário (par de moedas, data, taxa), com
  entrada manual e importação de CSV genérico, sem rede. Um conversor
  determinístico, puro e testável, usado por todos os consumidores. Os totais
  consolidados passam a trazer, **ao lado** dos campos atuais, um bloco
  `converted` com o total em moeda base, as cotações aplicadas e o que faltou. Um
  relatório anual (tela e CSV) e uma exportação dos dados brutos do dono
  (CSV por conjunto e JSON completo). A exportação não depende de câmbio.
- **Escopo:**
  - Razão de cotações: tabela, API, tela, importação de CSV genérico.
  - Conversor determinístico: regra de data, arredondamento, inversa, cruzada,
    resultado tipado de "cotação ausente".
  - Consolidação em moeda base em: painel, saldos de contas, orçamentos,
    insights e análise de compra.
  - Relatório anual por mês, categoria e moeda, com valores nativos e
    convertidos, tela e CSV.
  - Exportação do dono: transações, contas, categorias, cartões, metas e lista de
    desejos, em CSV e em JSON.
- **Fora do escopo** (de propósito):
  - Qualquer coleta de cotação por rede, scraping ou provedor externo. Ver D-01
    e P-01.
  - Previsão consolidada em moeda base. A previsão continua por moeda
    (D-09).
  - Ganho/perda cambial, spread, taxas, reavaliação de saldo e pagamento de
    fatura entre moedas (`docs/multi-currency-core.md:223-224`).
  - PDF (D-10) e "IA financeira" (`docs/roadmap.md:300-303`).
  - Troca da moeda base com dados existentes. A regra de `BaseCurrencyGuard`
    permanece.
  - Cotação em fila offline: rotas de câmbio e exportação são só online (D-12).
- **Premissas:**
  - O catálogo de moedas continua fechado em 8 códigos
    (`common/money/CurrencyCode.java:24-31`).
  - O armazenamento de valores continua `NUMERIC(14,2)`
    (`docs/multi-currency-core.md:30-35`).
  - A taxa tem 10 casas decimais, a mesma precisão intermediária que o código já
    declara (`common/money/MoneyRules.java:30`).
- **Jornadas principais:**
  1. Em "Câmbio", o usuário informa `USD→BRL`, data `2026-12-05`, taxa
     `5,4321`. O painel de dezembro passa a mostrar o total em BRL, com a nota
     "convertido a 5,4321 de 05/12/2026".
  2. O usuário envia um CSV `date,from,to,rate` com 120 linhas. O Finora mostra
     a pré-visualização (linhas válidas, inválidas e duplicadas) e só grava
     depois da confirmação.
  3. O usuário abre Relatório anual 2026 e vê 12 meses × categorias × moedas.
     Onde falta cotação, a célula diz "sem cotação para USD em 03/2026" em vez de
     um número.
  4. O usuário baixa o relatório em CSV e, em Configurações, baixa seus dados
     (um arquivo JSON com tudo, ou um CSV por conjunto).

## 3. Definição de pronto

Cada critério vale como aceite de pelo menos uma tarefa da seção 9.

- [ ] **FX:RF-01** A API grava uma cotação `(from, to, rate_date, rate)` por
  usuário e recusa com 422 uma taxa `<= 0`, com mais de 10 casas decimais, par
  com moedas iguais, moeda fora do catálogo de 8 códigos e data posterior a hoje
  pelo `Clock`. Prova: `ExchangeRateApiIntegrationTest`, 1 caso por código de erro
  da seção 5.4.
- [ ] **FX:RF-02** O razão guarda no máximo 1 cotação por
  `(user_id, from, to, rate_date)`; uma segunda gravação do mesmo triplo recebe
  `EXCHANGE_RATE_DUPLICATE`. Prova: teste de integração mais `UNIQUE` no banco
  provado em `MigrationFromPopulatedV17Test`.
- [ ] **FX:RF-03** O usuário B recebe 404 em 100% das rotas de cotação que citam
  um id de cotação do usuário A, e a lista de B tem 0 linhas de A. Prova:
  `ExchangeRateOwnershipTest`, seguindo o padrão de
  `docs/security.md:61-107`.
- [ ] **FX:RF-04** O conversor aplica a cotação de maior `rate_date <= D`,
  jamais a de data posterior, e devolve a data usada. Prova:
  `CurrencyConverterTest` com 6 casos (data exata, dia anterior, 3 dias antes,
  só cotação futura, nenhuma cotação, limite no dia de hoje).
- [ ] **FX:RF-05** O conversor arredonda o resultado a `fractionDigits` da moeda
  de destino, `HALF_UP`: `100,00 BRL × 28,3333` dá `2833 JPY` (inteiro de
  ienes) e `10,00 USD × 5,4321` dá `54,32 BRL`. Prova: `CurrencyConverterTest`,
  8 casos numéricos fixos, incluindo destino JPY e origem JPY.
- [ ] **FX:RF-06** Com apenas a cotação inversa gravada, a conversão divide o
  valor pela taxa a 10 casas; com só pernas via moeda base, calcula a cruzada
  com **1** arredondamento final. Prova: `CurrencyConverterTest`, 5 casos
  (direta, inversa, cruzada, direta e inversa empatadas, par sem caminho).
- [ ] **FX:RF-07** Sem cotação aplicável a conversão devolve o resultado tipado
  `RATE_MISSING` com `(from, to, asOf)` e **nunca** devolve o valor original, 1:1
  ou zero. Prova: `CurrencyConverterTest` (o resultado sem cotação é `RateMissing`, que
  não tem campo de valor) e, em cada `*ConvertedApiTest`, 1 caso com 100 USD sem
  cotação e um valor em BRL conhecido: o total convertido é exatamente o valor em
  BRL, o `status` é `PARTIAL` ou `RATE_MISSING` e `amount` nunca é o valor
  nativo. `ConversionResult` é `sealed` e os consumidores o tratam com `switch`
  sem `default`, então o compilador recusa um ramo esquecido.
- [ ] **FX:RF-08** `GET /api/exchange-rates/convert` devolve 200 com
  `availability` `AVAILABLE` ou `RATE_MISSING` e, quando disponível, o valor, a
  taxa e a data aplicada. Prova: `ExchangeRateConvertApiTest`.
- [ ] **FX:RF-09** O painel devolve, para receitas, despesas, resultado e saldos,
  um bloco `converted` com `status` `COMPLETE`, `PARTIAL` ou `RATE_MISSING`; com
  status `COMPLETE`, `savingsRate` e `variation` são não nulos quando o
  denominador é maior que zero. Os campos atuais de `CurrencyTotals` continuam
  idênticos byte a byte. Prova: `DashboardConvertedApiTest` e o teste de
  contrato de JSON existente do painel sem alteração.
- [ ] **FX:RF-10** Um orçamento em BRL com gasto em USD e cotação em todos os dias
  de gasto sai de `INCOMPLETE` e passa a ter `remainingAmount` e `percentUsed`
  não nulos; basta 1 dia de gasto sem cotação para voltar a `INCOMPLETE`.
  Prova: `BudgetConvertedApiTest`, 3 casos.
- [ ] **FX:RF-11** A análise de compra de um item em USD com cotação do dia
  retorna `BUY` ou `WAIT` e o texto cita a taxa e a data; sem cotação,
  continua `EXCHANGE_RATE_REQUIRED`. Prova: `PurchaseAnalysisConvertedApiTest`.
- [ ] **FX:RF-12** Os insights agregados que hoje aparecem em
  `aggregateCoverage` passam a rodar quando os operandos têm status `COMPLETE`, e
  continuam retidos, listados em `aggregateCoverage`, quando algum é `PARTIAL`
  ou `RATE_MISSING`. Prova: `InsightConvertedApiTest`, 2 casos.
- [ ] **FX:RF-13** `GET /api/reports/annual?year=YYYY` devolve 12 meses, cada um
  com despesa e receita por categoria e moeda nativa, mais o equivalente
  convertido por `(mês, categoria)` e um `status` por célula. O ano aceito vai de
  2000 ao ano corrente pelo `Clock`; fora disso, 422 `REPORT_YEAR_INVALID`.
  Prova: `AnnualReportApiTest`, com um ano de 3 moedas e 1 cotação faltando.
- [ ] **FX:RF-14** `GET /api/reports/annual.csv?year=YYYY` devolve o mesmo
  conteúdo em CSV UTF-8, 1 linha por `(mês, categoria, moeda)`, com as colunas da
  seção 5.5. Prova: `AnnualReportCsvTest`, comparando com o JSON da RF-13 linha a
  linha.
- [ ] **FX:RF-15** `GET /api/exports/{dataset}.csv`, para os 6 conjuntos
  (`transactions`, `accounts`, `categories`, `credit-cards`, `goals`,
  `wishlist`), e `GET /api/exports/all.json` devolvem só linhas do dono
  autenticado: 0 linhas de outro usuário em um banco com 2 usuários. Prova:
  `DataExportOwnershipTest`, 7 chamadas × 2 usuários.
- [ ] **FX:RF-16** Toda célula de **texto** de CSV cujo primeiro caractere é `=`,
  `+`, `-`, `@`, tab ou CR sai prefixada por `'`, e toda célula **numérica**
  (`BigDecimal` escrito pelo método de número do `CsvWriter`, inclusive negativo
  como `-12.50`) sai sem prefixo, porque ali o `-` é sinal; o CSV de transações de um usuário com 5.000
  lançamentos sai em 1 resposta em fluxo, em lotes de 500, sem carregar a lista
  inteira em memória. Prova: `CsvWriterTest` (6 casos de injeção em texto e 2 de número negativo) e
  `TransactionExportStreamingTest`.
- [ ] **FX:RF-17** A tela mostra "convertido a <taxa> de <data>" em todo valor
  convertido e nunca mostra um valor convertido sem taxa; um total em
  `RATE_MISSING` mostra a lista de pares e datas sem cotação com um link para
  "Câmbio". O web não calcula regra financeira: só exibe o que a API devolveu.
  Prova: testes Vitest de `CurrencyTotal` e `CurrencyStat` (3 estados cada) mais
  1 jornada Playwright por consumidor.

- **Degraus da escada que valem:** lint · typecheck · unitário (JUnit e Vitest) ·
  integração com PostgreSQL real · migração a partir de banco populado ·
  navegador (Playwright, E2E e QA visual) · revisão independente.
- **Evidência exigida no aceite de cada tarefa:** SHA do commit; saída de
  `mvnw verify` (API) e de `lint`, `typecheck`, `test`, `build`, `verify:pwa`
  (web); para fatias com tela, a lista de capturas inspecionadas; para a migração,
  o nome do teste a partir de banco populado.

## 4. Arquitetura

- **Módulos envolvidos:**
  - Novo pacote `exchangerate` (entidade, repositório, serviço, controlador,
    DTOs, conversor, importador de CSV).
  - Novo pacote `report` (relatório anual).
  - Novo pacote `dataexport` (exportação).
  - Consumidores alterados: `dashboard`, `account`, `budget`, `insight`,
    `purchaseanalysis`, `financialcontext`.
  - Web: `apps/web/src/features/exchange-rates`, `reports`, `settings`,
    `components/CurrencyTotal.tsx`, `components/CurrencyStat.tsx`.
- **Já existe e não muda:**
  - `CurrencyCode` e seu catálogo de 8 códigos
    (`common/money/CurrencyCode.java:22-31`).
  - `CurrencyTotals` e o significado de cada campo
    (`common/money/CurrencyTotals.java:52-60`). O bloco `converted` é **aditivo**:
    um cliente antigo ignora o campo novo.
  - `MoneyRules` (`common/money/MoneyRules.java:30-51`).
  - `BaseCurrencyGuard` e a regra de bloqueio da troca de moeda base
    (`settings/BaseCurrencyGuard.java:64-88`). Cotação não entra na lista de
    dados que bloqueiam a troca: ela não reinterpreta nada.
  - `CurrentUserProvider` como única origem do dono
    (`identity/CurrentUserProvider.java:8-24`), `NotFoundException` para
    recurso alheio (`account/AccountService.java:180`) e o mapeamento
    RFC 9457 de `BusinessRuleException` para 422 com `code`
    (`common/web/GlobalExceptionHandler.java:38-44`).
  - Fila offline e `RequestFingerprint`: nenhuma rota nova entra no registro de
    mutações offline (D-12), então o hash de mutações existentes não muda
    (`docs/multi-currency-core.md:189-208`).
- **A criar:**
  - `V18__exchange_rate_ledger.sql` (seção 5.1).
  - `ExchangeRate` (entidade `AuditableEntity`, `common/persistence/AuditableEntity.java:12-27`),
    `ExchangeRateRepository`, `ExchangeRateService`, `ExchangeRateController`.
  - `CurrencyConverter`: classe pura, sem acesso a banco; recebe um
    `RateBook` (mapa já carregado de `(from,to)` → cotações ordenadas por data)
    e devolve `ConversionResult` (seção 5.3). Isso a torna testável sem Spring e
    sem relógio.
  - `ConvertedTotal` e `AppliedRate` (DTOs, seção 5.3).
  - `CsvWriter` (RFC 4180, proteção contra injeção de fórmula) em
    `common/csv`.
- **A alterar:**
  - `DashboardService` e `DashboardDtos` (bloco `converted`;
    `dashboard/DashboardService.java:127-150`).
  - `AccountService.overview` (saldos convertidos; `account/AccountService.java:73-79`).
  - `BudgetService.toResponse` (`budget/BudgetService.java:255-285`).
  - `InsightService` (`insight/InsightService.java:248`, `:289`, `:375`).
  - `PurchaseAnalysisService.unavailability` e o ramo de disponibilidade
    (`purchaseanalysis/PurchaseAnalysisService.java:148-180`).
  - `TransactionRepository`: consulta nova agrupada por `(data, tipo, moeda)`
    e por `(data, categoria, moeda)`, ao lado das existentes
    (`transaction/TransactionRepository.java:68-77`, `:109-117`).
  - `CardInstallmentRepository` e `InvoiceAdjustmentRepository`: consultas novas
    por `(mês de referência, categoria, moeda do cartão)` sobre uma janela, ao
    lado das de mês único (`:97-108` e `:141-150` na primeira; `:125-140` e
    `:168-179` na segunda). As somas por mês e moeda já existem
    (`:80-91` e `:146-162`) e bastam para painel e orçamentos.
  - `GlobalExceptionHandler` não muda: os novos erros são
    `BusinessRuleException`.
- **Fluxo (conversão de um total de fluxo, por exemplo despesas do mês):**
  1. O serviço do consumidor lê o dono em `CurrentUserProvider` e a moeda base
     em `SettingsService`.
  2. Uma consulta agrupada devolve somas por `(data, moeda)` (limitada a 8
     moedas × dias do período, nunca 1 consulta por lançamento).
  3. `ExchangeRateRepository` carrega **uma vez** as cotações do dono para os
     pares necessários (inclusive as pernas cruzadas pela moeda base): por par, a
     cotação mais recente com `rate_date <= min(data)` mais todas as de
     `min(data)` a `max(data)`. Não há janela de corte por idade: uma cotação de
     40 dias antes é carregada e sai marcada `stale` (seção 5.2, item 3). O
     índice `(user_id, from, to, rate_date DESC)` atende as duas leituras.
  4. `CurrencyConverter` converte cada grupo `(data, moeda)` na data do grupo,
     arredonda por grupo na moeda base e soma os grupos arredondados.
  5. O serviço monta `ConvertedTotal`: total, `status`, `appliedRates`
     (deduplicadas por `(from, to, rateDate)`) e `missing`.
- **Fluxo (saldos e limites, fotografias):** mesma sequência, com 1 data só, a
  de hoje pelo `Clock` injetado (`common/config/TimeConfig.java:16-17`), e uma
  moeda zerada não bloqueia nada (`CurrencyTotals.ofSnapshots`,
  `docs/multi-currency-core.md:128-131`).
- **Aspectos transversais:**
  - **Segurança.** Dono sempre de `CurrentUserProvider`; cotação alheia = 404;
    CSRF mantido nos `POST`, `PUT` e `DELETE` (`docs/security.md:36-44`); nenhum
    segredo novo e nenhum provedor externo, o que preserva
    `docs/multi-currency-core.md:216` ("sem provedor externo, sem segredo novo").
  - **Privacidade.** Cotações não são dado pessoal, mas o conjunto de pares
    que o usuário registra revela as moedas que ele usa; ficam no dono. A
    exportação é só do dono, com `Cache-Control: no-store`; nenhum conteúdo
    financeiro vai para log (`docs/multi-currency-core.md:217`). Exportar tira
    dado do servidor para o dispositivo do próprio dono, e o arquivo gerado
    **não é cifrado** no disco do dono: isso entra na tela de exportação como
    aviso (P-02).
  - **Custo.** Zero: sem rede, sem serviço novo.
  - **Observabilidade.** Log só de contagens (`rows=…`, `rejected=…`), nunca de
    valores. O resultado `RATE_MISSING` é dado de produto, não erro, e não gera
    log de nível `WARN`.
  - **Limites.** Importação: 2 MB e 20.000 linhas por arquivo; exportação:
    transações em lotes de 500; consulta de cotações limitada a
    `8 × 7 = 56` pares ordenados possíveis (catálogo fechado).

## 5. Dados e contratos

### 5.1 Tabela e plano de migração

Migração nova `V18__exchange_rate_ledger.sql`. Nenhuma migração existente é
editada (`docs/multi-currency-core.md:60`).

```
exchange_rates
  id             BIGSERIAL PK
  user_id        BIGINT NOT NULL  FK -> users(id)      (como V4, V4__identity_and_ownership.sql:83-86)
  from_currency  VARCHAR(3) NOT NULL  CHECK IN (catálogo de 8 códigos)
  to_currency    VARCHAR(3) NOT NULL  CHECK IN (catálogo de 8 códigos)
  rate_date      DATE NOT NULL
  rate           NUMERIC(20,10) NOT NULL  CHECK (rate > 0)
  source         VARCHAR(16) NOT NULL  CHECK IN ('MANUAL','CSV_IMPORT')
  created_at, updated_at  TIMESTAMPTZ NOT NULL   (AuditableEntity)
  version        BIGINT NOT NULL DEFAULT 0       (otimismo, como Budget.java:47-48)
  CHECK (from_currency <> to_currency)
  UNIQUE (user_id, from_currency, to_currency, rate_date)
  INDEX  (user_id, from_currency, to_currency, rate_date DESC)
```

- Significado: **1 `from_currency` = `rate` `to_currency`** na `rate_date`.
- O catálogo é repetido em `CHECK`, como em V15 (`V15__multi_currency_core.sql:28-30`,
  `:60-78`).
- O índice atende a pergunta "maior `rate_date <= D`" por par.
- `rate_date <= hoje` é regra de serviço (depende do `Clock`), não de `CHECK`:
  um `CHECK` com `CURRENT_DATE` usaria o fuso do banco e divergiria do
  `Clock`, o problema que `AGENTS.md` ("Lógica de datas recebe o `Clock`
  injetado") manda evitar.
- **Compatibilidade.** A migração só **cria** uma tabela vazia: nenhuma linha
  existente é lida ou alterada. Mesmo assim, o teste
  `MigrationFromPopulatedV17Test` parte de um banco populado em V17 (padrão de
  `MigrationFromPopulatedV14Test` e `MigrationFromPopulatedV16Test`) e prova que
  cada valor numérico de contas, lançamentos, orçamentos, cartões e metas é
  idêntico depois da V18, que a tabela nova nasce com 0 linhas, que o
  `UNIQUE` recusa a segunda cotação do mesmo triplo e que o `CHECK` recusa `rate = 0`
  e `from = to`.
- Nenhuma tabela de importação própria: o lote do CSV é efêmero (pré-visualização
  em memória, sem arquivo bruto no disco), diferente de extratos
  (`docs/security.md:80-88`), porque o CSV de cotações é pequeno (2 MB) e é
  gravado ou descartado no mesmo pedido de confirmação (D-04).

### 5.2 Regras do conversor (Q2)

1. **Qual taxa vale para qual data.** Para converter na data `D`, vale a cotação
   de **maior `rate_date <= D`** do par. Cotação com `rate_date > D` nunca é
   usada, mesmo que seja a única. A data de aplicação e a idade em dias
   (`D - rate_date`) acompanham o resultado.
2. **Dia útil.** O razão não conhece feriados: "dia útil anterior mais próximo"
   é consequência de a cotação existir só nos dias em que o usuário (ou o
   arquivo) a informou. Fim de semana e feriado caem na cotação anterior pela
   regra 1, sem calendário de feriados.
3. **Cotação antiga.** Não há corte: um resultado com idade `> 7` dias recebe
   `stale = true` e a tela mostra "cotação de <data>, <N> dias antes". O corte
   fixo de 7 dias esconderia valor sem avisar; o aviso é determinístico e só
   informa. O limiar 7 é constante de serviço, não configuração.
4. **Qual data cada tipo de valor usa.**
   - **Fluxo de lançamento** (receita e despesa de conta): a data do próprio
     lançamento (`occurredOn`).
   - **Despesa de cartão** (parcela reconhecida e ajuste de fatura): não tem
     data de lançamento; o sistema a soma por mês de referência da fatura
     (`creditcard/installment/CardInstallmentRepository.java:80-91`,
     `creditcard/adjustment/InvoiceAdjustmentRepository.java:146-162`; usada em
     `dashboard/DashboardService.java:275-283` e `budget/BudgetService.java:214-223`).
     A data de conversão é **`min(último dia do mês de referência, hoje)`**,
     uma vez por grupo `(mês de referência, moeda do cartão)`. Motivo: o mês de
     referência é a unidade que o sistema já usa para essa despesa; o fim do mês
     aproxima o fechamento da fatura; o teto em hoje impede cotação futura (mês
     de referência futuro usa a cotação mais recente até hoje, com `stale`
     quando antiga). Rejeitadas: data da compra (parcelas de meses atrás
     seriam cotadas em datas que a fatura não mostra), vencimento (futuro para
     fatura aberta) e dia 1 (ignora o movimento do mês).
   - **Projeção** (`monthlyCommitments` e `nextMonthInstallments` em
     `financialcontext/FinancialContextService.java:101-102`, usados pela análise
     de compra e pelos insights): sem data de lançamento; converte em **hoje**
     pelo `Clock`, pois não existe cotação futura.
   - **Fotografia** (saldo de conta, limite, dívida de cartão): hoje, pelo
     `Clock`.
   - **Item de lista e análise de compra:** hoje.
   - **Mês corrente em andamento:** os fluxos usam a data de cada lançamento e
     a de cartão usa hoje (o teto acima); o resto, hoje.
5. **Direção.** Procura nesta ordem, parando na primeira que existe, sempre pela
   regra 1:
   1. **Direta** `from→to`.
   2. **Inversa** `to→from`: converte `valor / taxa`, com a divisão a 10 casas
      (`MoneyRules.RATE_SCALE`, `common/money/MoneyRules.java:30`) e um único
      arredondamento final. Não se grava nem se usa `1/taxa` arredondada.
   3. **Cruzada pela moeda base** do usuário: `from→base` e `base→to`, cada perna
      resolvida pelas regras 5.1 e 5.2. O valor intermediário **não** é
      arredondado a centavos; só o resultado final é. A data de aplicação
      relatada é a **mais antiga** das duas pernas.
   Se direta e inversa existirem, vale a de maior `rate_date`; em empate, a
   direta.
   Não há cruzada por moeda que não seja a base: um grafo de moedas arbitrário
   daria caminhos diferentes para o mesmo par.
6. **Arredondamento.** `MoneyRules.normalize(valor, moedaDestino)`
   (`common/money/MoneyRules.java:49-51`): `HALF_UP` em `fractionDigits` do
   destino (JPY, 0; as demais, 2). O resultado de JPY é inteiro de ienes.
7. **Mesma moeda.** `from == to` devolve o próprio valor, sem taxa, e
   `appliedRates` fica vazio.
8. **Soma de fluxos.** Converte-se **cada grupo `(data, moeda)`**, arredonda-se
   o grupo e soma-se. Não se converte lançamento a lançamento (custo) nem a soma
   do mês numa taxa única (erro). A diferença para a soma lançamento a lançamento é
   de no máximo `0,5 × (nº de grupos)` unidades da menor casa, e é documentada em
   `docs/exchange-rates.md`.
9. **Ausência.** Sem cotação aplicável o resultado é `RATE_MISSING`; ver 5.3.
   Nunca 1:1, nunca a moeda base assumida, nunca zero.

### 5.3 Tipos compartilhados (Java e JSON)

```
ConversionResult (sealed)
  Converted(amount: BigDecimal, currency: CurrencyCode, rate: AppliedRate)
  RateMissing(from: CurrencyCode, to: CurrencyCode, asOf: LocalDate)

AppliedRate
  from, to: CurrencyCode
  direction: DIRECT | INVERSE | CROSS
  rate: BigDecimal            // taxa efetiva, 10 casas
  rateDate: LocalDate         // data da cotação usada (a mais antiga, se cruzada)
  ageDays: int                // asOf - rateDate
  stale: boolean              // ageDays > 7
  source: MANUAL | CSV_IMPORT | MIXED

ConvertedTotal                // novo bloco "converted" nos consumidores
  currency: CurrencyCode      // sempre a moeda base
  amount: BigDecimal | null   // total convertido; null se status = RATE_MISSING
  status: COMPLETE | PARTIAL | RATE_MISSING
  appliedRates: AppliedRate[] // ordenadas por (from, rateDate)
  missing: MissingRate[]      // {from, to, fromDate, toDate}, vazio se COMPLETE
```

- `COMPLETE`: todos os grupos convertidos (ou já na moeda base).
- `PARTIAL`: parte convertida; `amount` é o total **dos grupos convertidos**,
  sem se apresentar como total do conjunto. Consumidores que dependem de total
  completo (razões, `percentUsed`, regras de insight) tratam `PARTIAL` como
  indisponível, exatamente como hoje tratam `baseComplete = false`. É o mesmo
  desenho do `INCOMPLETE` do orçamento
  (`docs/multi-currency-core.md:172-183`).
- `RATE_MISSING`: nenhum grupo estrangeiro convertido; `amount` nulo.
- Compatibilidade de `CurrencyTotals`: **nenhum campo muda de significado**.
  `baseComplete` continua dizendo "tudo já estava em moeda base"; o consumidor
  novo lê `converted.status`. Os testes existentes de contrato dos DTOs
  permanecem verdes sem alteração (RF-09).
- JSON: `rate` e valores como string decimal (no padrão atual dos DTOs de
  dinheiro, que usam `BigDecimal`); datas ISO-8601.

### 5.4 API de cotações e erros (RFC 9457)

Todas as rotas sob `/api/exchange-rates`, autenticadas; mutações exigem CSRF.

| Rota | Efeito |
| --- | --- |
| `GET /api/exchange-rates?from&to&dateFrom&dateTo&page&size` | lista paginada do dono, mais recente primeiro (`common/web/PageResponse.java`) |
| `POST /api/exchange-rates` | cria `{from,to,rateDate,rate}`, `source = MANUAL` |
| `PUT /api/exchange-rates/{id}` | altera só `rate` (par e data são a identidade), com `version` |
| `DELETE /api/exchange-rates/{id}` | remove |
| `POST /api/exchange-rates/import/preview` | CSV `multipart`, devolve linhas válidas, inválidas (com motivo) e duplicadas, **sem gravar** |
| `POST /api/exchange-rates/import` | regrava o mesmo arquivo com `onDuplicate=SKIP|OVERWRITE`, grava e devolve contagens |
| `GET /api/exchange-rates/convert?from&to&amount&date` | 200 com `availability` `AVAILABLE` ou `RATE_MISSING`; mesma natureza da disponibilidade tipada da análise de compra (`purchaseanalysis/PurchaseAnalysisDtos.java:16-28`) |

Códigos de erro (todos `BusinessRuleException`, 422, campo `code`,
`common/web/GlobalExceptionHandler.java:38-44`), exceto o 404:

| `code` | Quando |
| --- | --- |
| `CURRENCY_UNSUPPORTED` | moeda fora do catálogo (já existente, `CurrencyCode.parse`, `common/money/CurrencyCode.java:72-81`) |
| `EXCHANGE_RATE_INVALID` | taxa `<= 0`, mais de 10 casas ou acima de `9999999999.9999999999` |
| `EXCHANGE_RATE_SAME_CURRENCY` | `from == to` |
| `EXCHANGE_RATE_FUTURE_DATE` | `rateDate` posterior a hoje pelo `Clock` |
| `EXCHANGE_RATE_DUPLICATE` | já existe o triplo `(from, to, rateDate)` do dono |
| `EXCHANGE_RATE_IMPORT_INVALID` | cabeçalho ausente ou fora do contrato, mais de 20.000 linhas, ou arquivo que não é UTF-8 |
| `EXCHANGE_RATE_FILE_TOO_LARGE` | mais de 2 MB, verificado pelo serviço antes de ler o arquivo, como `BusinessRuleException` 422 (molde de `statementimport/StatementImportService.java:99-101`). O limite do servlet continua 5 MB (`apps/api/src/main/resources/application.yml:18`); acima dele o manipulador existente responde 413 com seu código atual (`GlobalExceptionHandler.java:62-72`), sem alteração. |
| `REPORT_YEAR_INVALID` | ano fora de 2000..ano corrente |
| `EXPORT_DATASET_UNKNOWN` | nome de conjunto fora dos 6 |
| 404 `NotFoundException` | id de cotação inexistente **ou de outro dono**; indistinguíveis |

- **CSV de importação** (contrato próprio, não o de um provedor): cabeçalho
  `date,from,to,rate`; `date` em `YYYY-MM-DD`; `rate` com ponto decimal; moedas
  em código de 3 letras do catálogo. Linha inválida vira item de relatório, não
  derruba o arquivo; mensagem de erro **não ecoa** o conteúdo da célula além de
  um código de 3 letras maiúsculas (padrão de `docs/security.md:93-98`).
- O leitor de arquivos de referência de terceiros (por exemplo o CSV histórico
  do BCE, quotado a partir do euro, ou o CSV de PTAX do BCB) é um adaptador sobre
  o mesmo contrato interno, em tarefa posterior (FX-S12), com amostra sintética
  no teste. O formato exato de cada um será conferido contra o arquivo
  publicado na hora da tarefa; este doc não o fixa.

### 5.5 Relatório anual e exportação

`GET /api/reports/annual?year=YYYY` → `AnnualReportResponse`:

```
year, baseCurrency
months[12]:
  month (1..12)
  byCategory[]:  { categoryId, categoryName, type: INCOME|EXPENSE,
                   nativeByCurrency[]: { currency, amount },
                   converted: ConvertedTotal }
  totals:  { income: CurrencyTotals, expense: CurrencyTotals,
             converted: { income: ConvertedTotal, expense: ConvertedTotal, result: ConvertedTotal } }
yearTotals: mesma forma
```

- Conteúdo igual ao do painel: mesmos lançamentos e a mesma despesa reconhecida
  de cartão (`dashboard/DashboardService.java:260-285`); o relatório reaproveita
  a regra extraindo-a para um componente compartilhado em vez de duplicá-la
  (`dashboard/MonthlyFlowsReader.java`, criado em FX-S5 e consumido por FX-S9; ver seção 9).
- Quando uma célula tem `PARTIAL` ou `RATE_MISSING`, a tela mostra os nativos e
  a lista de pares sem cotação; o total anual convertido é `PARTIAL` e nunca
  esconde o buraco.
- **CSV do relatório**, colunas fixas: `year,month,category,type,currency,
  native_amount,base_currency,converted_amount,rate_dates,status`. `converted_amount`
  vazio quando `status != COMPLETE`. `rate_dates` lista as datas de cotação usadas,
  separadas por `;`, para o arquivo ser reprodutível sem acessar o razão.
- **Exportação de dados brutos**: `GET /api/exports/{dataset}.csv` para
  `transactions`, `accounts`, `categories`, `credit-cards`, `goals`, `wishlist`;
  `GET /api/exports/all.json` com os 6 conjuntos mais `exchangeRates` e
  `settings.baseCurrency`. CSV: UTF-8, vírgula, ponto decimal, `\n`, cabeçalho
  em inglês igual ao nome dos campos da API. Valor e moeda sempre em colunas
  adjacentes (`amount`, `currency`). Datas ISO-8601. Cabeçalhos de resposta:
  `Content-Disposition: attachment`, `Cache-Control: no-store`. Proteção de
  fórmula só em célula de texto (prefixo `'`); número, inclusive negativo, não
  é prefixado (RF-16).
- Transações: 1 consulta paginada por chave (`id > :last order by id limit 500`),
  escrita direto na resposta; segurança de memória constante por lote
  (RF-16).
- **Fora da exportação**: hash de senha, token de sessão, recibos de mutação
  offline, arquivos brutos de extrato e o conteúdo das notificações. O JSON
  declara `schemaVersion: 1`.
- Rotas de relatório e exportação são `GET` sem efeito colateral e só online: o
  Service Worker nunca cacheia API (`docs/security.md:132-140`).

## 6. Alternativas consideradas

| Opção | Por que não (ou quando voltaria) |
| --- | --- |
| Taxa única por par, sem data (valor "atual") | Reescreve o passado a cada ajuste e quebra relatório anual reprodutível. |
| Converter e gravar o valor convertido junto com cada lançamento | Duplica verdade, exige backfill de uma coluna em todas as tabelas e foge de "valores continuam na moeda original". Só voltaria se a performance de leitura medida pedisse cache, nunca como fonte. |
| Provedor de cotação por rede (rota c) | Dependência externa e fluxo novo de dado; ver D-01 e P-01. |
| Arquivo oficial enviado como único meio de entrada (só rota b) | Obriga o usuário a achar e baixar um arquivo para lançar 1 cotação; a rota (a) cobre o caso comum e a (b) cobre o volume. |
| Cruzada por qualquer moeda intermediária | Caminhos diferentes para o mesmo par; só pela moeda base. |
| Corte fixo de idade da cotação (por exemplo 7 dias) | Esconde valor sem aviso; preferido o aviso `stale`. |
| Converter lançamento a lançamento | 5.000 conversões por tela e arredondamento acumulado; o grupo `(data, moeda)` limita a 8 × dias. |
| Previsão consolidada com cotação de hoje projetada | Usaria taxa não observada para datas futuras, o que a regra "sem cotação futura" proíbe (D-09). |
| PDF do relatório anual | Exige biblioteca nova ou renderização de servidor sem requisito que a tela e o CSV não cubram; o navegador imprime a tela em PDF com folha de estilo de impressão. |
| Exportar um único CSV com tudo | Colunas de natureza diferente num arquivo só; 1 CSV por conjunto e 1 JSON completo cobrem os dois usos. |
| Cotação na fila offline | Exigiria estender o registro de mutações e o `RequestFingerprint` (`docs/multi-currency-core.md:189-208`) por ganho pequeno; cotação é entrada rara. |
| Trocar a moeda base com conversão | Fora desta etapa: a regra de bloqueio permanece (`settings/BaseCurrencyGuard.java:64-88`). |

## 7. Decisões

| ID | Decisão | Data | Fonte |
| --- | --- | --- | --- | --- |
| D-01 | **Q1 Fonte de cotação:** padrão sem rede, com 2 entradas: (a) cotação digitada por data e par, e (b) CSV genérico `date,from,to,rate` enviado pelo usuário e lido offline. Adaptadores de arquivos de terceiros (BCE, PTAX) vêm depois, sobre o mesmo contrato (FX-S12). Provedor de rede (c) **não** entra nesta etapa. | 2026-12-08 | `docs/multi-currency-core.md:216`; `docs/roadmap.md:300-303` |
| D-02 | **Q2 Data:** vale a cotação de maior `rate_date <= D`; nunca cotação futura; sem calendário de feriados. | 2026-12-08 | seção 5.2 itens 1 e 2 |
| D-03 | **Q2 Arredondamento:** casas do destino (JPY 0, demais 2), `HALF_UP`, 1 arredondamento final; divisão a 10 casas (`RATE_SCALE`). Fluxos: converte-se por grupo `(data, moeda)`. | 2026-12-08 | `common/money/MoneyRules.java:30-51` |
| D-04 | **Q2 Direção:** direta, depois inversa, depois cruzada **só pela moeda base**; empate de datas favorece a direta; o CSV de importação tem pré-visualização efêmera, sem tabela de lote. | 2026-12-08 | seção 5.2 item 5 |
| D-05 | **Q2 Ausência:** resultado tipado `RATE_MISSING`, nunca 1:1, nunca moeda base assumida, nunca zero; é dado de produto (200), não erro HTTP. | 2026-12-08 | `purchaseanalysis/PurchaseAnalysisDtos.java:16-28`; `docs/multi-currency-core.md:172-183` |
| D-06 | **Q3 Forma:** bloco aditivo `converted` ao lado de `CurrencyTotals`; nenhum campo existente muda de significado. A UI mostra o nativo como hoje e, abaixo, "convertido a <taxa> de <data>". | 2026-12-08 | `common/money/CurrencyTotals.java:40-60`; `AGENTS.md` ("o frontend não calcula regra financeira") |
| D-07 | **Q3 Consumidores que passam a converter:** painel, saldos de contas, orçamentos, insights e análise de compra. Metas, importação de extrato e notificações não mudam. | 2026-12-08 | tabela 9.1 |
| D-08 | O razão é por usuário, editável e removível; relatórios são calculados ao vivo sobre o razão, e o CSV do relatório carrega as datas de cotação usadas para ser reprodutível. Sem histórico de edições de cotação nesta etapa. | 2026-12-08 | seção 5.5 |
| D-09 | **Previsão** continua por moeda; não há previsão consolidada, porque exigiria cotação futura. | 2026-12-08 | `docs/multi-currency-core.md:147-152` |
| D-10 | **Q4 Formato do relatório anual:** tela e CSV; sem PDF (impressão do navegador cobre). | 2026-12-08 | seção 6 |
| D-11 | **Q4 Exportação:** CSV por conjunto (6) e JSON completo, só do dono, só online, `no-store`, com proteção contra injeção de fórmula em CSV. | 2026-12-08 | `docs/security.md:61-65`, `:132-140` |
| D-12 | Rotas de câmbio, relatório e exportação ficam fora da fila offline. | 2026-12-08 | `docs/multi-currency-core.md:189-208` |
| D-13 | Cotação não entra na lista de dados que bloqueiam a troca da moeda base. | 2026-12-08 | `settings/BaseCurrencyGuard.java:64-88` |
| D-14 | Docs de domínio (`docs/exchange-rates.md`, seções nos docs que mudam) ficam com cada fatia; `docs/testing.md` e `docs/roadmap.md` só mudam na tarefa de fechamento (FX-S13), para não criar ponto de colisão. Cada fatia lista, na descrição do PR, a linha de teste que o fechamento deve registrar. | 2026-12-08 | `AGENTS.md` ("Ao fechar uma fatia…"); divergência registrada aqui |
| D-15 | **Ordem dos adaptadores de arquivo (FX-S12):** PTAX do BCB primeiro, depois BCE, porque a moeda base padrão é BRL. Reordenar não bloqueia nenhuma outra fatia. | 2026-12-08 | `docs/multi-currency-core.md:46-53` |
| D-16 | **Q2 Data da despesa de cartão e da projeção:** cartão converte em `min(último dia do mês de referência, hoje)`; projeção, em hoje (seção 5.2, item 4). | 2026-12-08 | `creditcard/installment/CardInstallmentRepository.java:80-91`; `financialcontext/FinancialContextService.java:101-102` |

## 8. Pendências

Toda pergunta técnica está decidida na seção 7. Só o que é reservado ao mantenedor:

| Pergunta | Recomendação | Dono | Prazo |
| --- | --- | --- | --- |
| P-01 `[Daniel]` Aceitar um provedor de cotação **por rede** (rota c)? É dependência externa, fluxo novo de dado (pares consultados saem do servidor), possível chave de API e possível custo. | **Não adotar agora.** Melhor opção sem rede é D-01 (digitação + CSV). Se Daniel quiser a rota (c) depois, entra como tarefa separada com decisão sobre provedor, custo e política de privacidade. | Daniel | antes de qualquer tarefa de rede; nada nesta etapa depende dela |
| P-02 `[Daniel]` O arquivo exportado sai **sem cifra** no dispositivo do dono (dado financeiro em texto). Aceitar com aviso na tela, ou exigir senha para gerar? | Aceitar com aviso, por ser dado do próprio dono e baixado por ele; cifrar exigiria definir senha e formato novo. | Daniel (privacidade do dado que sai do servidor) | antes de FX-S10 ir a produção |

## 9. Tarefas

Legenda de risco: **R2** = migração ou escrita de dinheiro/dado que altera o que
o usuário lê como verdade; **R1** = leitura e cálculo sem escrita nova;
**R0** = doc ou UI sem regra. O comando de prova está em forma de CI (da raiz).

Comandos, da raiz, na forma do CI (`AGENTS.md`):
`API = apps/api/mvnw -f apps/api/pom.xml -B verify`
(com `-Dtest=<Classe>` para a prova focada) e
`WEB = npm --prefix apps/web run lint && … run typecheck && … run test && … run build && … run verify:pwa`.
Fatias com tela somam o E2E descrito em `docs/testing.md:264-330`, em Postgres
descartável (`AGENTS.md`, "E2E"), nunca no banco de desenvolvimento.

| ID | Tarefa (fatia vertical) | Bloqueada por | Escopo de escrita (disjunto) | Aceite e prova | Risco |
| --- | --- | --- | --- | --- | --- |
| FX-S1 | **Razão: migração e persistência.** `V18__exchange_rate_ledger.sql`, entidade, repositório, `docs/exchange-rates.md` (esqueleto). Sem endpoint. | nenhuma | `apps/api/src/main/resources/db/migration/V18__*`, `exchangerate/ExchangeRate.java`, `exchangerate/ExchangeRateRepository.java`, `docs/exchange-rates.md`, testes de `exchangerate/` | RF-02. `MigrationFromPopulatedV17Test` (a partir de V17 populado). Prova: `API -Dtest=MigrationFromPopulatedV17Test` | **R2** (migração) |
| FX-S2 | **Razão: API.** CRUD, importação de CSV com pré-visualização, erros 5.4, `ExchangeRateOwnershipTest`. | FX-S1 | `exchangerate/ExchangeRateService.java`, `ExchangeRateController.java`, `ExchangeRateDtos.java`, `ExchangeRateCsvImporter.java`, `common/csv/CsvReader.java`, testes de `exchangerate/` | RF-01, RF-02, RF-03. Prova: `API -Dtest="ExchangeRate*Test"` | **R2** (escrita que muda todo total lido) |
| FX-S3 | **Razão: tela "Câmbio".** Lista, formulário, importação com pré-visualização, rota `/exchange-rates`. | FX-S2 | `apps/web/src/features/exchange-rates/**`, `apps/web/src/App.tsx` (1 linha de rota), `apps/web/src/components/AppShell.tsx` (item de menu e conjunto de caminhos, `AppShell.tsx:37-47`, `:170`) | RF-17 (parte do razão); E2E `exchange-rates.spec.ts` + QA visual. Prova: `WEB` + `npm --prefix apps/web run e2e -- exchange-rates` | R0 |
| FX-S4 | **Conversor determinístico.** `CurrencyConverter`, `RateBook`, `ConversionResult`, `ConvertedTotal`, `GET /api/exchange-rates/convert`. | FX-S1 | `exchangerate/CurrencyConverter.java`, `RateBook.java`, `ConversionResult.java`, `ConvertedTotal.java`, `ExchangeRateConvertController.java`, testes | RF-04, RF-05, RF-06, RF-07, RF-08. Prova: `API -Dtest="CurrencyConverterTest,ExchangeRateConvertApiTest"` | R1 |
| FX-S5 | **Painel e saldos convertidos** + componentes web `CurrencyTotal`/`CurrencyStat` com "convertido a taxa X de D". Inclui a consulta por `(data, tipo, moeda)`. | FX-S4 | `dashboard/**`, `account/AccountService.java` e `AccountDtos.java` (somente o bloco `converted`), `transaction/TransactionRepository.java` (todas as consultas novas por data e por categoria, para S6 e S9 só lerem), `creditcard/installment/CardInstallmentRepository.java` e `creditcard/adjustment/InvoiceAdjustmentRepository.java` (consultas novas da seção 4), `apps/web/src/components/CurrencyTotal.tsx`, `CurrencyStat.tsx`, `features/dashboard/**` | RF-09, RF-17. Prova: `API -Dtest="DashboardConvertedApiTest"` + `WEB` + E2E `dashboard-converted.spec.ts` | R1 |
| FX-S6 | **Orçamentos convertidos.** Usa as consultas de S5 e a data de cartão da seção 5.2, item 4. | FX-S5 | `budget/**`, `apps/web/src/features/budgets/**` | RF-10. Prova: `API -Dtest="BudgetConvertedApiTest"` + `WEB` + E2E `budgets-converted.spec.ts` | R1 |
| FX-S7 | **Análise de compra convertida** (e o contexto financeiro que a alimenta). | FX-S5 | `purchaseanalysis/**`, `financialcontext/**`, `apps/web/src/features/wishlist/**` | RF-11. Prova: `API -Dtest="PurchaseAnalysisConvertedApiTest"` + `WEB` + E2E `purchase-analysis-converted.spec.ts` | R1 |
| FX-S8 | **Insights convertidos** (`aggregateCoverage` passa a considerar `converted.status`). | FX-S7 | `insight/**`, `apps/web/src/features/dashboard/InsightsPanel.tsx` | RF-12. Prova: `API -Dtest="InsightConvertedApiTest"` + `WEB` + E2E `insights-converted.spec.ts` | R1 |
| FX-S9 | **Relatório anual**: API, tela `/reports`, CSV (usa o `CsvWriter` de S10). | FX-S5, FX-S3, FX-S10 | `report/**`, `apps/web/src/features/reports/**`, `apps/web/src/App.tsx` (1 linha de rota), `apps/web/src/components/AppShell.tsx` (item de menu) | RF-13, RF-14, RF-17 (parte do relatório). Prova: `API -Dtest="AnnualReport*Test"` + `WEB` + E2E `annual-report.spec.ts` | R1 |
| FX-S10 | **Exportação de dados do dono** (6 CSV + JSON), `CsvWriter` com proteção de fórmula. **Independe de câmbio.** | nenhuma | `dataexport/**`, `common/csv/CsvWriter.java`, testes | RF-15, RF-16. Prova: `API -Dtest="DataExport*Test,CsvWriterTest,TransactionExportStreamingTest"` | R1 |
| FX-S11 | **Tela de exportação** em Configurações, com o aviso de P-02. | FX-S10 | `apps/web/src/features/settings/DataExport*.tsx`, `SettingsPage.tsx` | RF-15 (lado web). Prova: `WEB` + E2E `data-export.spec.ts` | R0 |
| FX-S12 | **Adaptadores de arquivo de referência** (PTAX, BCE) sobre o CSV interno, com amostras sintéticas. | FX-S2 | `exchangerate/importer/**`, testes | importa 1 arquivo sintético por adaptador com 100% das linhas esperadas; formato conferido contra o publicado. Prova: `API -Dtest="*ReferenceFileImporterTest"` | **R2** (escrita no razão) |
| FX-S13 | **Fechamento da etapa:** E2E multi-moeda ponta a ponta, QA visual (4 estados × 4 viewports × 2 temas), `docs/testing.md`, `docs/roadmap.md`, `docs/multi-currency-core.md` ("Limitações conhecidas"). | FX-S3, FX-S6, FX-S8, FX-S9, FX-S11 | `docs/testing.md`, `docs/roadmap.md`, `docs/multi-currency-core.md`, `apps/web/e2e/fx-closing*.spec.ts` | todas as RF; matriz visual inspecionada. Prova: `API` + `WEB` + `npm --prefix apps/web run e2e` completo | R0 |

**Dependência de ordem exigida:** razão (S1, S2) → conversor (S4) → analytics
(S5-S8) → relatórios (S9). A exportação de dados nativos (S10, S11) não depende
de câmbio e roda em paralelo com qualquer fatia de câmbio; a única ligação é S9
usar o `CsvWriter` de S10. S4 depende só de S1 (o conversor
é puro e usa um `RateBook` montado em teste), então corre em paralelo a S2 e S3.

**Fatias R2:** FX-S1 (migração V18), FX-S2 (escrita de cotações, que alteram
todo total lido) e FX-S12 (importação em lote no razão). Pedem revisão que
confira a migração a partir de banco populado, a posse (404 alheio) e a
ausência de qualquer caminho que grave valor convertido em tabela financeira.

**Pontos de colisão:** `apps/web/src/App.tsx` e
`apps/web/src/components/AppShell.tsx` são editados por S3 e por S9; por isso S9
é bloqueada por S3 e as duas edições nunca correm em paralelo. `docs/testing.md`
e `docs/roadmap.md` só mudam em S13 (D-14). `TransactionRepository.java`,
`CardInstallmentRepository.java`, `InvoiceAdjustmentRepository.java` e
`DashboardService.java` são alterados só por S5; S6 e S9 apenas os leem. O
componente de fluxo compartilhado nasce em S5 como
`dashboard/MonthlyFlowsReader.java` e S9 o consome. `features/dashboard/**` é
de S5 e, mais tarde, S8 altera `InsightsPanel.tsx` dentro dela (S8 vem depois de
S5 na cadeia S5 → S7 → S8). `common/csv/` tem 1 arquivo por fatia: `CsvReader.java`
em S2 e `CsvWriter.java` em S10.

### 9.1 Consumidores e o que muda em cada um

| Consumidor | Hoje (fonte) | Depois |
| --- | --- | --- |
| Painel: receitas, despesas, resultado, saldos | `CurrencyTotals`; razões nulas se `!baseComplete` (`dashboard/DashboardService.java:127-150`) | `converted` por total; `savingsRate` e `variation` calculadas pela API quando `COMPLETE` |
| Saldos de contas | `ofSnapshots`, por moeda (`account/AccountService.java:73-79`) | `converted` por fotografia na data de hoje |
| Orçamentos | `INCOMPLETE`, `remainingAmount` e `percentUsed` nulos (`budget/BudgetService.java:259-281`) | consumo convertido por `(data, moeda)`; `INCOMPLETE` só se algum grupo for `RATE_MISSING` |
| Insights | regras agregadas retidas (`insight/InsightService.java:144-152`, `:248`, `:289`, `:375`) | regras rodam com operandos `COMPLETE`; retidas com `PARTIAL`/`RATE_MISSING` |
| Análise de compra | `EXCHANGE_RATE_REQUIRED` (`purchaseanalysis/PurchaseAnalysisService.java:148-180`) | disponível com cotação de hoje; texto cita taxa e data; sem cotação, igual a hoje |
| Despesa de cartão (parcelas e ajustes) em painel, orçamentos e relatório | somada por mês de referência e moeda do cartão (`CardInstallmentRepository.java:80-91`) | `converted` por grupo `(mês de referência, moeda)`, na data `min(fim do mês, hoje)` |
| Previsão | por moeda (`docs/multi-currency-core.md:147-152`) | **não muda** (D-09) |
| Metas, importação de extrato, notificações | moeda nativa por recurso | **não mudam** |

## 10. Escada de testes

O que o projeto já tem (`docs/testing.md:3-10`, `:264-330`):

| Degrau | Existe | Lacuna para esta etapa |
| --- | --- | --- |
| Lint e typecheck do web | `oxlint`, `tsc -b` (`apps/web/package.json`) | nenhuma |
| Unidade do backend | JUnit puro (`CurrencyCodeTest`, `CurrencyTotalsTest`) | `CurrencyConverterTest` e `CsvWriterTest`: os casos numéricos de RF-04 a RF-07 e RF-16 |
| Integração do backend | MockMvc + Testcontainers (PostgreSQL real), `AbstractIntegrationTest` | testes de API e de posse das rotas novas; datas relativas ao `Clock` (`AGENTS.md`), nunca ao calendário, pois o CI roda em UTC |
| Migração a partir de banco populado | 1 teste por migração, de V5 a V16 (`MigrationFromPopulatedV16Test`, entre outros) | `MigrationFromPopulatedV17Test` para a V18 |
| Unidade do web | Vitest + Testing Library (`currency-presentation.test.tsx`) | 3 estados de `CurrencyTotal` e `CurrencyStat` com `converted` |
| E2E | Playwright em Postgres descartável, ~35 specs em `apps/web/e2e` | 1 jornada por consumidor (S3, S5, S6, S7, S8, S9, S11) e o fechamento (S13) |
| QA visual | `VISUAL_QA=1`, capturas em `qa-screenshots/` (não versionado) | matriz visual das telas novas (Câmbio, Relatório anual, Exportação) e dos 3 estados de total convertido |
| Revisão independente | revisão de código por pull request; avaliação visual por página | revisão de R2 (S1, S2, S12) com atenção a posse e a migração |

Regras de teste que valem para todas as fatias:

- Testes de comportamento, não de snapshot; E2E com localizadores acessíveis
  (roles e labels), dados criados pela API pública e fixtures sintéticas
  (`AGENTS.md`).
- Nenhum dado financeiro real em fixture (repositório público).
- Datas relativas ao `Clock` injetado.
- E2E só em Postgres descartável `finora-e2e-<id>`; nunca no banco de
  desenvolvimento da porta 5433.
- O aceite usa a forma do CI: `mvnw verify` e `verify:pwa`, não só
  `scripts/verify.ps1` (`AGENTS.md`).
