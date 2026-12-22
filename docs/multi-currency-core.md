# Multi-moeda — núcleo nativo

**Estado: concluído.** Este documento descreve o núcleo nativo: a moeda de cada
valor, a moeda base e os agregados que se recusam a misturar moedas. A **conversão
entre moedas existe**, em leitura, sobre o razão de cotações do usuário: ver
[exchange-rates.md](exchange-rates.md),
[exchange-rate-conversion.md](exchange-rate-conversion.md) e
[converted-totals.md](converted-totals.md).

Finora deixou de assumir que todo valor é BRL. Cada raiz financeira agora declara
a moeda em que seus valores estão denominados, e valores em moedas diferentes
nunca são somados — porque, sem uma cotação registrada, somá-los produziria um
número que o usuário tomaria por verdadeiro.

## Catálogo fechado

| Código | Moeda | Casas decimais |
| --- | --- | --- |
| BRL | Real brasileiro | 2 |
| USD | Dólar americano | 2 |
| EUR | Euro | 2 |
| GBP | Libra esterlina | 2 |
| CAD | Dólar canadense | 2 |
| AUD | Dólar australiano | 2 |
| CHF | Franco suíço | 2 |
| JPY | Iene japonês | **0** |

O catálogo é fechado: `CurrencyCode.parse` recusa qualquer outro código com
`CURRENCY_UNSUPPORTED`, e o banco repete o mesmo conjunto em `CHECK`. Não há
criptomoedas, commodities nem moedas com mais de duas casas.

### Regra de casas decimais

O armazenamento continua `NUMERIC(14,2)` para todas as moedas — a etapa não
alargou colunas por especulação. A moeda é que decide quantas casas têm
significado: `MoneyRules.validateScale` recusa `100,50` em JPY com
`CURRENCY_FRACTION_INVALID` em vez de arredondar silenciosamente o que o usuário
digitou, e `MoneyRules.normalize(valor, moeda)` reduz JPY a ienes inteiros antes
de gravar. No front, a mesma regra está em `lib/money`, e todo formulário de
dinheiro passa por ela.

Na digitação de dinheiro valem `1234,56`, `1.234,56` (ponto de milhar), `1.500`
(mil e quinhentos) e `1234.56`; texto que não é um valor claro (`1,500.00`,
`1,500`) é recusado no campo, nunca adivinhado.

`readMoneyInput(texto, moeda)` devolve o valor ou a recusa. O mesmo texto, na
mesma moeda, é aceito ou recusado com as mesmas palavras em qualquer campo:

| Caso | Mensagem |
| --- | --- |
| Texto preenchido que não é um valor | "Informe um valor numérico válido." |
| Fração em iene | "O iene não tem centavos: informe um valor inteiro." |
| Mais de duas casas | "Use no máximo duas casas decimais." |
| Mais de 12 algarismos na parte inteira (`1000000000000`) | "Valor grande demais." |

As casas são julgadas no texto digitado, antes de virar número: zeros no fim não
contam (`0,500` vale em real e `100,00` em iene), e nenhum algarismo é perdido
na conversão. O tamanho também: o limite é o do servidor
(`@Digits(integer = 12, fraction = 2)`, `NUMERIC(14,2)`), e zeros à esquerda não
contam (`000999999999999` é aceito).

`isBlankAmount(texto)` diz se o campo ficou sem preencher (vazio ou só espaços),
e cada formulário pergunta isso antes de ler. O que um campo vazio significa, e
as palavras para vazio, zero e sinal, continuam em cada formulário, porque
dependem do que o campo aceita.

`moneyInputText(valor, moeda)` escreve um valor guardado no campo: as casas da
moeda, com vírgula e sem separador de milhar (`10,50`; em iene, `1500`). Nunca
arredonda: um valor com mais casas do que a moeda permite (iene `100,50`)
aparece como está, para ser recusado e corrigido.

Um formulário novo usa `isBlankAmount`, `readMoneyInput` e `moneyInputText` e
não chama `parseMoneyInput` nem formata o campo com `toFixed`.

## Moeda nativa e moeda base

**Moeda nativa** é a moeda de um recurso: a conta, o cartão, o compromisso, a
meta, o item da lista. Todo valor daquele recurso está nela.

**Moeda base** (`app_settings.base_currency`) é a moeda em que ficam os valores
denominados no usuário e não em um recurso: orçamentos, a reserva mínima de caixa
e qualquer consolidação. Usuários existentes e novos começam em BRL.

