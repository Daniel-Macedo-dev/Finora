# Totais convertidos

Como o Finora apresenta valores em outra moeda já convertidos para a moeda base
do usuário. O desenho completo está em
`docs/design/2026-12-08-cambio-e-relatorios.md` (seções 5.2 e 5.3); este
documento descreve o que cada consumidor faz com ele.

Regras que valem para todos:

- Nada convertido é gravado. A conversão é feita na leitura, com as cotações do
  próprio usuário (`ExchangeRate`), e só existe na resposta.
- `converted` é sempre um `ConvertedTotal` e mora dentro do `CurrencyTotals` do
  campo que ele converte. `amount` só é não nulo com status `COMPLETE`; `PARTIAL`
  e `RATE_MISSING` nunca apresentam um subconjunto convertido como total.
- Cada grupo `(data de conversão, categoria, moeda)` é convertido sozinho,
  arredondado uma vez e só então somado (design 5.2, item 8). A diferença para
  somar lançamento a lançamento é de no máximo meia unidade da menor casa por
  grupo.
- A cotação usada é a de maior `rate_date <= data de conversão`. Uma cotação
  posterior à data nunca serve, mesmo sendo a única.
- Idade da cotação (`data de conversão − rate_date`): mais de
  `STALE_WARN_DAYS` (7) marca `stale`; mais de `STALE_WITHHOLD_DAYS` (30) marca
  `actionableBlocked`. Os valores continuam visíveis; só o veredito é retido
  (`exchangerate/RatePolicy.java`).
- O web não calcula regra financeira: exibe o que a API devolveu. `converted` é
  opcional nos tipos do web, porque um cofre offline gravado antes do câmbio não
  tem a chave; nesse caso a tela mostra só o valor nativo.

> Os insights convertidos são da FX-S8, na seção "Insights" no fim deste doc.

## Painel e saldos de contas

Fatia FX-S5.

Este doc descreve a fatia FX-S5 do desenho
[`docs/design/2026-12-08-cambio-e-relatorios.md`](design/2026-12-08-cambio-e-relatorios.md)
(seções 3, 4, 5.2, 5.3, 5.5 e 9). O conversor, o `RateBook` e os tipos
`ConvertedTotal`, `AppliedRate` e `MissingRate` estão em
`docs/exchange-rate-conversion.md`; aqui está o que **usa** o conversor para
preencher o campo `converted` de cada `CurrencyTotals` do dashboard e da visão
geral de contas, e como a tela mostra o resultado.

A conversão é um cálculo de leitura. **Nada convertido é gravado**: as quantias
seguem na moeda em que nasceram e o `converted` é recalculado a cada resposta.

### O que passa a vir convertido

Dez campos do dashboard e dois da visão geral de contas.

| Campo | Data da conversão |
| --- | --- |
| `accountBalances` | hoje (relógio injetado) |
| `income`, `expense`, `previousMonthExpense` | o dia de cada transação |
| `monthResult` | receitas convertidas menos despesas convertidas |
| `upcomingExpenseTotals`, `upcomingIncomeTotals` | hoje |
| `cards.outstanding`, `cards.availableLimit` | hoje |
| `cards.monthCardExpense` | último dia do mês da fatura, limitado a hoje |
| `GET /api/accounts/overview`: `totals`, `archivedTotals` | hoje |

"Hoje" é `LocalDate.now(clock)`: `DashboardController` e `AccountService` recebem o
`Clock` por injeção (o controle antigo usava o relógio do sistema). Testes usam
datas relativas ao relógio.

`savingsRate` e `expenseVariationPercent` passam a sair dos valores **convertidos**,
e só quando os dois operandos estão `COMPLETE` e o denominador é maior que zero.
Em qualquer outro caso continuam `null`, como antes. A taxa de poupança é
(receitas − despesas) ÷ receitas, em porcentagem com uma casa.

### Regras

