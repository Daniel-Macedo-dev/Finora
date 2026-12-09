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

> As seções do painel, dos saldos de conta e dos componentes `CurrencyTotal` e
> `CurrencyStat` pertencem à fatia FX-S5 e entram neste arquivo com ela. A seção
> de insights é da FX-S8.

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
  e a barra seguem visíveis, com a frase "Convertido a <taxa> de <data>". O
  resumo explica por que "Restante" está indisponível.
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

### Testes

- API: `BudgetConvertedApiTest` (RF-10 em 3 casos; limites de 7, 8, 30 e 31 dias;
  `staleCount`; parcela de cartão; isolamento entre usuários).
- Web: `features/budgets/budgets-converted.test.tsx` e
  `features/budgets/dashboard-stale-seal.test.tsx`.
- E2E: `apps/web/e2e/budgets-converted.spec.ts`, incluindo o painel com um
  orçamento `RATE_STALE` sem o selo verde.
