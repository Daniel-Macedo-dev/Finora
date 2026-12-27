# Previsão de caixa (forecast)

Previsão **determinística** de movimentação futura de dinheiro. O forecast
modela *movimento de caixa*, não reconhecimento de despesa — a distinção que o
domínio de cartões estabeleceu permanece:

```text
parcela de cartão   = reconhecimento de despesa no mês da fatura
pagamento de fatura = redução de caixa bancário, nunca uma segunda despesa
```

## Entradas (combinadas sem contagem dupla)

1. **Saldo de abertura** — saldos derivados das contas ativas até hoje
   (transações + pagamentos de fatura com data até hoje).
2. **Transações futuras reais** — lançamentos já registrados com data após
   hoje (`ACTUAL_TRANSACTION`). Transações **financeiramente inativas**
   (crédito legado com conversão ativa) ficam de fora em todas as camadas —
   saldo de abertura inclusive: a despesa vira caixa apenas pela fatura da
   compra gerada, uma única vez
   ([legacy-credit-conversion.md](legacy-credit-conversion.md)). Lançamento de
   conta arquivada também fica de fora, como o saldo dela; lançamento sem conta
   continua na lista, como sem conta.
3. **Ocorrências recorrentes de conta não materializadas**
   (`RECURRING_ACCOUNT_OCCURRENCE`) — até `fim`, incluindo as que vencem hoje e
   as vencidas que nunca foram lançadas:
   - vencida ou vencendo hoje → entra **datada de hoje** (como a fatura vencida),
     uma única vez, na própria moeda, receita e despesa;
   - vencida só conta se a data **agendada** for de no máximo 30 dias atrás
     (inclusive). O sincronizador de notificações usa a mesma duração
     (`DueEventService.OVERDUE_LOOKBACK_DAYS`), mas conta a partir da data
     efetiva (e mantém a movida para antes da janela enquanto a agendada estiver
     nela), enquanto a previsão conta a partir da agendada;
   - ocorrência movida cuja data agendada é posterior ao fim da recorrência →
     ignorada;
   - compromisso só de projeção com data efetiva anterior a hoje é histórico e
     não conta (vencendo hoje, conta);
   - materializada → aparece pelo artefato real, nunca pela projeção;
   - pulada ou estornada → excluída (não é reintroduzida silenciosamente);
   - reagendada → vale a data efetiva (futura: aparece nela; hoje ou antes:
     entra hoje);
   - com falha → continua esperada (o valor ainda deve acontecer).
4. **Faturas de cartão em aberto** (`CARD_INVOICE`) — o saldo em aberto
   (parcelas + ajustes − pagamentos liquidados) reduz caixa **na data de
   vencimento da fatura**; fatura vencida e em aberto é pagável imediatamente
   (impacta caixa hoje). Pagamentos estornados restauram a projeção.
   - **Pagamento de fatura com data futura** (`CARD_INVOICE_PAYMENT`): já
     reduziu o em aberto da fatura e reduz o caixa da conta pagadora **na data
     do pagamento** (depois de hoje e até `fim`), uma única vez, contado em
     `invoiceOutflows`. Pagamento de conta arquivada fica de fora, como o saldo
     dela.
5. **Compras recorrentes de cartão projetadas**
   (`PROJECTED_RECURRING_CARD_PURCHASE`) — cada compra ainda não materializada
   (futura, de hoje ou vencida, pelas mesmas regras do item 3) é dividida pelo
   **alocador real de parcelas** e colocada no mês de referência do **ciclo
   real de fatura**, tendo como data de compra a data efetiva da ocorrência (a
   mesma que a materialização registra). O vencimento de cada parcela é o salvo
   na fatura daquele cartão e mês, se ela já existe; senão, o calculado com os
   dias atuais do cartão. Parcela que vence hoje ou já venceu entra datada de
   hoje, ou da compra, se ela for posterior; parcela com vencimento depois de
   `fim` fica de fora. A compra em si nunca subtrai caixa antes do vencimento
   da fatura. Linhas de fatura existentes contêm
   apenas cobranças materializadas, então as duas fontes nunca se sobrepõem.