1. **Um agrupamento por `(data, moeda)`.** As quantias do mesmo dia e da mesma
   moeda se somam na moeda nativa e o grupo é convertido **uma vez**. Somar
   convertidos arredondados um a um acumularia erro.
2. **Moeda base não pede cotação.** O grupo na moeda base entra como está. Um grupo
   cuja soma é exatamente zero também não pede cotação (zero é zero em qualquer
   moeda), como em `CurrencyTotals.ofSnapshots`.
3. **Falta de cotação nunca vira número.** Se algum grupo não tem cotação, o
   `converted` sai `RATE_MISSING` (nenhum grupo convertido) ou `PARTIAL` (alguns),
   com `amount = null` e a lista `missing`. O que foi convertido fica em
   `appliedRates`, mas **nunca** como total.
4. **`appliedRates` sem repetição.** Uma cotação usada por vários dias aparece uma
   vez por `(from, to, rateDate)`. Quando duas leituras do mesmo par diferem em
   idade, vale a mais velha, para a marca de cotação defasada (`stale`) não sumir.
5. **Resultado do mês (no dashboard e em cada mês do relatório anual; só os agregados do relatório, categorias e `yearTotals`, usam o pior `status` das partes).** `monthResult.converted` = receitas − despesas convertidas,
   e o valor só existe se ambos são `COMPLETE`. Quando falta um dos lados, o status
   **não** é o "pior dos dois": é derivado da união do que se sabe e do que falta,
   como em todo `ConvertedTotal` (`ConvertedTotal.of`). `PARTIAL` se alguma cotação
   foi aplicada em qualquer dos lados, `RATE_MISSING` se nenhuma foi, e `appliedRates`
   e `missing` são a união dos dois. "O pior dos dois" só dava o mesmo resultado
   quando um lado não tinha cotação alguma; com receita em USD (com cotação) e
   despesa em EUR (sem), ele escolhia `RATE_MISSING` e carregava a cotação do
   USD, que o tipo recusa (e o dashboard respondia 500). Vale para qualquer
   combinação (`COMPLETE` × `RATE_MISSING`, `PARTIAL` × `RATE_MISSING`, nas duas
   ordens): `TotalsConverterTest` e `DashboardConvertedApiTest` cobrem todas.
   Taxa de poupança e variação não combinam status: leem só `amount`, que é nulo
   fora de `COMPLETE`.
   **Arredondamento.** Cada grupo já sai arredondado nas casas da moeda base, então a
   soma só ajusta a escala (`setScale(casas, HALF_UP)`), como nos orçamentos. Não se
   aplica `MoneyRules.normalize` depois da conversão: em base JPY ele mostraria
   `2833.00` no lugar de `2833`.
6. **Quem só tem a moeda base** recebe `converted` `COMPLETE`, com `appliedRates`
   vazio. A tela não escreve nota de conversão nesse caso.
7. **Fluxo de cartão.** A despesa de cartão é a das parcelas ativas mais os
   ajustes líquidos da fatura do mês. Pagamentos de fatura continuam fora (contá-los
   reconheceria o mesmo gasto duas vezes).
8. **Janela de cotações.** O dashboard carrega as cotações de uma vez, da data mais
   cedo que ele converte até o fim do mês. A abertura é `min(primeiro dia do mês
   anterior, hoje)`: para um mês mais de um à frente, o cartão converte em hoje
   (que fica antes do mês anterior), e uma cotação posterior a hoje mas anterior
   ao mês anterior não pode esconder a que vale hoje.
9. **Limite de 30 dias (RF-18).** Cotação com 30 dias é `stale` e **não** bloqueia a
   ação (`actionableBlocked = false`); com 31, bloqueia. O valor convertido continua
   visível nos dois casos.

### Peças no backend

