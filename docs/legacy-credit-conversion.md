# Conversão assistida de crédito legado

Transações `CREDIT` anteriores à área de Cartões ("crédito legado", nascidas na
migração V7) podem ser convertidas em **compras de cartão reais** — com fatura,
parcelas exatas em centavos e limite — preservando o registro original como
trilha de auditoria. O domínio vive em `com.finora.api.legacyconversion` e a
interface em `apps/web/src/features/legacy-conversions/`.

## Invariante contábil central

> Uma compra histórica **nunca conta duas vezes**. Enquanto a conversão está
> **ativa**, as parcelas geradas são a fonte da despesa e a transação original
> fica **financeiramente inativa** (`transactions.financially_active = FALSE`),
> permanecendo visível apenas como auditoria. O **estorno** devolve o
> reconhecimento à transação original — exatamente uma vez.

Pagar as faturas da compra gerada continua sendo **movimento de caixa**, nunca
uma nova despesa (ver [credit-cards.md](credit-cards.md)).

## Elegibilidade

Uma transação é convertível quando:

- é `EXPENSE` com `legacy_credit = TRUE` e valor positivo;
- está financeiramente ativa (não tem conversão `ACTIVE`);
- não foi gerada por recorrente (`commitment_id IS NULL`) — essas migram pela
  definição recorrente — nem por item de desejo;
- fontes com conversão **estornada** voltam a ser elegíveis
  (`REVERSED_CONVERSION`), mantendo o histórico de conversões anterior.

O serviço de elegibilidade é a autoridade; o inventário
(`GET /api/legacy-conversions`) publica o mesmo veredito por item, com resumo
(elegíveis, convertidas, estornadas, valor pendente por moeda), filtros por mês, período,
categoria, faixa de valor e estado, e paginação.

## Pré-visualização determinística

`POST /api/legacy-conversions/preview` calcula, sem persistir nada:

- o cronograma exato de parcelas (distribuição de centavos idêntica à do
  domínio de cartões) com mês de fatura, fechamento e vencimento por parcela;
- o estado de faturas existentes (aviso `INVOICE_CLOSED` para ciclos passados —
  história fechada é permitida, com aviso);
- o efeito no limite (`INSUFFICIENT_CARD_LIMIT` bloqueia);
- a redistribuição mensal da despesa (mês de origem perde, meses de fatura
  ganham — orçamentos da categoria acompanham exatamente esses deltas);
- a explicação de caixa e previsão;
- **avisos** (não impedem) e **bloqueios** (impedem): primeira fatura
  divergente (`FIRST_INVOICE_MISMATCH`), data futura
  (`EFFECTIVE_DATE_IN_FUTURE`), cartão arquivado, limite insuficiente e moeda
  da origem diferente da do cartão (`LEGACY_CONVERSION_CURRENCY_MISMATCH`, ver
  "Moeda").

O frontend exibe a pré-visualização **verbatim** e nunca recalcula valores.

## Moeda

Finora não tem câmbio (decisão FIN3-D5): uma compra só pode ser recriada na
moeda em que foi feita. A transação de origem carrega a sua própria moeda, e o
cartão tem a dele (imutável).

- **`currency`** (código ISO, como nos demais DTOs) aparece em
  `ConversionInventoryItem`, `ConversionResponse` (criação e detalhe) e
  `ConversionPreviewResponse`. É sempre a moeda da transação de origem: os
  valores do item e da conversão, e na pré-visualização os valores da origem
  (`source.amount`, `totalAmount`), o cronograma de parcelas e o deslocamento
  mensal da despesa, estão nela.
- **Moeda do cartão na pré-visualização**: `limit.currency` e `card.currency`
  trazem a moeda do cartão, que denomina os números do lado do cartão (`limit`
  — `creditLimit`, `availableBefore`, `availableAfter` — e os dados de faturas
  existentes, como `invoiceAmountPaid`). Numa conversão válida as duas moedas
  coincidem; numa pré-visualização com moedas diferentes elas divergem e **nada
  é calculado entre as duas**: `limit.availableAfter` é `null` e
  `limit.sufficient` é `false` (não existe subtração de uma moeda na outra).
- **Bloqueio `LEGACY_CONVERSION_CURRENCY_MISMATCH`**: se a moeda da origem difere
  da do cartão, a pré-visualização bloqueia (`convertible = false`) com a
  mensagem "A transação está em USD e o cartão em BRL: a conversão exige a mesma
  moeda.". É o primeiro bloqueio da lista (depois de um veredito de
  elegibilidade negativo), então o `POST /api/legacy-conversions` recusa com
  esse mesmo código (422, RFC 9457) sem criar compra, parcela nem registro de
  conversão, e o lote o reporta no item (`FAILED` com `errorCode`), sem afetar os
  demais. Com moedas diferentes o valor não é comparado ao limite do cartão, por
  isso `INSUFFICIENT_CARD_LIMIT` não é emitido junto (ver acima: `availableAfter`
  nulo e `sufficient` falso). Origem e cartão de outro usuário continuam
  inexistentes (404), qualquer que seja a moeda: o 404 vem antes de qualquer
  comparação de moedas.