Trocar a moeda base **não converte nada**. Por isso a troca só é permitida
enquanto não há o que reinterpretar: `BaseCurrencyGuard` recusa com
`BASE_CURRENCY_CHANGE_BLOCKED` assim que existe qualquer dado financeiro
(contas, lançamentos, orçamentos, compromissos e ocorrências, cartões, faturas,
compras, pagamentos, ajustes, metas, itens e opções da lista, histórico de
preços, importações, notificações, recibos de mutação offline) ou uma reserva
mínima de caixa diferente de zero. A verificação é uma única consulta,
owner-scoped: o dado de outro usuário nunca bloqueia nem vaza.

Reenviar a moeda atual é no-op, não bloqueio. Omitir o campo preserva a moeda
atual — um cliente instalado antes do multi-moeda não reverte ninguém para BRL.

### Protocolo de trava e regra de replay

A verificação sozinha não basta: um orçamento criado no mesmo instante da troca
poderia ser gravado em BRL depois da base já ser USD. O protocolo fecha essa
janela travando a linha de `app_settings` do dono:

- `SettingsService.update` toma a linha com `PESSIMISTIC_WRITE` (`FOR UPDATE`)
  **antes** de sondar o razão e de trocar a base
  (`SettingsService.java:71-76`, `SettingsRepository.java:20`);
- todo caminho de escrita que lê a base como fallback (orçamento, lançamento
  sem conta, conta, compromisso, cartão, meta, item da lista) a lê por
  `SettingsService.baseCurrencyForWrite`, que toma `PESSIMISTIC_READ`
  (`FOR SHARE`) na mesma linha, na transação do chamador
  (`SettingsService.java:65`, `SettingsRepository.java:30`;
  `BudgetService.java:165,180`, `TransactionService.java:266`,
  `GoalService.java:135`, `WishlistService.java:97`, `AccountService.java:158`,
  `CommitmentService.java:420`, `CreditCardService.java:179`);
- a ordem é sempre a linha de configurações primeiro. Dois escritores
  compartilham a trava sem se bloquear; a troca espera os escritores em voo e,
  ao entrar, já enxerga a linha deles e recusa; um escritor que chega durante a
  troca espera e lê a base nova. Nunca resulta "base nova com linha gravada na
  base antiga";
- quem lê (`GET /api/settings`, painel, previsão, insights, contas e
  compromissos em listagem) continua em `forUser`, sem trava, e nunca espera. O
  método de escrita não pode ser `readOnly`: o PostgreSQL recusa `FOR SHARE`
  em transação somente leitura.