| Peça | Onde | O que faz |
| --- | --- | --- |
| `MonthlyFlowsReader` | `dashboard/` | Lê receita, despesa e despesa de cartão de uma janela de meses, **com a data de cada lançamento**. Duas vistas: por moeda (`read`) e por categoria e moeda (`readByCategory`). É a leitura que o relatório anual vai reutilizar. |
| `TotalsConverter` | `dashboard/` | `bookAsOf` e `bookForPeriod` carregam o `RateBook` com uma consulta (e nenhuma, se só a moeda base aparece). `ofSnapshot`, `ofDated` e `difference` produzem o `ConvertedTotal`. |
| `DatedAmount` | `dashboard/` | `(date, currency, amount)`: a entrada do conversor. |

As consultas novas são agrupadas por data no banco, com `LEFT JOIN` na categoria
onde ela é opcional. Um ajuste de fatura (estorno ou crédito) pode não ter
categoria, e um `JOIN` comum o derrubaria da soma: com `LEFT JOIN`, a soma por
categoria fecha com o total do mês. Cobre isso `MonthlyFlowsReaderTest`.

- `TransactionRepository.sumGroupedByDateTypeAndCurrency` e
  `sumGroupedByDateTypeCategoryAndCurrency`.
- `CardInstallmentRepository.sumActiveGroupedByMonthCategoryAndCurrency`.
- `InvoiceAdjustmentRepository.sumActiveNetGroupedByMonthCategoryAndCurrency`.

`TotalsConverter` e `DatedAmount` ficam em `dashboard/` por causa do escopo desta
fatia; `AccountService` importa de lá. Podem ir para `exchangerate/` quando outro
domínio os usar.

### Na tela

`CurrencyStat` e `CurrencyTotal` mostram cada estado do `converted`. Todo texto é
pt-BR.

| `converted` | O que aparece |
| --- | --- |
| ausente ou `null` | A apresentação nativa de sempre, com "exige cotações, que ainda não existem no Finora". É o caso de um payload guardado no cofre offline antes do câmbio (RF-17). |
| base completa (`baseComplete`) | Um número na moeda base, sem nota. |
| `COMPLETE` | O valor convertido e, por par, "USD para BRL: convertido à taxa 5,20 de 08/12/2026". Cotação defasada acrescenta "Cotação defasada, com N dias." Sem `appliedRates`, nenhuma nota. |
| `PARTIAL` ou `RATE_MISSING` | Os valores nativos (por moeda, ou o único valor estrangeiro com "Valor em USD, não em BRL"), a nota "falta cotação de USD para BRL de 03/11/2026 a 20/11/2026" e o link "Cadastrar cotações" para `/exchange-rates`. A nota e o link ficam num mesmo bloco (`.currency-missing`), um sob o outro, e o link usa a tipografia de rótulo, não a do número. O nome acessível do link cita o par: "Cadastrar cotações de USD para BRL". |

No dashboard:

- **Extrato.** O saldo em destaque é o da moeda base; as outras moedas ficam ao
  lado, cada uma no seu valor. Sem conta na moeda base, o destaque é o de outra
  moeda. Com conversão completa, o total somado vem junto, com a cotação; sem
  ela, a nota diz qual cotação falta, com o link para informar.
- **Resumo do mês.** Na moeda base, a frase e a tabela usam o valor convertido;
  sem cotação, dizem isso no lugar do número. O seletor de moeda mostra cada uma
  das outras no seu próprio valor. As cotações usadas, a taxa de poupança e a
  variação ficam em "Notas de conversão e comparação"; a variação e o quanto foi
  guardado também acompanham a frase.

Em `/accounts`, as regiões "Saldo das contas ativas" e "Saldo das contas
arquivadas" agrupam as contas por moeda, com o subtotal de `byCurrency` no
título de cada grupo, e cada região mostra o próprio estado depois dos grupos.
Com saldo em moeda estrangeira (uma ou várias) e conversão completa, o total
estimado e as cotações usadas, uma vez. Sem conversão completa, o aviso de
cotação que falta; quando a moeda é uma só e estrangeira, ele vem depois do aviso
de que o valor não está na moeda base. Só com a moeda base não há linha de
estimativa: o total aparece uma vez, no grupo.