Uma ocorrência vinculada a um lançamento já registrado ("já está lançado") conta
só pelo lançamento. Enquanto a pessoa não confirma, a conta pendente continua na
previsão, mesmo havendo um lançamento provável, e o saldo daquela moeda sai
marcado como provisório.

## O que cada evento diz sobre a conta

`date` é quando o dinheiro se move: o que já venceu entra em hoje; na parcela
projetada, é a maior data entre hoje, `dueDate` e a data efetiva da compra. Os
campos abaixo completam a resposta, para que a tela não recalcule regra de dinheiro:

- `dueDate`: o vencimento real. Ocorrência de conta: a data efetiva (a
  reagendada, se houve reagendamento). Fatura: o vencimento da fatura. Compra
  recorrente projetada: o vencimento salvo da fatura daquele cartão e mês de
  referência, se ela já existe (é nela que a compra vai cair, mesmo que os dias
  do cartão tenham mudado depois); senão, o do ciclo calculado. Lançamento: a
  data em que ocorreu.
- `dueStatus`: `dueDate` comparado com hoje (`Clock` da API): `LATE`,
  `DUE_TODAY` ou `AHEAD`.
- `scheduledDate`: a identidade da ocorrência usada em
  `/api/commitments/{id}/occurrences/{data}/...`. Preenchida nas ocorrências de
  conta e nas compras projetadas; `null` em faturas, pagamentos de fatura e
  lançamentos.
