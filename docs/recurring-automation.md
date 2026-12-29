# Automação de recorrentes

Como o Finora transforma definições recorrentes (salários, assinaturas, contas
fixas) em registros financeiros reais — de forma determinística, idempotente e
auditável.

## Definição recorrente (`commitments`)

O domínio de compromissos evoluiu para uma definição recorrente completa. Cada
definição tem:

- **Cadência** — `WEEKLY`, `MONTHLY` ou `YEARLY`:
  - *Semanal*: ancorada em `start_date`, repete a cada 7 dias. Sem deslocamento
    por fuso horário.
  - *Mensal*: usa `due_day` (1–31); dias inválidos são ajustados para o último
    dia válido do mês — 31 de janeiro → 28/29 de fevereiro → **31 de março**
    (o dia configurado é a âncora, não o resultado do mês anterior).
  - *Anual*: ancorada no mês/dia de `start_date`; 29 de fevereiro cai em 28 de
    fevereiro em anos não bissextos.
  - `start_date` e `end_date` são **inclusivos**. Definição pausada
    (`active = false`) não produz ocorrência alguma.
- **Modo de execução** (`execution_mode`) — `MANUAL` (o usuário executa cada
  ocorrência) ou `AUTOMATIC` (ocorrências vencidas viram registros reais sem
  ação manual).
- **Destino** (`target_kind`):
  - `PROJECTION_ONLY` — apenas planejamento; nada é lançado.
  - `ACCOUNT_TRANSACTION` — cada ocorrência vira uma transação real na conta
    configurada (conta do mesmo dono, não arquivada; método de pagamento
    `CREDIT` genérico é rejeitado).
  - `CREDIT_CARD_PURCHASE` — cada ocorrência vira uma compra real no cartão
    configurado (cartão do mesmo dono, ativo, categoria de despesa,
    `installment_count` entre 1 e 120).

Coerência garantida **também no banco** (`ck_commitments_target_refs`): cada
destino carrega exatamente a referência que precisa, e `AUTOMATIC` exige um
destino concreto (`ck_commitments_automatic_has_target`).

### Migração de compromissos legados (V9)

Compromissos existentes migram com comportamento preservado: `MANUAL` +
`PROJECTION_ONLY` + 1 parcela. Um compromisso legado com
`payment_method = 'CREDIT'` **nunca** vira transação de crédito genérica —
permanece somente-planejamento até o usuário atribuir um cartão real (a UI o
marca como "Crédito legado" e explica o porquê).

## Ocorrências (`commitment_occurrences`)

Registro auditável de cada instância da recorrência.

- **Identidade estável** — `UNIQUE (commitment_id, scheduled_date)`: para uma
  definição e uma data originalmente agendada existe no máximo uma identidade.
  É a âncora de idempotência de geração, materialização e catch-up.
- **Data efetiva** — reagendar muda apenas `effective_date`; a identidade
  (`scheduled_date`) nunca muda.
- **Persistência preguiçosa** — ocorrências calculadas aparecem no preview como
  virtuais (`persisted = false`); qualquer ação de ciclo de vida persiste a
  identidade primeiro. Só se cria linha para data que a recorrência realmente
  produz (`OCCURRENCE_DATE_INVALID` caso contrário).
- **Ciclo de vida** — `SCHEDULED → MATERIALIZED | SKIPPED | FAILED`;
  `MATERIALIZED → REVERSED` (terminal). `FAILED` permanece visível e
  re-executável; `SKIPPED` pode ser reativada (`unskip`).
- **Rastreabilidade** — a linha guarda o artefato gerado (`transaction_id` OU
  `card_purchase_id`, nunca ambos — `ck_..._single_artifact`), código/resumo de
  falha, `materialized_at`, `reversed_at` e se a execução foi automática.

