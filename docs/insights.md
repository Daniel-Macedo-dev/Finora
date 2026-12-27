# Insights

`GET /api/insights?month=YYYY-MM` devolve as observações determinísticas do mês.
Toda regra só dispara quando os dados que a justificam existem — e, desde o
multi-moeda, só quando esses dados são **comparáveis entre si**: já estão na moeda
base ou foram convertidos por cotações do próprio usuário (RF-12), e nenhuma
cotação usada passou do limite de 30 dias (RF-18).

## Duas famílias de regra

Elas falham de maneiras diferentes, e confundir isso é o erro que este documento
existe para evitar.

**Nativas do recurso.** Todos os operandos pertencem a um cartão e compartilham a
moeda dele, então a conclusão é verdadeira independentemente do resto do razão.
Nunca são suprimidas e são enunciadas na moeda do próprio cartão.

| Regra | Valor | Moeda |
| --- | --- | --- |
| `INVOICE_OVERDUE` | saldo em aberto da fatura | moeda do cartão |
| `INVOICE_DUE_SOON` | saldo em aberto da fatura | moeda do cartão |
| `CARD_UTILIZATION_HIGH` | limite disponível | moeda do cartão |

A porcentagem de utilização é adimensional: é a razão entre dois valores do mesmo
cartão, então continua válida em qualquer moeda.

**Agregadas em moeda base.** Comparam ou dividem valores vindos de todo o razão,
então só significam alguma coisa quando esses valores estão na moeda base: ou já
estavam, ou foram convertidos (ver "Operandos" abaixo).

| Regra | Operandos lidos na moeda base | Valor | Moeda |
| --- | --- | --- | --- |
| `EXPENSE_INCREASE` | despesas do mês **e** do mês anterior | diferença | base |
| `CATEGORY_DOMINANT` | despesas do mês (e cada categoria) | valor da categoria | base |
| `BUDGET_EXCEEDED` | o próprio orçamento (status ≠ `INCOMPLETE` e ≠ `RATE_STALE`) | excedente | base |
| `BUDGET_NEAR_LIMIT` | o próprio orçamento | restante | base |
| `COMMITMENT_SHARE_HIGH` | renda média **e** compromissos | compromissos | base |
| `CARD_INSTALLMENT_BURDEN_HIGH` | renda média **e** parcelas do próximo mês | parcelas | base |
| `GOAL_OFF_PACE` | sobra média **e** aporte sugerido da meta | aporte sugerido, convertido | base |
| `WISHLIST_AFFORDABLE` | caixa disponível, lançamentos dos próximos 30 dias **e** custo do item | opção à vista mais barata, convertida | base |

Uma regra agregada que não consegue ler um operando na moeda base nunca é
aproximada. Uma despesa em dólares e outra em reais, sem cotação, não produzem
uma porcentagem de crescimento aproximada — produzem um número sem significado,
que apareceria como manchete.

## Operandos: base, convertido ou retido

Cada valor que uma regra agregada usa é um operando (`InsightService.Operand`),
lido assim:

1. **Já na moeda base** (`baseComplete`): usado como está.
2. **Com moeda estrangeira**: usado só pelo `converted` do contexto, e só quando
   ele é `COMPLETE` e nenhuma cotação aplicada tem `actionableBlocked`. Um total
   `PARTIAL` nunca representa o todo.
3. **Caso contrário, a regra é retida**, por um de dois motivos que a cobertura
   separa:

| Motivo | Quando | Cobertura |
| --- | --- | --- |
| Cotação **faltando** | `converted` ausente ou `PARTIAL` | a regra em `unavailableRules`; só as moedas sem cotação em `missingCurrencies` |
| Cotação **antiga demais** | todas existem, alguma com mais de 30 dias (`RatePolicy.STALE_WITHHOLD_DAYS`) | a regra em `unavailableRules` **e** em `staleRules`; nenhuma moeda em `missingCurrencies` |

Cotação faltando vence cotação antiga: se uma regra tem um operando de cada tipo,
ela entra só como "faltando", porque uma cotação nova no par antigo não a
liberaria. Por isso `staleRules` lista apenas regras que **uma cotação atualizada
sozinha** libera.