O frontend não calcula nada financeiro: exibe `converted.amount`, as cotações e
as lacunas que o API devolveu. `lib/money.ts` guarda os tipos
(`converted?: ConvertedTotal | null`).

### Testes

- API: `TotalsConverterTest` (a diferença de dois totais, as duas ordens de cada
  par de status), `DashboardConvertedApiTest` (os dez campos, `PARTIAL`,
  `RATE_MISSING`, resultado do mês com um lado sem cotação, base JPY sem `.00`,
  mês futuro, compromissos, 30 dias, data de cada lançamento, cotação defasada,
  posse, nada gravado),
  `MonthlyFlowsReaderTest` (as duas vistas fecham, o ajuste sem categoria, a data
  âncora do cartão, outro dono) e `DashboardControllerClockTest` (o "hoje" vem do
  `Clock`).
- Web (Vitest): `features/dashboard/converted-totals.test.tsx` (os estados de
  `CurrencyStat`, `CurrencyTotal`, o hero e as notas do dashboard) e
  `features/accounts/accounts-converted.test.tsx` (os dois painéis de contas).
- E2E: `apps/web/e2e/dashboard-converted.spec.ts`. Sem cotação, o saldo fica por
  moeda com o link; o link leva a Câmbio; depois de registrar a cotação pela API
  pública, contas e dashboard mostram o convertido e a taxa; um usuário só com
  reais não vê nota de conversão.

### Fora desta fatia

Orçamentos e o status `RATE_STALE` (a contagem `BudgetOverview.staleCount` do
dashboard vem de `budgetSummary.staleCount()`, da FX-S6), insights convertidos e o
relatório anual são cartões próprios.

Acompanhamento, não feito aqui: `TransactionRepository` tem hoje duas consultas
parecidas, a `sumGroupedByDateTypeCategoryAndCurrency` desta fatia (FX-S5, usada
pelo `MonthlyFlowsReader`) e a `sumExpensesGroupedByDateCategoryAndCurrency` da
FX-S6 (usada pelo orçamento). Elas leem a mesma tabela por data, categoria e moeda;
convém unificá-las numa só quando um dos dois leitores for mexido de novo.

## Orçamentos

Fatia FX-S6. Código: `budget/BudgetService.java`, `budget/BudgetDtos.java`,
`features/budgets/BudgetsPage.tsx`.

### O que muda no orçamento

Um orçamento continua sendo sempre na moeda base do usuário. O gasto da categoria
em outra moeda deixa de tornar o orçamento `INCOMPLETE` por definição: ele é
convertido, desde que haja cotação para cada dia de gasto.

| Situação | `status` | `consumedAmount` | `remainingAmount` e `percentUsed` |
| --- | --- | --- | --- |
| Só moeda base | `HEALTHY`, `WARNING` ou `EXCEEDED` | gasto em moeda base | preenchidos |
| Gasto estrangeiro, cotação em todos os grupos, nenhuma com mais de 30 dias | `HEALTHY`, `WARNING` ou `EXCEEDED` | base + convertido | preenchidos |
| Gasto estrangeiro, cotação em todos os grupos, alguma com mais de 30 dias | `RATE_STALE` | base + convertido | preenchidos (valores visíveis) |
| Algum grupo sem cotação | `INCOMPLETE` | só a parte já em moeda base (piso) | nulos |

`INCOMPLETE` vence `RATE_STALE`: com uma cotação faltando não há total para
chamar de antigo. `RATE_STALE` nunca vira `HEALTHY`, `WARNING` nem `EXCEEDED`: o
orçamento tem todos os números, mas o veredito sobre eles é retido.

### Datas de conversão