Editar a definição afeta apenas ocorrências futuras não materializadas. Linhas já
tratadas (lançadas, puladas, falhas, estornadas ou movidas) nunca são reescritas
nem apagadas pela nova agenda, com duas exceções. Se o início volta a alcançar uma
data pendente (falha ou movida inclusive) de um período que já tem data lançada,
estornada ou ainda devida do início antigo em diante, ela fica `SKIPPED` (o
período é o mês quando o recorrente passa a ser ou continua mensal; senão, o da
frequência anterior à mudança; se a data pendente está na agenda nova, ela e a
outra também precisam estar no mesmo período da frequência nova). Uma data
pendente posterior ao fim também pode ficar `SKIPPED` (ver [mudar o
recorrente](#mudar-o-recorrente-não-lança-o-passado)). Das que só estavam
agendadas, a mudança remove as que **ela mesma** tira da agenda. Ver [o que é
devido espera a pessoa](#o-que-é-devido-espera-a-pessoa).

### O que é devido espera a pessoa

Uma data pendente (`SCHEDULED` ou `FAILED`) continua devida mesmo fora da agenda,
por exemplo quando o vencimento mudou e depois o lançamento ligado a ela foi
excluído ou desvinculado, ou quando um pulo foi desfeito. Ela conta na data
efetiva, uma vez, nos próximos, na previsão (inclusive no total em atraso), nos
avisos, na próxima data e na soma das contas do mês que vem, sempre dentro dos
limites de dias de cada um. Só não é devida se a data agendada for anterior ao
início ou posterior ao fim do recorrente; volta a contar se o início ou o fim
voltar a alcançá-la (pelo início, não em um período que já tem data lançada,
estornada ou ainda devida do início antigo em diante; o período é o mês quando
o recorrente passa a ser ou continua mensal, senão o da frequência anterior à
mudança, e, para uma data da agenda nova, também o da frequência nova; pelo fim,
não a que ficou `SKIPPED` numa mudança de agenda). Pausado, o recorrente não a
mostra; retomado, mostra.

- Salvar de novo o recorrente não a apaga. Pausar ou encerrar nunca remove uma
  data agendada: os dois podem ser desfeitos, então a agenda, para decidir o que
  sai dela, ignora a pausa e a data final.
- Se não é posterior ao fim, ela conta como período já tratado: a agenda nova não
  cria outra cobrança na mesma semana ou mês (no anual, vale o limite descrito nas
  [limitações](#limitações-conhecidas)), e a própria data não é marcada como
  pulada.
- Uma data que a mudança tira da agenda é removida quando fica antes do início
  novo (a agenda a devolve se o início voltar) ou quando a agenda nova cobre o
  período: a cadência mudou, o período já está pago ou devido em outra data, ou há
  nele uma data nova por pagar. Sem isso ela fica. É o caso de uma data do dia 1
  solta do lançamento depois que o vencimento passou para 15: voltando a 1 e outra
  vez a 15, o dia 15 já está pulado, então o dia 1 continua devido. Indo a um
  terceiro dia, como 20, o pulo do dia 15 não conta e o mês passa para o dia 20.

### Mudar o recorrente não lança o passado

Três mudanças avançam o horizonte da automação (`automation_from`, que só anda
para a frente), em `PUT`, `/end`, `/pause` e `/resume`:

| Mudança | `automation_from` |
| --- | --- |
| Agenda: cadência, data de início ou, no mensal, dia de vencimento | hoje |
| Manual passa a automático (o que vence hoje é da pessoa) | amanhã |
| Retomar, ou tirar/adiar o fim de um recorrente já encerrado | hoje |

Valor, nome, categoria, conta, cartão e um fim antecipado não o movem.

- O que o automático ainda devia ter lançado antes de hoje (o app estava
  fechado) vira `FAILED` (`OCCURRENCE_OWED_BEFORE_CHANGE`), para lançar ou pular.
  Só vale para datas que continuam dentro do início e do fim depois da mudança:
  corrigir o início para frente ou antecipar o fim não cria dívida fora deles. A
  que a pessoa moveu para hoje ou depois fica como está, sem lançamento
  automático.
- Deixar de rodar sozinho (pausar, pela ação ou pelo `PUT`, ou passar de
  automático a manual) marca do mesmo jeito o que era devido antes de hoje. Não
  move o horizonte nem pula nada.
- Agenda nova na mesma cadência: a data nova, a partir de 30 dias atrás, nasce
  `SKIPPED` se o período dela já tem ocorrência lançada, pulada, estornada, falha,
  movida ou devida fora da agenda, inclusive uma semana ou um mês que ainda vão
  chegar (no anual, só datas até ontem). Assim o período pago não aparece atrasado
  nem é lançado de novo, mesmo que o recorrente esteja pausado ou encerrado no
  mesmo instante. Uma data que já estava na agenda, agendada e ainda por vir (um
  pulo desfeito), volta a ser pulada só se o período está pago ou devido em outra
  data; um pulo sozinho não basta.
- Um pulo só conta se a data pulada estava na agenda do próprio recorrente logo
  antes da mudança: uma semana pulada de uma agenda semanal anterior não conta.
  Um pulo posterior ao fim também não conta enquanto o período dele tem uma data
  pendente posterior ao fim.
- Uma ocorrência agendada ou falha com data anterior ao início novo ou posterior
  ao fim não é devida e não conta como período tratado, mesmo que tenha sido
  movida. A posterior ao fim ainda cobre uma data nova que também fica depois do
  fim, para que tirar o fim não cobre o período duas vezes.
- Uma data pendente posterior ao fim vira `SKIPPED` quando o período dela passa a
  estar pago, ou devido em uma data até o fim (na agenda nova de mesma cadência ou
  que passa a ser mensal). Só encerrar o recorrente não a pula.
- Cadência nova em um recorrente com histórico (alguma ocorrência que permanece):
  as datas novas dos 30 dias antes de hoje nascem `SKIPPED`. Sem histórico, nada
  é criado e o recorrente continua podendo ser excluído. Uma data só agendada e
  posterior ao fim não é histórico. Já uma data que a pessoa devolveu (desfazendo
  o pulo ou o vínculo) fora da agenda antiga é histórico.
- Se a cadência nova é mensal, a data nova do mês corrente e de cada mês
  posterior também nasce `SKIPPED` quando o mês já tem ocorrência lançada,
  estornada, falha, devida ou movida. Uma pulada não conta.
- Quando o recorrente passa a ser ou continua mensal e a agenda muda, cada mês
  fica com uma só data devida (`SCHEDULED` ou `FAILED`), a mais antiga, e as
  demais de hoje em diante ficam `SKIPPED` (as anteriores a hoje estão atrasadas
  e continuam com a pessoa).
- As demais datas passadas seguem pendentes: a pessoa decide.

Criar um recorrente automático com início no passado continua lançando desde o
início.

## Motor de materialização

Um único caminho idempotente (`OccurrenceMaterializer.attempt`) usado por
execução manual, retry, processamento automático e catch-up. O serviço é
**owner-explícito** (recebe `userId`) — o processamento em segundo plano nunca
emula uma requisição autenticada.

Executar uma ocorrência e mudar o recorrente (inclusive a data final) esperam um
pelo outro, porque os dois travam primeiro o recorrente: nada é lançado depois de
um fim já gravado, e a edição não apaga a ocorrência de um lançamento que acabou
de ser feito. A execução automática também respeita uma pausa, uma troca para
manual ou uma nova data gravada no mesmo instante, sem lançar nem marcar falha.
Vale o mesmo para um novo início da automação; uma ocorrência que falhou nesse
intervalo continua `FAILED`, para nova tentativa manual. Só conta em `failed` a
falha de negócio da própria tentativa, e um recorrente excluído durante o
processamento é ignorado, sem interromper os demais.

Na tela, a pergunta de "Executar" e de "Tentar de novo" (numa data que falhou) diz
o valor atual do recorrente, na moeda dele, e a conta ou o cartão (no parcelado, o
total), e avisa, quando a data é anterior a hoje, que o valor daquela data pode ter
sido outro (um recorrente somente de planejamento mantém a pergunta sem valor).

Sequência por tentativa, em transação própria (`REQUIRES_NEW`):

0. trava o recorrente e lê dele o fim e o destino;
1. trava a identidade (`SELECT … FOR UPDATE`) ou a cria;
2. valida o estado (só `SCHEDULED`/`FAILED` são materializáveis);
3. valida o destino atual e cria o artefato pelas regras do domínio dono —
   transações passam pelas regras compartilhadas; compras de cartão usam
   `CardPurchaseService` (limite, trava do cartão, ciclo de fatura, alocador de
   parcelas — nada é reimplementado);
4. vincula o artefato e marca `MATERIALIZED`, atomicamente.

Falha de negócio (ex.: limite insuficiente) desfaz **tudo** da tentativa — sem
compra órfã, sem parcela parcial, sem mutação de fatura — e é registrada em
transação separada como `FAILED` com código e mensagem segura (300 chars).

**Proteção contra corrida em camadas**: trava pessimista da identidade →
constraint única `(commitment_id, scheduled_date)` → índices únicos parciais
nos vínculos de artefato (`uq_..._transaction`, `uq_..._purchase`). Provado por
teste de integração com dois processadores concorrentes em banco real.

## Processamento automático e catch-up

`DueOccurrenceScheduler`: primeira execução 1 minuto após o boot (catch-up de
downtime), depois a cada 6 horas (`finora.recurring.processing-interval`).
Como as identidades derivam do **calendário** (nunca de ticks do scheduler), a
primeira execução após qualquer downtime reencontra naturalmente tudo o que
venceu offline.

- Usuários são processados independentemente; a falha de um não bloqueia outro.
- Cada ocorrência roda em transação própria — um backlog grande não segura uma
  transação gigante nem para na primeira falha.
- `POST /api/commitments/process-due` dispara o mesmo motor para o usuário
  autenticado (uso determinístico em testes e recuperação operacional). Os
  testes de integração desligam o scheduler
  (`finora.recurring.auto-processing.enabled=false`) e dirigem o processamento
  explicitamente.

### Ocorrência movida e fim da recorrência

Reagendar não muda a que período a ocorrência pertence: vale a data agendada
(`scheduled_date`), não a efetiva.

- O processamento automático só lança data agendada entre o horizonte da
  automação (o mais tarde de `start_date` e `automation_from`, ver
  [mudar o recorrente](#mudar-o-recorrente-não-lança-o-passado)) e `end_date`,
  inclusive.
- Agendada depois do fim: não é lançada nem marcada `FAILED`, sai das listas de
  próximos e da previsão, e `materialize`/`retry` respondem
  `OCCURRENCE_DATE_INVALID`. A linha continua no histórico; sem o fim, ou com um
  fim posterior, ela volta a valer (salvo se uma mudança de agenda a deixou
  `SKIPPED`).
- Uma linha que já estava `FAILED` e ficou depois do fim não é contada como falha
  (`failedOccurrences`, no recorrente e no painel).
- A resposta da ocorrência diz isso em `afterEnd` (com `confirmationDue`
  falso). Na tela, a linha pendente mostra "Depois do fim do recorrente"; se foi
  movida (a data efetiva difere da agendada), "Data original depois do fim do
  recorrente", porque a data que aparece na linha pode ser anterior ao fim. Nos
  dois casos vem a data do fim entre parênteses, quando conhecida. Ela não
  oferece ações; a pulada não oferece "Reativar". Lançada ou vinculada, ela
  continua podendo ser desfeita.
- Agendada até o fim e movida para depois dele: é uma conta devida e é lançada no
  dia novo.
- Atrás do horizonte: só a execução manual lança.

Transações e compras já lançadas dessa forma antes desta regra ficam como estão:
nada é apagado nem alterado, e não há migração.

## Estorno

`POST .../reverse` desfaz uma ocorrência materializada **exatamente uma vez**:

- destino conta: a transação gerada é desvinculada e apagada (saldo restaurado);
- destino cartão: usa o cancelamento do próprio domínio de cartões — fatura
  liquidada bloqueia o estorno com o erro do domínio de cartões. O cartão é o da
  compra, mesmo que o recorrente tenha mudado de destino depois;
- a ocorrência fica `REVERSED` (terminal): o processamento automático não a
  recria e um segundo estorno é rejeitado (`OCCURRENCE_NOT_MATERIALIZED`).

Não há orfanamento silencioso: o vínculo ocorrência↔artefato é limpo na mesma
transação do desfazimento.

A resposta da ocorrência também traz `purchaseCardId`, o cartão em que está a
compra (nulo sem compra), lido numa consulta só para a lista toda. Os links da
tela abrem esse cartão, e não o destino atual do recorrente.

## Já está lançado (V19)

Uma conta que a pessoa já registrou (digitada ou importada do extrato) pode ser
vinculada à ocorrência. Nada é criado, o lançamento não é alterado e nada é
vinculado sem confirmação. A ocorrência fica `MATERIALIZED`, com `transactionId`
ou `cardPurchaseId` e `linked = true`; o lançamento não recebe `commitment_id`.

- `GET .../occurrences/{data}/link-candidates`: lançamentos livres do mesmo
  dono, tipo e moeda, ativos, não gerados pelo app, a até 31 dias da data
  efetiva (compras do cartão quando o destino é cartão). `likely` = valor exato
  a até 7 dias (3 na recorrência semanal).
- `POST .../link` (`transactionId` ou `cardPurchaseId`): só `SCHEDULED` ou
  `FAILED`. Lançamento alheio ou inexistente responde 404.
- `POST .../unlink`: desfaz o vínculo e mantém o lançamento. `reverse`
  recusa ocorrência vinculada, porque apagaria o lançamento da pessoa.

Excluir o lançamento (inclusive ao desfazer importação ou no replay offline),
cancelar ou excluir a compra (por gatilhos no banco, V22) ou desvincular solta a
data. Em recorrente `AUTOMATIC`, mesmo pausado ou encerrado, ela fica `FAILED`
com `OCCURRENCE_ENTRY_REMOVED`, seja qual for o dia: o processamento automático
não a lança de novo, e a pessoa lança, pula ou vincula outro. Nos demais volta a
`SCHEDULED`. Datas soltas antes da V22 ficam como estavam.
Editar o lançamento mantém o vínculo. Vincular exige que o Finora esteja respondendo.

Se o lançamento vinculado for um crédito legado depois convertido em compra no
cartão, o vínculo fica, mas a data sai da soma das contas do mês que vem: o valor
já está nas parcelas do cartão. Desfeita a conversão, ela volta à soma.

Um lançamento quita no máximo uma conta, em qualquer forma que tome: a compra de
cartão convertida de um lançamento já ligado a um recorrente não é oferecida e é
recusada com `OCCURRENCE_LINK_ENTRY_TAKEN`. Pagamento de fatura não cria
lançamento, então nunca é candidato.

Uma só regra, na API, decide se a ocorrência é uma pergunta a confirmar:
pendente (`SCHEDULED` ou `FAILED`), do vencimento passado até a antecedência dos
avisos da pessoa, com lançamento provável (o passado de "só projeção" fica de
fora). A resposta vem em `confirmationDue`, e a tela apenas a lê. Nos eventos ela
vale antes dos ramos de falha, atraso e vencimento: gera
`RECURRING_CONFIRM_POSTED` (informativo, "já está lançado?"), que segue a
preferência de recorrentes. Executar mesmo assim continua possível.

## Tela Recorrentes

`/commitments` é uma lista com a conta escolhida ao lado (arranjo em
[design/DESIGN.md](design/DESIGN.md)). As ocorrências e todas as suas ações ficam
nesse painel, numa região chamada "Ocorrências de <descrição>".

- Só a exceção leva palavra: "Falhou", "Atrasada", "Pausada" ou "Encerrada".
  Uma conta ativa sem exceção não leva nenhuma, porque a tela não tem como
  provar que nada está devendo.
- "Falhou" vem de `failedOccurrences`.
- "Atrasada" vem de `GET /api/forecast?days=30`: um evento com o mesmo
  `commitmentId` e `dueStatus = LATE` (a data mostrada é o `dueDate`, e a
  ocorrência marcada é a do `scheduledDate`). Só a pausa retira a marca: a conta
  já encerrada que ficou devendo continua em "Precisa de você". Sem essa
  resposta, a lista funciona sem a marca e avisa que não verificou os atrasos. A
  previsão não traz atrasos de mais de 30 dias, então eles também não são
  marcados aqui.
- "Ativos" segue a próxima data (`nextDueDate`), sem data no fim, e o nome no
  empate.
- Com a cópia offline, escolher uma conta continua permitido (só lê); as ações
  que gravam ficam desabilitadas.
- Sem resposta da API, o que nunca foi lido (as datas do escolhido ou os
  próximos 2 meses) aparece como indisponível, com "Tentar novamente", em vez de
  ficar carregando. O que já foi lido continua na tela.
- O painel tem "Voltar aos próximos 2 meses", que desfaz a escolha.

## Listas de próximos

`GET /api/commitments/upcoming` e `upcomingCommitments` do dashboard seguem a
ocorrência, não só o calendário da definição.

A janela vai de hoje (ou de `from`) até o fim do último mês pedido, contando o
atual: "Próximos 2 meses" termina no fim do mês que vem. Uma conta atrasada não
entra nessas listas nem nos totais: com data agendada há no máximo 30 dias, ela
aparece em "Precisa de você" e na previsão.

Na lista:

- saem as lançadas ou vinculadas (`MATERIALIZED`), as puladas e as estornadas;
- ficam as pendentes (`SCHEDULED` e `FAILED`), também as que estão
  [fora da agenda](#o-que-é-devido-espera-a-pessoa);
- a reagendada aparece na data efetiva (`dueDate`), inclusive quando vem de uma
  data agendada fora da janela, e sai quando é movida para fora dela;
- `scheduledDate` é a identidade da ocorrência para as rotas abaixo;
- os totais somam apenas os itens listados, com o que há a pagar
  (`expenseTotals`; no dashboard, `upcomingExpenseTotals`) separado do que há a
  receber (`incomeTotals`; `upcomingIncomeTotals`), pelo tipo da categoria: os
  dois nunca são somados nem compensados.

`nextDueDate` (lista de definições) segue a mesma regra: é a data efetiva da
primeira ocorrência pendente de hoje em diante.

## API

Todas as rotas são owner-scoped — o identificador de outro usuário se comporta
como inexistente (404).

| Rota | O que faz |
| --- | --- |
| `GET /api/commitments` | Lista definições (com destino, modo, próxima data, falhas) |
| `GET /api/commitments/upcoming?from&months` | Ocorrências pendentes da janela ([listas de próximos](#listas-de-próximos)) |
| `POST /api/commitments` · `PUT /api/commitments/{id}` | Cria/edita definição (edição não reescreve histórico) |
| `POST /api/commitments/{id}/pause` · `/resume` · `/end` | Pausa, retoma, encerra (fim = hoje) |
| `DELETE /api/commitments/{id}` | Exclui; com histórico executado, orienta pausar/encerrar |
| `GET /api/commitments/{id}/occurrences?from&to` | Preview calculado + estado persistido (máx. 24 meses) |
| `GET /api/commitments/{id}/occurrences/history` | Histórico persistido paginado |
| `POST .../occurrences/{date}/materialize` · `/retry` | Executa (retry usa o mesmo caminho) |
| `POST .../occurrences/{date}/skip` · `/unskip` | Pula / reativa |
| `POST .../occurrences/{date}/reschedule` | Move a data efetiva (identidade imutável) |
| `POST .../occurrences/{date}/reverse` | Estorna o artefato gerado |
| `POST /api/commitments/process-due` | Processa vencidos do usuário autenticado |
| `GET /api/events/due?from&to` | Eventos prontos para notificação (máx. 92 dias) |

### Eventos prontos para notificação

`GET /api/events/due` deriva (nunca persiste) eventos estáveis e deduplicáveis:
recorrente vence em breve / vence hoje / vencido sem execução / falha de
execução; fatura vence em breve / hoje / vencida; e caixa projetado
insuficiente (primeira data negativa do forecast). Cada evento carrega ID
estável, tipo, severidade, data, título, valor, recurso relacionado e rota de
ação no frontend. Este projeto **não envia** notificações — apenas prepara os
dados.

O período vale para a data efetiva de cada ocorrência: a reagendada entra no
feed pela data nova, mesmo que a data agendada esteja fora da janela, e sai
quando é adiada para depois dela. Antecipada para antes da janela, continua no
feed, na data nova, enquanto a data agendada estiver dentro: conta sem resposta
não silencia. O ID continua usando a data agendada.

## Limitações conhecidas

- Sem fim de recorrência por "número de ocorrências" (apenas por data).
- Preview limitado a 24 meses; feed de eventos a 92 dias.
- Compromissos legados `CREDIT` migram por
  `POST /api/commitments/{id}/legacy-card-mapping`: o alvo passa a ser um
  cartão real e o mapeamento também avança `automation_from` (para hoje), o que
  impede qualquer retroativo: ocorrências históricas ficam intocadas. Ver
  [legacy-credit-conversion.md](legacy-credit-conversion.md).
- No anual, um ano já pago ou devido cuja data nova ainda está por vir não impede
  essa data. Confira e pule.
- Ao pular uma data, mudar para semanal, voltar a mensal em outro dia e desfazer o
  pulo, a data antiga e a nova contam as duas no mesmo mês. Confira e pule.
- Datas devidas que uma gravação anterior já apagou não voltam.
- Um mês some quando o início novo passa de uma data que a pessoa tinha movido
  (por exemplo, 01/04 movida para 10/04, vencimento mudado para 30 e depois início
  para 12/04): 30/04 fica na lista de datas do recorrente como pulada, e o pulo
  pode ser desfeito.
- O valor da definição é único — sem valores variáveis por ocorrência.