Uma cotação só **defasada** (de 8 a 30 dias, `stale`) não retém nada: o insight
sai e o texto assume a defasagem ("Cotação defasada usada na conversão: USD para
BRL, taxa 5,20 de 08/12/2026"). Uma meta ou item convertido diretamente sempre
cita "à taxa X de DD/MM/AAAA" na própria frase.

### Despesas do mês

São as mesmas despesas que o dashboard mostra, lidas pelo mesmo
`MonthlyFlowsReader`: lançamentos de despesa financeiramente ativos, parcelas de
cartão ativas e o líquido dos ajustes de fatura, cada um no mês de referência da
fatura. O pagamento da fatura nunca é despesa: contá-lo reconheceria o mesmo
gasto duas vezes.

Cada grupo `(data, moeda)` é convertido na própria data, arredondado uma vez e só
então somado (`TotalsConverter.ofDated`). A data é o dia do lançamento e, para o
cartão, o último dia do mês da fatura, limitado a hoje. Assim o total do mês é
igual ao do dashboard, inclusive no arredondamento. O valor do insight usa as
casas da moeda base (`ConvertedAmounts.round`): em JPY, zero.

`CATEGORY_DOMINANT` afirma que uma categoria concentra os gastos **do mês**.
O denominador é o mês inteiro na moeda base, então a fatia nunca é inflada por um
denominador só em reais: ou o mês todo é lido, ou a regra é retida. Despesa sem
categoria (um crédito de fatura pode não ter) entra no total do mês, mas nunca é
candidata. Como um crédito reduz o total, a maior categoria pode passar do líquido
do mês: a fatia é limitada a 100%, e o valor do insight continua sendo o da
categoria. Com total zero ou negativo, a regra fica em silêncio.
O total de cada categoria comparada é um operando próprio, pelas mesmas regras:
mesmo que o total do mês não use cotação (compra e estorno da mesma data e moeda
se anulam), uma categoria sem cotação, ou com uma de mais de 30 dias, retém a
regra, e a nota de cotação defasada inclui a que só uma categoria usou.

`EXPENSE_INCREASE` sem mês anterior continua silêncio comum, não problema de
cotação.

### Metas e itens em outra moeda

- **`GOAL_OFF_PACE`:** o aporte sugerido da meta é convertido na data de hoje
  (`Clock`) e comparado com a sobra média já resolvida. Meta sem cotação fica de
  fora e sua moeda entra em `missingCurrencies`; com cotação antiga demais, entra
  em `staleRules`. A meta em moeda base segue sem conversão.
- **`WISHLIST_AFFORDABLE`:** o custo da opção à vista mais barata é convertido
  na data de hoje e comparado com o menor caixa dos próximos 30 dias menos a
  reserva, o mesmo ponto mais baixo que a
  [análise de compra](purchase-analysis.md) calcula com o que já está lançado nas
  contas. Sem cotação (do caixa, desses lançamentos ou do item), ou com uma
  antiga demais, não há veredito positivo: o item é retido e listado. Custo acima
  desse valor é uma resposta ("não"), não retenção.

As cotações de hoje são carregadas **uma vez** por requisição e só quando há meta
ou item em moeda estrangeira.

### Orçamentos incompletos ou com cotação antiga

`BudgetStatus.INCOMPLETE` e `RATE_STALE` existem para que um orçamento cuja
categoria tem gastos em outra moeda nunca seja chamado de estourado, de saudável
ou de qualquer coisa a partir de uma parte do gasto, ou de uma cotação velha. Esses
orçamentos não geram insight; entram na cobertura como `BUDGET_STATUS`. Quando só a
idade da cotação retém (`RATE_STALE`), a regra aparece também em `staleRules`, sem
moeda. Se houver no mês um orçamento `INCOMPLETE`, a cotação faltando vence: a
moeda entra em `missingCurrencies` e `BUDGET_STATUS` fica fora de `staleRules`.

## Contrato

```
InsightsResponse:
  month
  baseCurrency          moeda em que toda conclusão agregada é enunciada
  insights[]
  aggregateCoverage

Insight:
  type severity title message
  amount    valor principal, ou null
  currency  moeda de amount, null exatamente quando amount é null

AggregateCoverage:
  complete            nenhuma regra agregada foi retida
  missingCurrencies   moedas sem cotação que efetivamente barraram alguma regra
  unavailableRules    identificadores estáveis, nunca prosa
  staleRules          subconjunto de unavailableRules retido só pela idade da
                      cotação (mais de 30 dias); lista vazia quando não há
```

O par valor/moeda é garantido pelo construtor, não por convenção: as duas metades
são produzidas em lugares diferentes — uma regra nativa pega a moeda do cartão,
uma agregada a moeda base — e um valor que perdeu a denominação no caminho não é
uma informação menor, é **outro número**.

`unavailableRules` e `staleRules` usam os códigos do enum `InsightRule`. Eles são
contrato de máquina: a interface os traduz em frases e nunca os mostra.

`staleRules` é um campo novo e aditivo. Um cofre offline gravado antes dele não
tem a chave, e o web a trata como lista vazia. Com `staleRules` não vazio, o aviso
da tela acrescenta "Cotação com mais de 30 dias: <regras>. Atualize o câmbio para
ver essas análises." e oferece o link para Câmbio; cada regra é explicada uma vez,
como faltando ou como antiga.

### Data de hoje

`InsightController` e `GoalService` recebem o `Clock` do negócio (`TimeConfig`):
o mês padrão, a data das conversões de hoje e a contagem de meses até a meta
partem dele, não do calendário da máquina.

## Ausência de dado não é ausência de cotação

`aggregateCoverage` reporta uma regra **apenas** quando ela tinha entrada
relevante e a incompatibilidade de moeda impediu a avaliação. Silêncio comum
continua silêncio comum:

| Situação | Insight | Cobertura |
| --- | --- | --- |
| Sem mês anterior | nenhum `EXPENSE_INCREASE` | nada |
| Sem histórico de renda | nenhuma razão sobre renda | nada |
| Sem meta em andamento | nenhum `GOAL_OFF_PACE` | nada |
| Sem item candidato | nenhum `WISHLIST_AFFORDABLE` | nada |
| Despesa em dólar sem cotação | nenhum crescimento nem dominância | as duas regras, com `USD` |
| Despesa em dólar com cotação de mais de 30 dias | nenhum crescimento nem dominância | as duas regras, também em `staleRules`, sem moeda |
| Caixa com moeda sem cotação e item candidato | nenhuma viabilidade | `WISHLIST_AFFORDABLE`, só com a moeda sem cotação |
| Meta em dólar, sem cotação | nenhum ritmo para ela | `GOAL_OFF_PACE`, com `USD` |
| Meta em dólar, com cotação, no ritmo | nenhum | nada (a resposta foi "no ritmo") |
| Item em dólar acima do caixa | nenhum | nada (a resposta foi "não") |

Uma conta vazia não pode parecer quebrada.

`missingCurrencies` também é estreito: só entra a moeda que barrou alguma regra.
Quem apenas possui um cartão em dólar, sem nada lançado nele, enquanto todo agregado rodou bem em reais,
é informado de que nada foi retido — porque nada foi.

## Contexto financeiro

As regras agregadas leem `FinancialContextService`, o **mesmo** que a análise de
compra usa. Não existe segunda implementação: um ajuste semântico — o que conta
como caixa disponível, como um denominador é escolhido, quando uma dimensão está
completa em moeda base — vale para os dois motores. O contexto escalar que somava
denominações foi removido, não deixado como fallback.

A despesa média e a sobra média incluem o cartão, pela mesma definição das
[despesas do mês](#despesas-do-mês). Em `GOAL_OFF_PACE` o cartão entra uma vez,
na sobra: o aporte sugerido é comparado só com ela. As regras de compromissos e
de parcelas do próximo mês dividem pela renda, sem usar despesa nem sobra.

Ver [purchase-analysis.md](purchase-analysis.md) para as garantias do contexto e
[multi-currency-core.md](multi-currency-core.md) para o modelo de moedas.

## Custo

Uma requisição de insights faz, para as despesas do mês, além do contexto:
**três** consultas agrupadas para os totais dos dois meses (lançamentos, parcelas
e ajustes), **três** para as categorias do mês pedido e **um** carregamento de
cotações para os dois meses. Só com meta ou item em moeda estrangeira há mais
**um** carregamento das cotações de hoje. Nenhuma consulta por moeda, por
categoria, por meta ou por item. Um usuário só em moeda base não
consulta o razão de câmbio. Com item candidato e caixa legível, há ainda **uma**
consulta agrupada dos lançamentos dos próximos 30 dias, uma vez para a lista
inteira (com lançamento em outra moeda, também o carregamento das suas
cotações).

O acesso por cartão (limite e faturas) mantém o padrão que já existia antes desta
fase e não foi alterado aqui.

## Limitações conhecidas

- **Sem cotação, nada é estimado.** Nenhuma regra agregada é aproximada: sem
  cotação, ou com uma de mais de 30 dias, ela é retida e explicada na cobertura.
- `BUDGET_STATUS` é uma regra só para o mês inteiro: com um orçamento sem cotação e
  outro com cotação antiga, a cobertura só explica a cotação que falta.
- Histórico estrangeiro que soma zero é `baseComplete` com média nula: `GOAL_OFF_PACE`
  fica em silêncio (antes retinha com lista vazia).
- A fatia de `CATEGORY_DOMINANT` é limitada a 100%: com créditos no mês, a
  categoria pode valer mais que o total líquido.
- A janela de histórico é a mesma do contexto (3 meses completos anteriores).