- `likelyRecorded`: pode já haver um lançamento igual. É a mesma regra de
  `confirmationDue`
  ([recurring-automation.md](recurring-automation.md#já-está-lançado-v19)):
  ocorrência pendente, do vencimento passado até a antecedência dos avisos da
  pessoa, com lançamento provável. Sempre `false` em faturas, pagamentos de
  fatura e lançamentos.

## Saldo provisório

Cada entrada de `byCurrency` diz se o seu saldo conta uma conta que talvez já
esteja lançada. Os três primeiros campos se referem ao saldo no **fim** do
horizonte (`closingBalance`), não ao de hoje:

- `provisional`: há ao menos uma;
- `likelyRecordedCount`: quantas contas distintas (recorrente + data
  agendada). Uma compra em N parcelas conta uma vez;
- `likelyRecordedTotal`: o líquido desses eventos dentro desse saldo final,
  com o mesmo sinal de `amount` (só as parcelas dentro do horizonte);
- `provisionalFrom`: a `date` do primeiro evento assim. Os fechamentos dessa
  data em diante são provisórios; os anteriores, não. `null` quando o saldo não
  é provisório. Uma conta atrasada entra hoje; uma compra no cartão, na `date`
  da primeira parcela.

Só contam eventos que movem o saldo: os sem conta ficam de fora, mesmo com
`likelyRecorded`. Sem essas contas: `false`, `0` e zero. O filtro por conta vale
naturalmente, e uma moeda provisória não marca as outras. Os saldos não mudam
por causa da marca. Ela some quando a ocorrência é vinculada, pulada ou
lançada.

## Contas atrasadas

Cada entrada de `byCurrency` também diz quanto está atrasado naquela moeda, para
que a tela não some dinheiro:

- `lateCount`: quantas contas distintas com `dueStatus` `LATE` tiram dinheiro.
  Uma conta é uma ocorrência recorrente (recorrente + data agendada, inclusive a
  compra projetada no cartão) ou uma fatura (`invoiceId`). Várias parcelas ou
  linhas da mesma conta contam uma vez;
- `lateTotal`: a soma de todos os eventos `LATE` dessas contas, com o mesmo
  sinal de `amount` (negativo). Parcela da mesma compra que ainda não venceu não
  entra.

Aqui, ao contrário do saldo provisório, as contas sem conta (`unassigned`) também
contam, assim como as marcadas com `likelyRecorded`. Fatura paga em parte entra
com o que ainda está em aberto; receita atrasada não é conta atrasada. A conta
sai dos dois campos quando é paga, pulada ou reagendada para uma data futura. O
filtro por conta vale aqui também. Sem atraso: `0` e zero.

Os dois campos contam só o que está na previsão: uma ocorrência recorrente
atrasada, agendada há mais de 30 dias, não aparece nela e não entra. Faturas não
têm esse limite.

Cópias offline antigas não têm os campos novos; por isso são opcionais nos tipos
do frontend.

## Exclusões deliberadas

Itens de desejo, limites de orçamento, metas e sugestões da análise de compra
são **intenções ou limites**, não eventos de caixa agendados — nunca entram.
Nenhum modelo probabilístico ou pontuação opaca: toda linha é explicável por
uma fonte determinística (`source` estável em cada evento).

## Atribuição de conta e fluxos "sem conta"

- Saída de fatura usa a **conta padrão de pagamento** do cartão quando
  configurada (e não arquivada); caso contrário o fluxo é **sem conta**
  (`unassigned`) — nunca se escolhe outra conta arbitrariamente.
- Recorrente somente-planejamento (sem destino) é sempre sem conta.
- Ocorrência recorrente (despesa ou receita) com destino em conta arquivada
  continua na lista como **sem conta**, sem `accountId` nem `accountName`: a
  conta a pagar ou a receber continua existindo, só a conta de destino é que
  saiu. Ao reabrir a conta, ela volta a mover o saldo, assim como os
  lançamentos futuros dela.
- Fluxos sem conta são divulgados separadamente
  (`unassignedInflows`/`unassignedOutflows`) e **nunca alteram um saldo** —
  aparecem na lista de eventos com a marcação "sem conta definida".

## Saída

`GET /api/forecast?days&accountId` (padrão 90 dias, máximo 730 / 24 meses;
filtro opcional por conta ativa do usuário):

### Partição por moeda

Um saldo corrente só significa alguma coisa em **uma** denominação. Somar reais
com dólares num único saldo projetado seria o número mais acionável — e mais
errado — que o produto poderia mostrar a alguém decidindo se pode gastar.

Por isso a previsão roda **uma corrida independente por moeda**, numa única
passagem ordenada. Cada moeda tem seu próprio saldo de abertura, sua própria
série, seu próprio menor saldo e sua própria primeira data negativa. Um saldo
negativo em USD nunca marca o saldo em BRL.

`byCurrency` é sempre a resposta autoritativa. Cada entrada traz:

- `currency`;
- `openingBalance`;
- `income`;
- `accountExpenses`: todas as saídas em conta do horizonte, recorrentes
  previstas e lançamentos com data futura; as faturas ficam em
  `invoiceOutflows`, com os pagamentos de fatura com data futura e as compras
  recorrentes no cartão, e o que não tem conta fica em `unassignedOutflows`;
- `invoiceOutflows`;
- `closingBalance`;
- `lowestBalance` e `lowestBalanceDate`;
- `firstNegativeDate` (`null` se nunca);
- `unassignedInflows` / `unassignedOutflows`;
- `assignedEventCount`;
- `months` (entradas, saídas, líquido, saldo ao fim do mês);
- `provisional`, `likelyRecordedCount`, `likelyRecordedTotal`,
  `provisionalFrom` (ver [Saldo provisório](#saldo-provisório));
- `lateCount` e `lateTotal` (ver [Contas atrasadas](#contas-atrasadas)).

### Escalares legados

Os campos escalares ao lado (`openingBalance`, `closingBalance`,
`lowestBalance`, `firstNegativeDate`, `projectedIncome`, …) são o contrato
anterior ao multi-moeda, mantidos para clientes e cópias offline que já têm esse
formato. Eles são preenchidos **apenas quando a previsão é homogênea**, com
`currency` nomeando a denominação. Uma previsão mista deixa todos eles nulos —
nunca envia um valor misto só para manter um campo não-nulo.

Uma previsão **filtrada por conta** é homogênea por construção: ela contém
exatamente os eventos que liquidam na moeda daquela conta, então todos os
escalares continuam disponíveis, em `currency`.

### Moeda de cada evento

Cada evento carrega a moeda derivada do **recurso de origem**, nunca da
requisição:

| Origem | Moeda |
| --- | --- |
| lançamento com conta | moeda do lançamento (FK garante que é a da conta) |
| lançamento sem conta | moeda do próprio lançamento |
| ocorrência recorrente de conta | moeda do compromisso |
| compromisso só de projeção | moeda do compromisso |
| fatura de cartão | moeda do cartão |
| compra recorrente projetada | moeda do cartão |

`balanceAfter` é o saldo **daquela moeda** depois do evento.

No mesmo dia as saídas contam antes das entradas, como na
[análise de compra](purchase-analysis.md), de modo que o menor saldo e a primeira
data negativa não dependem do nome dos lançamentos.

Uma transferência entre contas próprias (o par definido na
[análise de compra](purchase-analysis.md), aqui também entre ocorrências
recorrentes) não move o saldo corrido nem, portanto, o menor saldo, a primeira
data negativa ou o alerta de caixa: as duas pontas seguem na lista e nos totais,
e com o filtro por conta a saída aparece normalmente.

### Saída

- eventos diários ordenados, cada um com fonte, moeda, conta, vínculos
  (transação, recorrente, fatura, cartão), `balanceAfter` (`null` em eventos
  sem conta, que não movem saldo nenhum), `dueDate`, `dueStatus`,
  `scheduledDate` e `likelyRecorded`;
- `byCurrency` com um resumo completo por moeda;
- escalares legados quando homogêneo.

## Frontend

- **Página Previsão** (`/forecast`): horizonte (30/90/180/365 dias), filtro por
  conta (que mostra a moeda de cada conta) e, com mais de uma moeda, uma aba por
  moeda; a nota de que os valores não são convertidos acompanha as abas. Tudo o
  que vem abaixo é **de uma moeda só**:
  - o alerta de saldo negativo e a frase com o menor saldo e a data (a única
    cifra grande da página), com o saldo de hoje e o do fim;
  - logo abaixo, a curva de saldo, o maior elemento da primeira tela (Recharts,
    um eixo por denominação, com nome acessível). A altura acompanha a da janela
    (36% dela, entre `12rem` e `24rem`). Clicar num ponto, ou chegar a ele pelas
    setas e apertar Enter, leva ao mês. Nela:
    - o menor saldo é um ponto cheio com "Menor", o valor e a data (com o ano em
      horizontes de mais de 200 dias). O saldo do fim é um ponto vazado. Quando a
      linha termina no próprio menor saldo, desde qualquer ponto do horizonte, só
      o rótulo do menor é escrito. Uma data do menor saldo inválida não põe
      "Menor" na curva, e o fim fica como nos demais casos;
    - quando o menor saldo é negativo, o eixo inclui o zero, traçado em linha
      cheia com o nome "Saldo zero", e a área entre ele e a curva abaixo dele é
      listrada: a diferença não depende só da cor. O nome vai para a outra ponta
      (ou o outro lado) da linha quando o lugar de sempre tem a curva, um ponto
      ou o rótulo do menor. Se os quatro cantos tocam algo, fica num canto livre
      de pontos e rótulos, mesmo que a curva passe por ele;
    - os rótulos têm prioridade: "Menor", depois "Saldo zero", depois o valor do
      fim, e cada um se ajeita em volta dos anteriores. O valor do fim é escrito
      junto do próprio ponto (afastado no máximo cerca de uma largura do rótulo),
      fora da curva e dos outros rótulos. Sem lugar assim, "Saldo zero" passa a
      outro canto livre; se ainda não houver, o valor fica fora da curva, pois a
      frase acima do gráfico já o diz. Com o texto ampliado, ele continua no
      próprio ponto e pode ficar sobre a curva, com contorno;
    - os maiores eventos têm o valor compacto escrito, com o nome ao passar o
      mouse, onde houver lugar livre;
    - o eixo desce um pouco além do último degrau, inclusive abaixo de zero,
      quando falta lugar para o rótulo sob o menor ponto, e nenhum rótulo passa da
      linha das datas. Isso é só desenho: nenhum valor é calculado.
  - os totais do período e o aviso de fluxos sem conta;
  - o livro: primeiro as atrasadas (`dueStatus` `LATE`), cada uma com o
    vencimento (`dueDate`), sob "Atrasadas listadas" com `lateCount` e
    `lateTotal`; só com receita atrasada o título é "Em atraso", sem número.
    Depois os meses, com `inflows`, `outflows` e `endBalance` de `months` no
    próprio cabeçalho, e cada evento com o saldo depois dele. O mês em que as
    atrasadas listadas acima contam (o `date` delas) as conta à parte no
    cabeçalho ("6 eventos, mais 3 atrasadas acima"; sem outras linhas, "3
    atrasadas acima"). Um evento repetido no mês é uma linha que abre, diz até
    quando vai ("4 vezes, até 28/01") e não tem saldo enquanto fechada. A linha
    de um evento não escreve a fonte "Recorrente projetado", e a data de uma
    atrasada é "venceu dd/mm", sem repetir "atrasada";
  - a conta, pela lista na tela (a moeda da aba e o filtro): com eventos de
    duas contas ou mais, toda linha com conta a nomeia, inclusive as séries e
    as atrasadas. Com eventos de uma só, ou com a conta filtrada, nenhuma
    nomeia. Sem filtro, essa única conta é dita no topo da lista ("Tudo em
    <conta>.") quando a pessoa tem outra conta aberta ou a lista de contas não
    carregou; se houver linha sem conta, a frase a excetua ("Tudo em <conta>,
    salvo o que está sem conta definida."). "sem conta definida" fica sempre na
    própria linha;
  - na mesma linha do topo, só quando há um evento
    `RECURRING_ACCOUNT_OCCURRENCE` na lista: "Linha sem origem escrita é a
    previsão de um recorrente, não um lançamento.";
  - duas marcas em palavras, cada uma uma vez na lista, no lugar da palavra
    "saldo" da linha: "menor saldo" no primeiro evento, na ordem da API, com
    `date` igual a `lowestBalanceDate` e `balanceAfter` igual a
    `lowestBalance`; "primeiro saldo negativo" no primeiro com `date` igual a
    `firstNegativeDate` e `balanceAfter` negativo, só quando `openingBalance`
    não é negativo. No mesmo evento, "menor saldo, primeiro negativo". Uma
    marca que diz "negativo" não é seguida da palavra outra vez. Numa série
    fechada, a linha leva a marca com a data ("menor saldo em 28/01"), sem
    valor; aberta, a marca passa para a ocorrência. Sem evento que corresponda,
    não há marca;
  - "já lançado?" marca `likelyRecorded`. Uma linha no livro, antes do primeiro
    evento em `provisionalFrom` ou depois, diz a data e o motivo dos saldos
    provisórios; a resposta mostra "provisório" no máximo uma vez, e os demais
    saldos provisórios o dizem só ao leitor de tela. Sem os campos de atraso e
    de saldo provisório (cópia offline antiga), nada disso aparece.

  A web não soma nem calcula mínimos: todo valor é o que a API mandou, e as
  marcas só comparam a data e o saldo de cada evento com os do resumo.
- **Extrato** (`/dashboard`, `features/home`): a primeira tela. Diz em frase
  quanto há e se cobre os próximos 30 dias, mostra as contas que esperam
  resposta (uma linha cada, que abre com a resposta e o desfazer), o dia de hoje
  e o que vem pela frente, dia a dia, com o saldo depois de cada evento. Os
  saldos vêm da API; depois de uma leitura que falhou, o saldo previsto antigo
  não é mostrado, e entre uma gravação e a leitura nova a tela diz que está
  atualizando. A linha das contas atrasadas usa `lateCount` e `lateTotal` do
  resumo de cada moeda, campos opcionais: a web não soma, e sem eles a linha não
  mostra número. "Desfazer" de uma conta lançada estorna o
  lançamento, e o estorno é definitivo: a data não volta a esperar resposta.
  A tela dá nome aos dois saldos (o que está nas contas e o fechamento de hoje)
  e, mesmo com a cópia offline de 90 dias, fala só dos próximos 30. Numa compra
  recorrente no cartão, o botão diz a compra inteira, as parcelas e o cartão, e
  não há "Vou pagar em": remarcar moveria a compra, não o pagamento. Um
  pagamento de fatura só conta como registrado se a fatura mostrar um pagamento
  que não existia antes do envio. Numa conta que talvez já esteja lançada, a linha
  não lança nada antes de a busca por lançamentos iguais responder, também depois
  de desfazer uma ligação; se ela falhar, diz isso e oferece conferir de novo. Quando
  a conta de destino foi arquivada, a linha não oferece lançar e aponta para
  Recorrentes.
- **Resumo do mês** (`/month-summary`): não mostra previsão. A tela olha para
  trás: uma frase sobre o mês e uma grade dos seis meses até ele (entrou, saiu,
  sobrou e categorias), lida do relatório anual. O relatório só responde até o
  ano corrente: um mês de um ano seguinte aparece como "Ainda sem comparação"
  (diferente de "—", que é mês sem lançamento), esse ano nunca é pedido à API e,
  se nenhum dos seis meses puder ser comparado, uma linha substitui a grade. O
  que vem pela frente fica na tela inicial e em `/forecast`.

## Limitações conhecidas

- O forecast considera apenas contas não arquivadas do usuário.
- Uma conta paga e registrada à mão, como lançamento comum, é **contada duas
  vezes** até ser vinculada: a ocorrência continua pendente. Vincular ("já está
  lançado") ou pular resolve. O saldo provisório avisa só quando a regra acha um
  lançamento provável (valor exato e data próxima).
- Ocorrência não lançada com data agendada há mais de 30 dias deixa de entrar,
  mesmo que ainda não tenha sido paga.
- As datas passadas são recalculadas pela definição **atual** do recorrente.
  Criar um recorrente com início no passado, ou mudar o dia de vencimento, pode
  fazer aparecer como vencida uma data que não está registrada como lançada.
  Isso vale também para o crédito legado recém-associado a um cartão: o limite
  da automação (só dali em diante) não se aplica à previsão nem aos avisos.
- Não há intervalo de confiança nem cenários — uma única projeção
  determinística baseada nos dados atuais.
- Compras avulsas futuras de cartão ainda não registradas obviamente não
  aparecem; apenas faturas existentes e recorrentes projetados.
- **Não existe saldo consolidado entre moedas.** Isso exigiria cotações, que o
  Finora deliberadamente ainda não tem. Uma moeda com saldo de abertura zero e
  nenhum evento não gera série, para que um usuário só em BRL continue vendo
  exatamente uma.

## Uso pela central de notificações

O feed `GET /api/events/due` expõe `sourceKey`, estável entre
próximo/hoje/vencido. O sincronizador reutiliza o mesmo `DueEventService` para
um usuário confiável, sem duplicar cálculos financeiros. Consulte
[notifications.md](notifications.md).

Todo evento do feed carrega `currency`, a moeda do recurso de origem — o
compromisso, o cartão que emite a fatura, ou a série daquela moeda na previsão.
Nunca a moeda base do usuário.

O risco de caixa deixou de ler os campos escalares da previsão. Eles só existem
para o caso homogêneo e ficam **todos nulos** assim que aparece uma segunda
moeda, de modo que ler o escalar significava que um usuário com contas em duas
moedas não recebia alerta nenhum — nem na moeda que estava acabando. O feed lê
`byCurrency` e emite um evento por moeda cuja `firstNegativeDate` existe, cada
um com a sua data e o seu menor saldo:

- `sourceKey`: `FORECAST:INSUFFICIENT_CASH:{moeda}`;
- `id` legado: `INSUFFICIENT_CASH_PROJECTED:{moeda}:{data}` — duas moedas podem
  ficar negativas no mesmo dia, e ids iguais tornariam a ordenação instável.

A chave legada `FORECAST:INSUFFICIENT_CASH` não é reaproveitada por nenhuma
moeda: ela vinha do escalar, que também podia ser de uma previsão homogênea em
dólares, então a denominação dela é desconhecível.