- **`INSUFFICIENT_CARD_LIMIT`** formata os valores na moeda do cartão
  (`MoneyRules.format(valor, moeda)`), nunca em reais por padrão.
- **`summary.pendingTotals`** (`CurrencyTotals`, ver
  [multi-currency-core.md](multi-currency-core.md#agregados-seguros)): o valor
  pendente agrupado pela moeda das origens, sobre o **mesmo conjunto** de
  `pendingAmount` (origens convertíveis agora, incluindo as estornadas). Com BRL
  e USD pendentes há duas entradas em `byCurrency`, `homogeneous = false` e
  `nativeTotal` ausente. A moeda base é a das configurações do usuário. O
  `pendingAmount` continua existindo, **inalterado**, só para clientes antigos:
  ele soma os números sem olhar a moeda e só significa algo quando todas as
  pendências têm a mesma moeda. Quem exibe deve usar `pendingTotals`. Não há
  migração: é uma única consulta agrupada por moeda sobre `transactions`, da
  qual saem tanto `pendingTotals` quanto `pendingAmount` (a soma das mesmas
  entradas), então os dois números vêm do mesmo retrato dos dados. Com tudo em
  USD sob base BRL, `pendingTotals` tem `homogeneous = true`, `nativeTotal` em
  USD, `baseComplete = false` e `baseTotal` ausente: um total nativo real, mas
  nunca uma conclusão em moeda base.

## Confirmação e atomicidade

`POST /api/legacy-conversions` exige a primeira fatura **explícita**. O motor
(`LegacyConversionEngine`) roda em transação própria (`REQUIRES_NEW`):

1. trava a transação de origem (lock pessimista) — conversões, reconversões e
   estornos do mesmo source serializam;
2. reexecuta a validação completa dentro da transação;
3. cria a compra real pelo domínio de cartões (que trava o cartão e revalida o
   limite);
4. persiste o registro de conversão e desativa financeiramente a origem.

Falhou, nada persiste: sem conversão órfã, sem compra órfã, sem parcela órfã.
Retentativas são **idempotentes**: uma conversão `ACTIVE` existente é retornada
sem criar segunda compra. Backstops no banco: índices únicos parciais
`uq_legacy_conversions_active_source` e `uq_credit_card_purchases_legacy_tx`,
além de chaves compostas `(id, user_id)` contra vínculos entre donos.

## Estorno auditável

`POST /api/legacy-conversions/{id}/reverse`:

- cancela a compra gerada (parcelas incluídas) pelo domínio de cartões;
- reativa a transação original — exatamente uma vez;
- marca a conversão como `REVERSED` com instante e motivo; o registro nunca é
  apagado.

**Guarda de liquidação**: se alguma fatura com parcela ativa da compra gerada
tem pagamento **concluído**, o estorno é bloqueado (`CONVERSION_SETTLED`) — o
dinheiro já se moveu e história liquidada não se reescreve. Ciclos passados
apenas fechados não bloqueiam (avisam). O estorno também é bloqueado quando a
compra está coberta por um crédito na fatura (`PURCHASE_COVERED_BY_CREDIT`): sem
as parcelas dela, alguma fatura ficaria negativa. É preciso estornar antes esse
crédito na fatura (e, se o cartão estiver arquivado, desarquivá-lo primeiro). O
detalhe (`GET /api/legacy-conversions/{id}`) publica `reversible` e o motivo do
bloqueio antes de o usuário tentar.

A ordem de locks do estorno espelha a do motor (origem → conversão → cartão), e
a descoberta da origem usa leitura escalar — estornos concorrentes rejeitam
limpo (`CONVERSION_NOT_ACTIVE`), sem conflito de versão otimista.

## Lote independente

`POST /api/legacy-conversions/batch` (máx. 50 itens): cada item leva **seu
próprio** cartão, data, parcelas e primeira fatura, e roda em transação
independente — a falha de um nunca desfaz o sucesso de outro. Resultado por
item, na ordem de entrada: `SUCCESS`, `ALREADY_CONVERTED` (retentativa
honesta), `FAILED` (com código), `SKIPPED` (duplicado no lote).

## Recorrentes legados

`POST /api/commitments/{id}/legacy-card-mapping` migra uma definição `CREDIT`
projection-only para alvo `CREDIT_CARD_PURCHASE` com cartão real, parcelas e
modo de execução. A migração grava `automation_from = hoje`: o catch-up
automático **nunca retroage** — ocorrências históricas permanecem intocadas e
somente ocorrências futuras ainda não materializadas geram compras. Execução
manual de ocorrência passada continua sendo decisão explícita do usuário.

## Propriedade e concorrência

- Todas as consultas são owner-scoped; ids de outro usuário respondem **404**
  (inventário, elegibilidade, preview, conversão, detalhe, estorno, lote e
  mapeamento) — recursos alheios comportam-se como inexistentes.
- Corridas reais (PostgreSQL): conversões simultâneas colapsam em um único
  registro; estornos simultâneos elegem um vencedor; conversão × estorno
  termina em um único estado consistente. Provado em
  `LegacyConversionConcurrencyTest` com threads contra o banco real.

## API

```
GET  /api/legacy-conversions                       inventário + resumo (filtros, paginação)
GET  /api/legacy-conversions/eligibility/{txId}    veredito estruturado
POST /api/legacy-conversions/preview               pré-visualização determinística
POST /api/legacy-conversions                       confirma (primeira fatura explícita)
GET  /api/legacy-conversions/{id}                  detalhe + reversibilidade
POST /api/legacy-conversions/{id}/reverse          estorno auditável
POST /api/legacy-conversions/batch                 lote independente (máx. 50)
POST /api/commitments/{id}/legacy-card-mapping     migra recorrente legado
```

## Interface

- **`/legacy-credit` (“Crédito legado”)**: uma lista que se esvazia. Uma frase
  diz o que falta (`eligibleCount`, que inclui as estornadas, e `pendingTotals`
  por moeda; sem `pendingTotals`, não há valor) e vale para tudo o que está
  pendente, não para o conjunto filtrado, e fica à vista enquanto a lista rola.
  Os sete filtros ficam recolhidos em
  “Filtrar” e permanecem abertos enquanto algum estiver em uso. Cada compra é
  uma linha (seleção, data, nome, categoria, valor, estado e ação); nas linhas
  elegíveis o rótulo “Elegível” é lido por leitor de tela, mas não desenhado.
  Uma barra fixa no pé da janela traz a contagem selecionada, “Limpar seleção”,
  “Converter selecionadas” e o aviso do limite do lote; a paginação continua
  abaixo da lista. A seleção se mantém ao mudar de página ou de filtro e é
  zerada depois de uma conversão, individual ou em lote. Sem nada a converter
  depois de já ter havido conversão, a página diz que terminou, aponta para
  Cartões e mantém as convertidas com “Ver conversão”, sem a coluna de seleção. Estados com rótulos em
  português (Elegível, Convertida, Estornada, Bloqueada), nunca só cor.
- **Assistente em 5 etapas** (Origem → Cartão e compra → Parcelas e faturas →
  Impacto financeiro → Confirmação): dados imutáveis da origem, cronograma e
  impacto vindos do backend, confirmação bloqueada enquanto houver bloqueios e
  botão final explícito sobre a criação de uma compra real. Falha preserva o
  formulário e mostra o motivo do backend.
- **Detalhe**: auditoria completa (compra gerada, cronograma, instantes,
  motivo) e estorno com confirmação explícita ou explicação do bloqueio.
- **Lote**: configuração individual por item, faturas resolvidas pelo backend
  antes da confirmação, resultado por item e retentativa apenas das falhas.
- **Recorrentes**: o selo "Crédito legado" vira ação de migração com aviso
  explícito de não-retroatividade.
- Transações convertidas aparecem como registro protegido ("Convertida em
  compra"), sem ações de edição/exclusão — o backend também as rejeita.

Após conversão/estorno/lote/mapeamento, o frontend invalida inventário,
transações, cartões, orçamentos, dashboard, insights, previsão e contas.

## Migração V10

`V10__legacy_credit_conversion.sql` (imutável): flag `financially_active` com
`CHECK` (só legado pode desativar), horizonte `automation_from` em
`commitments`, vínculo `legacy_transaction_id` em compras e o ledger
`legacy_credit_conversions` com constraints de ciclo de vida
(`status ↔ reversed_at`), parcelas 1–120, primeira fatura dia 1 e FKs de dono
compostas. `MigrationFromPopulatedV9Test` prova o upgrade com dados povoados.

## Limitações conhecidas

- A conversão usa a categoria original da transação; recategorizar exige
  editar após estorno (ou antes de converter).
- Não há conversão parcial de valor: a compra gerada tem o valor exato do
  registro histórico.
- O lote resolve a primeira fatura via uma pré-visualização por item (limitado
  a 50 itens por chamada).