O replay offline aplica o mesmo protocolo. Uma mutação dependente da base
(orçamento, lançamento sem conta e sem moeda, meta e item sem moeda) carrega a
base que o aparelho viu (`baseCurrency` no envelope; ausente é lido como BRL) e,
antes de gravar, o executor a compara com `baseCurrencyForWrite` sob a trava
compartilhada. Se diferem, a resposta é `CONFLICT` `BASE_CURRENCY_CHANGED` sem
gravar nem criar recibo (`MutationExecutor.requireObservedBase`). Detalhes do
envelope e da fila em [offline-sync.md](offline-sync.md#moeda-base-e-mutações-dependentes-dela).

## V15 e imutabilidade

`V15__multi_currency_core.sql` **já está publicada e não pode ser editada.**

- Toda linha existente virou BRL.
- **Nenhum valor numérico mudou** — `MigrationFromPopulatedV14Test` prova isso
  contra PostgreSQL real, comparando cada valor antes e depois em todos os
  domínios.
- Os defaults temporários do backfill foram removidos: depois da V15, um insert
  que esqueça a moeda falha em vez de virar BRL silenciosamente. `base_currency`
  mantém o default porque BRL realmente é a moeda base de quem acabou de se
  cadastrar.
- Integridade de mesma moeda também no banco, onde uma FK composta consegue
  expressá-la: `transactions(account_id, currency) → accounts(id, currency)` e
  `credit_cards(default_payment_account_id, currency) → accounts(id, currency)`.
  Lançamentos sem conta não são restringidos — carregam a própria moeda e não têm
  conta com quem concordar.

**A moeda de um recurso é imutável.** Alterá-la reinterpretaria o histórico em vez
de convertê-lo: um saldo de R$ 8.000 viraria US$ 8.000 sem que um único
lançamento fosse editado. Tentativas são recusadas com `CURRENCY_IMMUTABLE`.

## Invariantes por domínio

Em todos os casos a regra é a mesma: **resolver o dono primeiro, comparar a moeda
depois.** Um recurso de outro usuário continua indistinguível de um inexistente
(404), nunca revelado por um erro de moeda.

| Domínio | Regra |
| --- | --- |
| Conta | Moeda imutável. Omitida no cadastro = moeda base. Saldo calculado só com movimentos daquela moeda. |
| Lançamento | Com conta, herda a moeda da conta; código divergente é recusado (`ACCOUNT_CURRENCY_MISMATCH`). Sem conta, carrega a própria (base como fallback). Não muda na edição nem ao mudar de conta. |
| Cartão | Moeda imutável. Conta padrão de pagamento precisa ter a mesma moeda (`CARD_CURRENCY_MISMATCH`). |
| Compra, parcela, fatura, ajuste | Herdam a moeda do cartão; não têm coluna própria. |
| Pagamento de fatura | Exige conta na moeda da fatura (`INVOICE_PAYMENT_CURRENCY_MISMATCH`). **A recusa acontece antes de qualquer efeito financeiro** — sem linha de pagamento, sem mudança no valor em aberto, sem devolução de limite, sem movimento de saldo. |
| Compromisso | Alvo conta/cartão impõe a moeda; divergência explícita é recusada (`COMMITMENT_CURRENCY_MISMATCH`). Só `PROJECTION_ONLY` escolhe livremente. Repontar para um alvo de outra moeda é recusado. |
| Meta | Moeda imutável; alvo, saldo e aportes compartilham. Percentual continua válido porque numerador e denominador estão na mesma moeda. |
| Item da lista | Moeda imutável; opções, frete, taxas e snapshots herdam. |
| Opção parcelada | Só aceita cartão da mesma moeda (`WISHLIST_CURRENCY_MISMATCH`). |
| Execução de compra | À vista com conta exige mesma moeda; sem conta carrega a do item; parcelada exige cartão da mesma moeda. |

## Agregados seguros

`CurrencyTotals` é a representação compartilhada de um total que se recusa a
mentir. Ele responde a **duas perguntas diferentes**, porque confundi-las é
exatamente como um número estrangeiro vira uma conclusão em moeda base:

| Campo | Pergunta |
| --- | --- |
| `byCurrency` | quanto há em cada moeda — sempre disponível |
| `homogeneous` / `homogeneousCurrency` | todos os valores compartilham uma moeda? |
| `nativeTotal` | o total somável nessa moeda; **ausente** quando há mistura |
| `baseComplete` | tudo já está na moeda base do usuário? |
| `baseTotal` | o total em moeda base; **ausente** quando `baseComplete` é falso |
| `unconvertedCurrencies` | exatamente o que uma etapa de câmbio precisaria converter |

Um conjunto inteiramente em USD tem um `nativeTotal` real e útil. Ele **não** é
uma análise completa em BRL: `baseTotal` continua ausente. Somar as moedas, ou
descartar as estrangeiras e apresentar o resto como total, produziriam igualmente
um número sobre o qual o usuário agiria. O agrupamento é limitado pelo catálogo
fechado, ordenado pela posição no catálogo (um `EnumMap`), então nunca cresce com
o tamanho do razão e dois conjuntos iguais serializam igual.

### Fluxos versus fotografias

`of(...)` trata **qualquer** lançamento como presença, mesmo quando os valores
de uma moeda se anulam: +100 e −100 USD são dois eventos em datas diferentes, que
um razão de câmbio futuro converteria por cotações diferentes — a soma em BRL não
é zero e não pode ser assumida.

`ofSnapshots(...)` descarta uma moeda cujo total pontual é exatamente zero. Uma
conta em USD zerada converte para zero sob qualquer cotação, então ela não pode
tornar indisponível uma análise em BRL que de resto está completa. É usado para
saldos e limites, nunca para fluxos.

### Onde já está aplicado

- **Contas** — `GET /accounts/overview` devolve a lista mais os saldos agrupados,
  ativos e arquivados separados. Os saldos vêm de duas consultas agrupadas, não de
  duas por conta.
- **Painel** — saldos, receitas, despesas, resultado do mês, despesa do mês
  anterior, despesa reconhecida de cartão, limite disponível e dívida de cartão
  são todos `CurrencyTotals`. As **razões derivadas** (taxa de poupança, variação
  contra o mês anterior) são nulas a menos que os dois operandos estejam completos
  em moeda base — uma taxa calculada só sobre a fatia em BRL seria lida como uma
  afirmação sobre o mês inteiro. As participações por categoria passam a ser por
  categoria **e** moeda, e a porcentagem é medida contra as despesas daquela mesma
  moeda. A tendência vira **uma série homogênea por moeda**, cada uma com seu
  próprio eixo.
- **Previsão e caixa futuro** — a previsão roda uma corrida independente por
  moeda: saldo de abertura, série, menor saldo e primeira data negativa
  separados, cada evento carregando a moeda derivada do seu recurso de origem.
  Uma previsão filtrada por conta é homogênea por construção e mantém todos os
  escalares. O painel consome esses resumos diretamente — um saldo projetado por
  moeda, sem consolidação. Ver [forecast.md](forecast.md).
- **Compromissos futuros** — total projetado agrupado.
- **Importação de extratos** — todo lote tem exatamente uma moeda efetiva, a da
  conta de destino, e nada é convertido. O `CURDEF` do OFX é lido e **confrontado**
  com a conta; divergência e moeda fora do catálogo são recusadas antes de o lote
  existir. Um arquivo que não declarou moeda, e um lote anterior ao registro dessa
  evidência, exigem confirmação explícita antes de materializar. Toda transação
  gerada recebe a moeda da conta explicitamente. Ver
  [statement-import.md](statement-import.md).

No front, `CurrencyTotal` (rodapés) e `CurrencyStat` (números de destaque)
distinguem os três casos: completo em moeda base, homogêneo mas estrangeiro
(dito explicitamente), e misto (uma linha por moeda, sem consolidação). Um total
indisponível nunca é renderizado como zero nem como um travessão sozinho.

## Orçamentos incompletos

Orçamentos são denominados na moeda base — não há moeda editável por orçamento,
porque um limite descolado da moeda da análise ao redor não significaria nada.

Quando a mesma categoria e mês têm gastos em outra moeda, o consumo em moeda base
é um **piso**, não uma resposta. Tratar o gasto estrangeiro como zero deixaria um
orçamento realmente estourado marcado como saudável, que é exatamente a
tranquilidade sobre a qual alguém agiria. Nesse caso:

- o estado vira `INCOMPLETE` — não é uma quarta severidade, é a ausência de nota;
- `consumedAmount` continua reportando a parte conhecida em moeda base;
- `consumedTotals` reporta cada moeda separadamente;
- `remainingAmount` e `percentUsed` ficam **nulos**, porque um valor subestimado
  é lido como um valor completo;
- o resumo do mês expõe `incompleteCount`, e `totalRemaining`/`percentUsed` do
  resumo também ficam nulos enquanto houver qualquer orçamento incompleto.

Vale para lançamentos comuns, parcelas de cartão e ajustes de fatura. O consumo de
todos os orçamentos do mês vem de três consultas agrupadas — nunca três por
orçamento.

## Compatibilidade offline

**Impressão digital de requisições.** Uma mutação enfileirada antes do
multi-moeda não tem o campo `currency`, e seu recibo foi gerado sobre um formato
sem esse campo. Incluir `"currency":null` mudaria o hash, e o reenvio de uma
mutação já aplicada cuja resposta se perdeu voltaria como
`IDEMPOTENCY_KEY_REUSED` — o usuário seria informado de que uma despesa que ele
realmente fez foi recusada, e a entrada ficaria presa na fila para sempre.

`RequestFingerprint` omite do hash apenas os campos introduzidos depois que o
formato foi congelado, e apenas quando ausentes. Ignorar nulos em geral não era
opção: `notes` e `accountId` são legitimamente nulos hoje e estão dentro dos
hashes existentes. Uma moeda explícita **sempre** entra no hash, então um pedido
em USD — ou mesmo um BRL explícito — nunca se confunde com um BRL implícito
antigo.

`clientMutationId` e `clientResourceId` não são regenerados em nenhuma hipótese.

Os handlers offline de lançamento, meta e item da lista preservam a ausência do
campo pelo mesmo motivo.

## Segurança

- Moeda validada em toda fronteira de confiança; nenhuma string arbitrária chega
  ao banco.
- Nunca se confia na moeda vinda do cliente quando ela pode ser derivada de um
  recurso do dono.
- Sem provedor externo de cotação (o câmbio é digitado ou importado de arquivo),
  sem segredo novo.
- Nenhum payload financeiro é registrado em log.

## Limitações conhecidas

- **Cotação existe, mas só onde o usuário a registrou.** O razão de cotações
  (digitadas ou importadas de CSV, sem rede) e o conversor determinístico estão em
  [exchange-rates.md](exchange-rates.md) e
  [exchange-rate-conversion.md](exchange-rate-conversion.md). Sem cotação aplicável
  a conversão devolve `RATE_MISSING`: o total convertido não tem valor, nunca é 1:1
  nem zero, e os totais por moeda continuam visíveis.
- **A conversão é só de leitura.** Nenhum valor convertido é gravado em tabela
  financeira: tudo continua na moeda original e o total convertido é calculado ao
  ler (ver [converted-totals.md](converted-totals.md)). A moeda base continua sem
  poder mudar depois que existe dado financeiro.
- **Cotação com mais de 30 dias retém o veredito acionável.** Os valores
  convertidos seguem visíveis, mas a análise de compra, o status de orçamento e os
  insights agregados saem retidos (`RATE_STALE`); com mais de 7 dias só há aviso.
  Os limites são as constantes de `RatePolicy`.
- Pagamento de fatura entre moedas é recusado (`INVOICE_PAYMENT_CURRENCY_MISMATCH`),
  não convertido.
- Não há ganho/perda cambial, spread, taxa ou reavaliação de saldo.
- A previsão continua uma corrida independente por moeda, sem consolidação: ela
  exigiria cotação futura.
- A exportação cobre só os conjuntos que declara (`coveredSets` do JSON): o razão
  completo não sai. Ver [data-export.md](data-export.md).
- **Análise de compra** — o contexto de compra é ciente de moeda e a análise tem
  disponibilidade tipada: um item estrangeiro ou um contexto incompleto em moeda
  base sem cotação devolve `EXCHANGE_RATE_REQUIRED` em vez de `BUY`/`WAIT`; com
  cotação ela é convertida e cita a taxa e a data, e as mensagens de uma análise
  disponível são formatadas na moeda base real, não em BRL. A despesa média
  inclui o cartão, como no painel, então um cartão estrangeiro com despesa na
  janela do histórico também exige cotação. Ver
  [purchase-analysis.md](purchase-analysis.md).
- **Insights** — regras nativas de cartão continuam visíveis e na moeda do
  cartão sob qualquer razão misto; regras agregadas rodam quando os operandos estão
  convertidos por completo e, quando retidas (cotação ausente, parcial ou antiga),
  aparecem em `aggregateCoverage`. Ver [insights.md](insights.md).
- **Importação de extratos** — moeda por lote, `CURDEF` do OFX, confirmação da
  suposição, precisão por moeda e denominação explícita na materialização. Ver
  [statement-import.md](statement-import.md).
- **Notificações** — toda notificação monetária carrega a moeda do recurso de
  origem (compromisso, cartão, ou a série daquela moeda na previsão), o risco de
  caixa virou um alerta independente por moeda, e a entrega ao navegador trata
  valor e moeda como um par indivisível: com `browserShowAmounts=false` nenhum
  dos dois sai, nem por título, nem por `sourceKey`. Ver
  [notifications.md](notifications.md).
- A interface de moeda está completa: seletores nos formulários, a tela de moeda
  base e a remoção dos últimos fallbacks em BRL fixo — ver
  [multi-currency-fallbacks.md](multi-currency-fallbacks.md).

## Padrões em vigor

A exportação dos dados e a política de cotação antiga eram perguntas de desenho
(P-02 a P-05). Hoje são os **padrões do produto**, cada um num ponto nomeado do
código, e qualquer um pode mudar depois:

- **Exportação** (ver [data-export.md](data-export.md)): P-02, o arquivo é sem
  criptografia e a tela avisa isso; P-03, os seis conjuntos com cobertura declarada
  (`ExportDataset`, `ExportPolicy.EXTRA_JSON_SETS`, `ExportPolicy.NOT_COVERED_SETS`),
  sob `ExportPolicy.SCHEMA_VERSION` (`1`); P-04, `POST` sob CSRF sem pedir a senha
  de novo (os `@PostMapping` de `DataExportController`).
- **Cotação antiga, P-05:** `RatePolicy.STALE_WARN_DAYS` = 7 (aviso) e
  `RatePolicy.STALE_WITHHOLD_DAYS` = 30 (veredito acionável retido, valores
  visíveis).

## Estado e próximos passos

O núcleo multi-moeda, a etapa de câmbio (razão de cotações, conversão
determinística, totais convertidos, relatório anual e exportação) e a interface de
moeda estão **entregues**. O roadmap diz o que, se alguma coisa, vem depois; a
exportação do razão completo é uma opção futura, não uma promessa.