| Origem do gasto | Data usada na cotação |
| --- | --- |
| Lançamento (despesa de conta) | a própria data do lançamento (`occurredOn`) |
| Parcela de cartão e ajuste de fatura | `min(último dia do mês de referência, hoje)`, pelo `Clock`; uma vez por grupo `(categoria, moeda do cartão)` |

O teto em hoje impede cotação futura: um mês de referência futuro usa a cotação
mais recente até hoje. Grupos na moeda base não precisam de cotação.

As cotações do mês são lidas de uma vez (`RateBookLoader.loadWindow`), e o gasto
por dia vem de uma consulta agrupada nova,
`TransactionRepository.sumExpensesGroupedByDateCategoryAndCurrency`. Um mês só em
moeda base não consulta o razão de câmbio.

### O que a resposta traz

- `BudgetResponse.consumedTotals` e `BudgetSummaryResponse.consumedTotals`
  carregam `converted` (um `ConvertedTotal` na moeda base) quando houve gasto
  estrangeiro; sem gasto estrangeiro, `converted` é `null` (nada foi convertido).
  `consumedTotals.byCurrency` segue com o gasto nativo de cada moeda.
- `converted.appliedRates` lista as cotações usadas, com `rate`, `rateDate`,
  `ageDays`, `stale` e `actionableBlocked`. Com status `PARTIAL`,
  `converted.missing` lista o par e as datas sem cotação.
- O resumo do mês soma o consumo de todas as categorias do mês nesse
  `converted`, tenham elas orçamento ou não.

### `staleCount` e a regra de `complete`

`BudgetSummaryResponse` e `DashboardDtos.BudgetOverview` ganham `staleCount`: o
número de orçamentos `RATE_STALE`.

- `complete = incompleteCount == 0 && staleCount == 0`. Só um resumo completo
  devolve `totalRemaining` e `percentUsed`; com um orçamento `RATE_STALE` os dois
  saem nulos, como já saíam com um `INCOMPLETE`.
- `exceededCount` e `warningCount` não contam orçamentos `RATE_STALE`: um
  orçamento sem veredito não é estourado nem está perto do limite.
- `totalConsumed` continua somando o `consumedAmount` de todos os orçamentos.

### Onde o `RATE_STALE` aparece

- **Tela de orçamentos:** selo "Cotação antiga" e o texto "Cotação de <data>, <N>
  dias: atualize o câmbio para ver o status do orçamento." O consumo, o restante
  e a marca na régua seguem visíveis, com a frase "Convertido a <taxa> de
  <data>". A linha "Total" explica por que o restante do mês está indisponível.
- **Painel:** o selo "Tudo sob controle" só aparece com `exceededCount`,
  `warningCount`, `incompleteCount` e `staleCount` todos iguais a 0. Com
  `staleCount > 0` aparece o selo "Cotação antiga". Um `staleCount` ausente (painel
  em cache de antes do câmbio) conta como desconhecido: não mostra o selo verde,
  nem quebra a tela.
- **Insights:** `InsightService.budgetAlerts` trata `RATE_STALE` como
  `INCOMPLETE`: retém `BUDGET_STATUS` em `aggregateCoverage` e não emite alerta
  de orçamento estourado nem perto do limite. A retenção não aponta moeda: a
  cotação existe, só é antiga. Para um orçamento `INCOMPLETE`, as moedas citadas
  em `aggregateCoverage.missingCurrencies` vêm de `converted.missing[].from`,
  nunca de `unconvertedCurrencies` (que lista também as moedas já convertidas).
- **Arredondamento e cotações listadas:** o total convertido usa as casas da
  moeda base (JPY: 0) e não é normalizado de novo para 2 casas. Uma cotação
  usada em vários dias aparece uma vez em `appliedRates`, com a maior idade.
- **Escala da resposta:** nas respostas de orçamento (limite, consumido e restante,
  totais do resumo e as quantias de `consumedTotals`) e de análise de compra
  (`monthlyBurden` na moeda do item, `availableLimit` na do cartão), cada quantia
  sai com as casas da sua moeda (JPY: 0, BRL: 2); o armazenamento não muda.

### Testes

- API: `BudgetConvertedApiTest` (RF-10 em 3 casos; limites de 7, 8, 30 e 31 dias;
  `staleCount`; parcela de cartão; isolamento entre usuários).
- Web: `features/budgets/budgets-converted.test.tsx` e
  `features/budgets/dashboard-stale-seal.test.tsx`.
- E2E: `apps/web/e2e/budgets-converted.spec.ts`, incluindo o painel com um
  orçamento `RATE_STALE` sem o selo verde.

## Insights

Fatia FX-S8 (RF-12 e RF-18). Código: `insight/InsightService.java`,
`insight/InsightDtos.java`, `features/dashboard/InsightsPanel.tsx`. O
comportamento regra a regra está em [insights.md](insights.md); aqui está o que
usa do conversor.

- As regras agregadas leem `FinancialContextService.buildConverted` e, para as
  despesas do mês, `TotalsConverter.ofDated` sobre **uma** consulta agrupada por
  `(data, tipo, categoria, moeda)`. Não há cópia privada de `keepOldest` nem de
  arredondamento: as cotações listadas vêm de `AppliedRates` e o valor do insight
  de `ConvertedAmounts.round` (JPY: 0 casas).
- Um operando estrangeiro só vale por um `converted` `COMPLETE` sem
  `actionableBlocked`. `PARTIAL` retém a regra e nomeia a moeda sem cotação
  (`missingCurrencies`); cotação com mais de 30 dias retém a regra e a lista em
  `staleRules`, sem moeda. Cotação só `stale` (8 a 30 dias) gera o insight e o
  texto a cita ("taxa X de DD/MM/AAAA").
- Meta e item de desejo em outra moeda são convertidos na data de hoje, pelo
  `Clock` injetado em `InsightController` e `GoalService`.
- **Histórico (média de receita, despesa e sobra).** `buildConverted` converte a
  janela de 3 meses sempre que **qualquer** operando do histórico é estrangeiro,
  receita ou despesa (`anyHistory` e `!baseComplete` de um dos dois lados). Quem
  tem receita só em reais e despesa em dólar também recebe `averageSurplus.converted`;
  quem tem tudo na base segue sem `converted`. Receita e despesa vêm do
  `MonthlyFlowsReader`, o leitor do dashboard: a despesa inclui as parcelas e os
  ajustes de cartão, convertidos no último dia do mês da fatura, e nunca o
  pagamento da fatura. Um
  histórico estrangeiro que soma zero (receita e despesa iguais na mesma moeda,
  sem histórico na base) é uma sobra convertida de zero, não uma ausência: a meta
  que exige aporte positivo sai como `GOAL_OFF_PACE`, seja ela na base ou em outra
  moeda. Um operando usável sem valor (média nula de um histórico que soma zero) também vale
  zero em `goalPace`, nunca um retorno silencioso. Só a ausência real de histórico
  (`anyHistory == false`) é silêncio comum.
- `budgetAlerts` retém `RATE_STALE` como `BUDGET_STATUS` e o lista também em
  `staleRules`, salvo quando outro orçamento do mês é `INCOMPLETE` (a cotação que
  falta vence).
- Contrato: `aggregateCoverage.staleRules` é aditivo. O web o trata como lista
  vazia quando falta e mostra "Cotação com mais de 30 dias: …" com link para Câmbio.

### Testes

- API: `InsightConvertedApiTest` (RF-12 completo, parcial e sem cotação; limites de
  7, 8, 30 e 31 dias; meta e item em dólar; JPY; isolamento entre usuários),
  `InsightControllerClockTest` e `GoalServiceClockTest`. Os testes existentes
  de `insight/` seguem verdes.
- Web: `features/dashboard/insights-coverage.test.tsx`.
- E2E: `apps/web/e2e/insights-converted.spec.ts`.
