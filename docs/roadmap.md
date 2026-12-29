# Roadmap

O que **não** está na primeira release, em ordem aproximada de valor. Nada aqui é
promessa de implementação — é direção.

> Autenticação e multiusuário foram **concluídos** — identidade, sessões
> server-side, posse por usuário e isolamento completo. Ver
> [security.md](security.md).
>
> Cartões de crédito e ciclo de fatura foram **concluídos** — cartões com limite,
> faturas determinísticas, parcelamento exato em centavos, pagamentos com estorno
> e integração com orçamentos/dashboard/análise. Ver
> [credit-cards.md](credit-cards.md).
>
> Automação de recorrentes e previsão de caixa foram **concluídas** — definições
> semanais/mensais/anuais com destino em conta ou cartão, ocorrências com
> identidade estável e ciclo de vida completo (executar, retry, pular,
> reagendar, estornar, pausar, encerrar), materialização idempotente com
> catch-up, previsão determinística com caixa de fatura no vencimento e eventos
> prontos para notificação. Ver [recurring-automation.md](recurring-automation.md)
> e [forecast.md](forecast.md).
>
> Conversão assistida de crédito legado foi **concluída** — inventário com
> resumo e filtros, assistente com pré-visualização determinística (parcelas
> exatas, faturas, limite e redistribuição mensal), motor atômico idempotente
> sem contagem dupla, estorno auditável com guarda de liquidação, lote
> independente por item e migração de recorrentes legados sem retroativos. Ver
> [legacy-credit-conversion.md](legacy-credit-conversion.md).
>
> Importação de extratos foi **concluída** — upload de CSV/OFX com
> pré-visualização determinística, parser OFX seguro sem XML/XXE, mapeamento
> de colunas assistido para formatos brasileiros, deduplicação em três níveis
> (arquivo, identidade forte, conteúdo), categorização por regras
> determinísticas, confirmação idempotente por item e desfazer auditável. Ver
> [statement-import.md](statement-import.md).
>
> Entrega de notificações foi **concluída** — caixa persistente owner-scoped,
> revisões de ciclo de vida, preferências, sincronização automática/manual e
> alertas foreground do navegador com privacidade segura por padrão. Ver
> [notifications.md](notifications.md).
>
> Histórico de preços dos itens de desejo foi **concluído** — snapshots manuais
> owner-scoped, captura de opção, idempotência, correção, resumo, alvo, gráfico e
> histórico paginado, sem coleta externa. Ver
> [wishlist-price-history.md](wishlist-price-history.md).
>
> PWA, instalabilidade e modo offline seguro foram **concluídos** — shell
> instalável, Service Worker sem cache de API e cofre IndexedDB criptografado e
> owner-isolated. Ver [pwa-offline.md](pwa-offline.md).

> Fila de mutações offline, idempotência e resolução de conflitos foi
> **concluída** para os domínios que ela sustenta deliberadamente — CRUD offline
> de transações comuns, orçamentos, metas, itens da lista de desejos, opções de
> compra e observações manuais de preço, com fila criptografada, compactação,
> ordenação por dependência, recibos duráveis owner-scoped, versões otimistas,
> conflitos tipados resolvidos pelo usuário e central de sincronização. Fluxos
> com auditoria própria — extratos, cartões, faturas, recorrentes, aportes,
> execução de compra e captura de preço — continuam exigindo conexão **por
> decisão**, não por omissão. Ver [offline-sync.md](offline-sync.md).

## Estado atual: versão estável

A versão estável do Finora está **entregue**. Duas etapas que estiveram em
andamento foram **concluídas**:

- **Multi-moeda e câmbio.** O núcleo nativo (descrito abaixo) e a etapa de câmbio
  (critérios RF-01 a RF-20: razão de cotações, conversão determinística, totais
  convertidos, relatório anual, exportação dos dados e política de cotação
  antiga), com o E2E e o QA visual de fechamento feitos. Ver
  [multi-currency-core.md](multi-currency-core.md) e o fim desta seção.
- **Passe visual "Caderno".** A linguagem visual redesenhada (um livro-caixa
  moderno: números como texto, filetes, barras rotuladas no lugar de cores soltas)
  foi aplicada à navegação, às telas de acesso, ao painel, aos orçamentos, aos
  cartões e ao relatório anual, com a inspeção visual de fechamento feita. Ver
  [design/DESIGN.md](design/DESIGN.md).

O histórico das fases do núcleo multi-moeda segue abaixo, na ordem em que foram
fechadas.

**Multi-moeda — núcleo nativo.** Concluído. Ver
[multi-currency-core.md](multi-currency-core.md).

Pronto e validado: catálogo fechado de oito moedas com regra de casas decimais
(JPY sem centavos); `V15__multi_currency_core.sql`, que rotulou todo o razão
existente como BRL **sem alterar um único valor numérico**; moeda base por
usuário com bloqueio de troca depois que existem dados; moeda imutável e
integridade de mesma moeda em contas, lançamentos, cartões, faturas, pagamentos
de fatura, compromissos, metas, itens da lista, opções e execução de compra;
`CurrencyTotals`, o total que se recusa a somar moedas diferentes; compatibilidade
da impressão digital das mutações offline anteriores ao multi-moeda; e o sistema
de formatação por moeda no front.

Concluído nesta fase: o contrato de totais passou a separar **duas perguntas**
que antes compartilhavam uma única flag `complete` — se um conjunto é homogêneo
(e portanto tem um total nativo somável) e se ele está inteiramente na moeda base
(e portanto admite uma análise em moeda base). Um razão inteiramente em USD tem um
total real em USD; ele não é uma resposta em BRL. Sobre isso vieram: saldos de
conta agrupados por moeda em `GET /accounts/overview`, com duas consultas
agrupadas no lugar de duas por conta; o painel inteiro sem aritmética mista —
saldos, receitas, despesas, resultado, mês anterior, dívida e limite de cartão e
despesa reconhecida de cartão agora são totais agrupados, a taxa de poupança e a
variação mensal ficam **indisponíveis** quando qualquer operando não está completo
em moeda base, as participações por categoria passam a ser por categoria e moeda,
e a tendência vira uma série homogênea por moeda; e orçamentos com estado
`INCOMPLETE`, que nunca aparecem como saudáveis quando a categoria tem gastos em
outra moeda — o restante e a porcentagem ficam nulos em vez de subestimados.

Também concluído: o **esquema de dados criptografados V3**. O envelope continua
em `VAULT_SCHEMA_VERSION = 2` — nada de PBKDF2, AES-GCM, salt, IV ou formato do
registro mudou — e só o payload dentro do texto cifrado avançou para
`DATA_SCHEMA_VERSION = 3`. A detecção de migração passou a considerar as duas
versões, porque olhando só o envelope um registro V2 com payload V2 era
declarado atualizado. A cadeia V1 → V2 → V3 roda em memória no desbloqueio,
rotula cada formato de query conhecido como BRL (nunca como a moeda base atual),
descarta os derivados que não podem ser consertados e **não toca na fila**: o
payload canônico de uma mutação enfileirada é o que o servidor já resumiu num
recibo. Versão futura falha fechado.

Também concluído: a **previsão por moeda**. O serviço roda uma corrida
independente por denominação numa única passagem ordenada — saldo de abertura,
série, menor saldo, primeira data negativa e resumo mensal separados — e cada
evento carrega a moeda derivada do seu recurso de origem (lançamento,
compromisso ou cartão), nunca da requisição. Uma previsão filtrada por conta é
homogênea por construção e mantém todos os escalares; uma previsão mista deixa
todos eles nulos em vez de enviar um número misto. Um saldo negativo em USD não
marca mais o saldo em BRL. Com isso o painel deixou de esconder o caixa futuro e
passou a mostrar um saldo projetado por moeda.

Também concluído: o **contexto financeiro de compra ciente de moeda** e a
**disponibilidade tipada da análise de compra**. Um contexto paralelo
(`PurchaseFinancialContext`) agrupa caixa, médias históricas, compromissos e
obrigações de cartão pela moeda real de cada valor, com denominadores de média
independentes por moeda e cobertura de moeda base por dimensão. A análise passou
a decidir elegibilidade **antes** de qualquer subtração ou razão: um item
estrangeiro, ou um contexto incompleto em moeda base, devolve
`EXCHANGE_RATE_REQUIRED` — HTTP 200, sem premissas, sem opções e sem `BUY` ou
`WAIT`. Um usuário sem histórico nenhum continua recebendo a análise de caixa de
sempre; um cujo histórico existe só em outra moeda não, porque isso não é
ausência. `FinancialContext` continua existindo apenas para `InsightService`,
cuja migração veio logo depois (ver "Insights cientes de cobertura", abaixo).

**Segurança de moeda e disponibilidade da análise de compra — concluída.** O QA
que faltava fechou a fatia: 11 jornadas Playwright dedicadas
(`purchase-analysis-multi-currency.spec.ts`), a matriz visual de 16 capturas
(dois estados × quatro viewports × dois temas, todas inspecionadas) e as sete
revisões. A auditoria confirmou cada afirmação publicada contra o código, e as
revisões acharam três defeitos reais, todos corrigidos:

- as mensagens em pt-BR da análise disponível eram formatadas com o helper BRL
  obsoleto, então um usuário com moeda base em dólares ou ienes leria os próprios
  valores com `R$` — um valor errado, não um símbolo feio;
- o construtor canônico de `AnalysisResponse` aceitava as combinações que a
  documentação dizia serem impossíveis; agora as recusa;
- o estado indisponível se anunciava como parágrafo, não como cabeçalho, ficando
  fora do sumário da página para quem navega por títulos.

Também entrou a cobertura que faltava: compromissos e obrigações de cartão
agrupados por moeda nunca tinham sido testados em nenhuma das duas direções, e o
teste de disponibilidade enviava uma `referenceDate` que o endpoint ignora — os
cenários estavam presos a meses fixos de 2026 contra o relógio real e teriam
passado pelo motivo errado antes de falhar por data.

Estava em aberto neste ponto, e foi concluído depois: a interface completa de
moeda (seletores, formulários, tela de moeda base) — o QA visual mostrou o efeito
concreto da lacuna: na página de um item em USD os preços fora do painel de
análise ainda saíam com `R$` — e o E2E e o QA visual de fechamento da etapa
multi-moeda inteira. A importação CSV/OFX com `CURDEF` e a moeda nas notificações
fecharam logo em seguida; ver as duas seções abaixo.

O fechamento da fila offline resolveu as duas pendências que a mantinham aberta.

**Ações destrutivas com o cofre bloqueado.** Sair da conta com o cofre bloqueado
apagava a cópia local sem aviso, porque a fila é ilegível enquanto o cofre está
fechado — e, como a chave só vive em memória, qualquer recarregamento leva a esse
estado. A saída anotada aqui antes era um marcador em texto claro no registro
criptografado; ela foi recusada, porque moveria a existência de trabalho pendente
para fora da fronteira de criptografia. O que entrou no lugar é uma regra
conservadora derivada em memória: um cofre que existe mas está bloqueado ou
ilegível é tratado como se pudesse conter alterações não sincronizadas, com duas
confirmações explícitas antes de qualquer exclusão. O formato do cofre continua o
V2, não há contagem nem booleano legível fora do texto cifrado, e um cofre
bloqueado e vazio avisa à toa — falso positivo aceito de propósito. As três
telas capazes de apagar o registro passam pelo mesmo diálogo.

**QA visual.** A suíte de captura foi dividida em quatro grupos por tema, cada um
com sua própria conta e contexto, rerodáveis isoladamente. Os treze estados
exigidos (mais o descarte de uma linha da fila) foram capturados nos quatro
viewports e nos dois temas: **112 capturas, todas inspecionadas**. A inspeção
encontrou e corrigiu seis defeitos reais — rolagem horizontal de 39px na lista de
transações a 390px, contraste do botão destrutivo abaixo de AA no tema escuro,
o sino de notificações caindo sobre o título da página, os controles fixos da
shell cobrindo as ações do cabeçalho e o botão do banner de conexão, e a
comparação de conflito empurrando a coluna da alteração offline para fora da tela
a 390px.

Verificação verde no fechamento desta etapa: backend `test` e `verify`
(**591 testes**, nenhuma falha), lint, typecheck, **292 testes unitários**, build
e verificação de PWA no frontend, `scripts/verify.ps1`, as suítes de regressão
rodadas separadamente (insights, análise de compra, dashboard, orçamentos,
cartões, lista de desejos, previsão e isolamento), as suítes focadas
`insights-multi-currency.spec.ts` (14 de 14) e
`purchase-analysis-multi-currency.spec.ts` (11 de 11), e a suíte E2E completa
(**148 aprovados, 20 pulados** — as suítes visuais, que exigem `VISUAL_QA=1` — e
nenhuma falha). Esses números são os do fechamento daquela fase; as contagens
atuais, inclusive as três falhas conhecidas do E2E, estão em
[testing.md](testing.md).

**Insights cientes de cobertura e remoção do contexto escalar — concluído.**
Os insights eram o último consumidor do `FinancialContext` currency-blind, e
cada regra agregada ali lia números produzidos somando denominações: despesas em
dólar dobradas numa única porcentagem de crescimento contra reais, uma categoria
em reais declarada dominante sobre gastos que o denominador não enxergava,
compromissos em dólar divididos por renda em reais, uma meta em dólar medida
contra a sobra em reais, e um item em dólar declarado viável a partir do caixa em
reais depois de subtrair a reserva de um valor que nunca foi de uma moeda só.
Valores nativos de cartão e fatura saíam com símbolo de real qualquer que fosse o
cartão.

As regras nativas — fatura vencida, fatura a vencer, limite comprometido —
continuam sempre visíveis e passaram a ser enunciadas na moeda do cartão. As
agregadas só rodam com operandos provadamente completos em moeda base; quando não
estão, o Finora se cala e diz por quê, uma vez, em `aggregateCoverage`. Esse
silêncio é distinguível do comum: sem mês anterior, sem histórico, sem meta ou
sem item candidato, nada é reportado, porque uma conta vazia não pode parecer
quebrada. Todo valor monetário carrega agora a moeda em que está, garantido pelo
construtor. Ver [insights.md](insights.md).

Com isso o contexto escalar perdeu o último consumidor e foi **removido**, não
depreciado. A implementação ciente de moeda foi promovida a contexto financeiro
canônico em `com.finora.api.financialcontext`, renomeada em vez de copiada, e a
análise de compra e os insights leem a mesma. Sobrou uma implementação.

**Moeda na importação de extratos e CURDEF do OFX — concluída.** O domínio de
importação era anterior ao núcleo multi-moeda e tinha três lacunas. O parser nunca
lia o `CURDEF`, e como os bytes enviados são deliberadamente descartados essa
leitura não podia ser recuperada depois: virou estado durável do lote. A
materialização definia a conta de destino mas não a moeda, então o default `BRL`
da entidade sobrevivia — e com a FK composta `(account_id, currency)` da V15 no
lugar o resultado não era uma linha mal rotulada, era um insert recusado, ou seja,
importar num extrato não-BRL simplesmente falhava. E o lote não tinha onde guardar
a procedência da denominação.

A V16 registra procedência, não só valor: um lote OFX existente vira
`LEGACY_UNKNOWN`, nunca `ACCOUNT_ASSUMED`, porque o parser da época **nunca
olhou** — afirmar que aqueles arquivos omitiram o `CURDEF` seria inventar
evidência sobre um documento que o Finora já não tem. CSV vira `ACCOUNT`, que é
exatamente o que sempre foi. `CURDEF` repetido igual é aceito; dois diferentes são
recusados, porque escolher o primeiro ou o último denominaria dinheiro real por
uma leitura arbitrária de um documento ambíguo. `PARSER_VERSION` foi para 2 porque
a saída observável do parser mudou; `Fingerprints.VERSION` ficou em 1 porque a
identidade de linha não mudou, e movê-la reimportaria dinheiro já importado.

A suposição virou consentimento explícito (`acknowledgeAccountCurrency`), que é
consentimento e não identidade: fora de todo fingerprint, da duplicidade, da
transação gerada e do undo. `JPY 100,50` é recusado, nunca arredondado para 101 —
inclusive na apresentação, onde arredondar exibiria uma quantia diferente da
armazenada logo acima da mensagem que pede a correção. Toda a importação saiu do
fallback em BRL fixo (9 chamadas), e o QA fechou a fatia: 12 jornadas Playwright
dedicadas, a matriz visual de 24 capturas (três estados × quatro viewports × dois
temas, todas inspecionadas) e as sete revisões, que acharam defeitos reais em
quatro áreas, todos corrigidos.

**Moeda nas notificações e privacidade das reivindicações de navegador —
concluída.** Toda notificação monetária carrega a moeda do recurso que é dono do
dinheiro: o compromisso, o cartão que emite a fatura, ou a série daquela moeda na
previsão — nunca a moeda base de quem recebe o alerta. A entidade perdeu o
inicializador `BRL` que rotulava dinheiro estrangeiro como reais, e a
denominação virou histórico imutável: uma fonte que trocasse de moeda tem o valor
**retirado** uma vez, com nova revisão, em vez de rerrotulado — e a retirada é o
estado terminal, porque sem ela a sincronização re-notificaria a cada quinze
minutos para sempre.

O risco de caixa deixou de ler os escalares da previsão, que ficam nulos assim
que existe uma segunda moeda: um usuário com contas em duas moedas simplesmente
não recebia alerta nenhum, nem na moeda que estava acabando. Agora é um alerta
por moeda, com data e valor próprios e ciclos de vida que não colidem; resolver o
risco em reais não resolve o em dólares. A chave legada não foi reaproveitada
para BRL, porque uma previsão homogênea também podia ser homogênea em dólares e
reaproveitá-la reinterpretaria histórico ambíguo.

A privacidade foi tratada como par, não como campo: com `browserShowAmounts=false`
a entrega omite valor **e** moeda, garantido no construtor. O `sourceKey` saiu do
payload do navegador — a identidade de risco de caixa nomeia a moeda, e ela
chegava até a `tag` da notificação do sistema operacional — e nenhum título
nomeia moeda, porque o título vai para o navegador em qualquer configuração. A
V17 reparou a janela entre a V15 e esta correção usando só evidência que ainda
existe (compromisso, cartão), e nas notificações de previsão, cuja denominação é
irrecuperável, não inventou moeda nenhuma: retirou o valor que não conseguia
denominar, preservando apenas o que é comprovadamente anterior à V15.

O QA fechou a fatia: 11 jornadas Playwright dedicadas
(`notifications-currency.spec.ts`) mais as 20 já existentes, a matriz visual de 32
capturas (quatro estados × quatro viewports × dois temas, todas inspecionadas), 16
testes de unidade de front-end, 659 testes de back-end e a migração provada contra
PostgreSQL real a partir de um V16 populado. As revisões acharam seis defeitos
reais no plano e na implementação, todos corrigidos — entre eles o vazamento da
moeda pela `tag` do navegador e o laço infinito de re-notificação.

**Interface completa de moeda: concluída.** Seletores de moeda nos formulários
(conta, lançamento, cartão, compromisso e item da lista) e a tela de moeda base.
Os fallbacks em BRL fixo foram removidos: `formatBRL` não existe mais, `<Money>`
exige `currency` e as guardas dos testes impedem a volta (ver
[multi-currency-fallbacks.md](multi-currency-fallbacks.md)). O E2E de fechamento
do câmbio é o `fx-closing.spec.ts`, e o QA visual de fechamento foi feito.

**Proteção da troca de moeda base: entregue.** A troca trava a linha de
configurações do dono e todo caminho de escrita que lê a base como fallback a lê
sob trava compartilhada; o replay offline recusa, com `BASE_CURRENCY_CHANGED`,
uma mutação dependente da base enfileirada sob outra base; o aparelho carimba a
base que viu em cada mutação; e as configurações têm a guarda local da troca.
Ver [multi-currency-core.md](multi-currency-core.md) e
[offline-sync.md](offline-sync.md). Sem migração nova.

**Câmbio e relatórios (etapa FX): encerrada pela FX-S13.** Razão de cotações por
usuário (digitação e importação de CSV, com os adaptadores PTAX e BCE), conversor
determinístico, totais convertidos no painel, nos saldos de contas, nos orçamentos,
na análise de compra e nos insights, relatório anual (tela e CSV), exportação dos
dados do dono e a política de cotação antiga. O mapa de cada critério RF-01 a RF-20
para o teste que o prova e a jornada de fechamento (`fx-closing.spec.ts`) estão em
[testing.md](testing.md); o QA visual de fechamento foi feito.

**Padrões em vigor (antes P-02 a P-05).** Quatro pontos que o desenho deixou como
perguntas ao mantenedor são hoje os **padrões do produto**, não perguntas abertas.
Cada um tem um único lugar no código, e qualquer um pode mudar depois:

- **P-02**, o arquivo exportado não é criptografado e a tela de exportação avisa
  isso na hora (`DataExportSettings`: "O arquivo baixado não é criptografado.").
- **P-03**, o JSON de exportação cobre os seis conjuntos raiz (`ExportDataset`),
  `exchangeRates` e `settings.baseCurrency` (`ExportPolicy.EXTRA_JSON_SETS`), e
  declara o que fica de fora em `notCoveredSets` (`ExportPolicy.NOT_COVERED_SETS`),
  sob `schemaVersion: 1` (`ExportPolicy.SCHEMA_VERSION`).
- **P-04**, a exportação é um `POST` sob a proteção CSRF de sempre e não pede a
  senha de novo (os `@PostMapping` de `DataExportController`).
- **P-05**, a política de cotação antiga: `RatePolicy.STALE_WARN_DAYS = 7` (aviso)
  e `RatePolicy.STALE_WITHHOLD_DAYS = 30` (veredito acionável retido, valores
  visíveis).

Ver [data-export.md](data-export.md) e [multi-currency-core.md](multi-currency-core.md).

**Saldo atual até hoje: corrigido.** Um lançamento com data futura já contava no
saldo atual da conta, enquanto a previsão o listava como ainda por vir. O saldo
passou a contar só as transações até a data de hoje, igual à abertura da
previsão. Sem migração nem mudança de API. Ver [domain-model.md](domain-model.md).

**Dívida do cartão não se esconde: corrigido.** Sem migração. Ver
[credit-cards.md](credit-cards.md).

- Cartão arquivado recusa edição financeira da compra.
- Cancelamento ou edição nunca deixa uma fatura abaixo de zero.
- Arquivar verifica cada fatura.
- A conversão de crédito legado agora anuncia o bloqueio por crédito antes do
  estorno.

### Primeira tela: Início

Depois da versão estável, `/dashboard` passou a mostrar um extrato datado, com
as contas que esperam resposta respondidas na própria linha e o saldo depois de
cada evento à frente.
A visão geral anterior deu lugar ao "Resumo do mês" (`/month-summary`), que
compara seis meses e não mostra previsão. Numa rodada
de uso, sobretudo no celular, o Início passou a dar nome aos dois saldos, a
dizer a compra inteira no cartão, a desfazer exatamente o que o toque registrou e
a carregar a fonte do app sem internet. Em seguida, a tela deixou de oferecer
desfazer depois de uma recusa do servidor, de lançar ou pagar com a previsão
desatualizada e de repetir um gasto sem avisar quando a resposta se perde. A
tela também passou a dizer só o que sabe: saldo zero e negativo como tais, e
nenhuma lista não lida apresentada como vazia ou completa. Ver
[forecast.md](forecast.md) e [design/DESIGN.md](design/DESIGN.md).

## Aplicativo para Windows

O Finora ganhou um aplicativo para Windows (Electron, API com PostgreSQL embutido,
instalador por usuário). Estão feitos: casca, API empacotada, instalador sem assinatura
de código, parada limpa, cópia fria antes de atualizar, recusa de versão mais antiga e
atualização com assinatura própria Ed25519 (que falha fechando).

A versão **1.1.0** foi publicada em 22/12/2026, com as notas em
[releases/1.1.0.md](releases/1.1.0.md). Ela
entregou: correções na leitura de valores digitados e importados de CSV; contas
recorrentes vencidas na previsão de caixa; o cartão de crédito nas médias de "Posso
comprar isso?" e do ritmo das metas e nos alertas de despesa do mês; o vínculo de uma
conta recorrente a um lançamento já feito ("Já está lançado"); a página de perfil
redesenhada e ajustes visuais; o aplicativo funcionando sem internet; a cópia offline de
outra conta mantida bloqueada; e menor consumo de memória.

Depois disso, o aplicativo para Windows deixou de enfileirar registros novos (a API
roda no mesmo computador): a cópia offline serve para consultar, e o que uma versão
anterior deixou na fila pode ser enviado, lido ou removido. O código da fila
continua para a versão web.

A versão **1.2.0** foi publicada em 23/12/2026, com as notas em
[releases/1.2.0.md](releases/1.2.0.md).

A versão **1.3.0** foi publicada em 26/12/2026, com a tag `v1.3.0` e as notas em
[releases/1.3.0.md](releases/1.3.0.md). Ela traz
um desenho novo para as telas na janela do aplicativo e corrige a previsão de quem
arquivou uma conta, o envio duplicado de formulários e outras falhas.

A versão **1.3.1** foi publicada em 27/12/2026, com a tag `v1.3.1` e as notas em
[releases/1.3.1.md](releases/1.3.1.md). São correções: o nome e o ícone do Finora nos
avisos do Windows e na barra de tarefas, a revisão da importação de extrato e ajustes
em orçamentos, Início e "Resumo do mês"; um salvamento feito no Início continua à
vista quando a conferência da sessão falha. Fechar um diálogo com campos alterados
pergunta antes de descartar.

A versão **1.3.2** foi publicada em 27/12/2026, com a tag `v1.3.2` e as notas em
[releases/1.3.2.md](releases/1.3.2.md). Ela põe todas as telas a um menu de
distância na barra do topo, dá um desenho comum a campos, janelas e menus, refaz
Transações e Câmbio e corrige falhas de uso, sem mudar o formato do banco.

A versão **1.3.3** está preparada, ainda sem tag e sem publicação, com as notas em
[releases/1.3.3.md](releases/1.3.3.md). Ela corrige casos em que a mesma conta
recorrente podia ser lançada, ou a mesma linha do extrato importada, duas vezes, e diz o
que fica de fora das previsões. Também leva mais telas ao kit de interface; o formato
do banco muda (migrações V21 e V22).

O ajuste fino do tempo de abertura fica como trabalho próprio. Fica de fora, por
decisão: assinatura de código paga, loja, outros sistemas. Ver [desktop.md](desktop.md).

As telas passam ao kit de interface uma a uma. A de Transações foi a primeira; o
bloco com título, a linha de lista, o número com rótulo e a paginação dela viraram
peças compartilhadas, e os estados de vazio, erro e carregamento já são do kit em
todas as páginas. A de Câmbio é a primeira página montada só com as peças
compartilhadas. Ver [design/DESIGN.md](design/DESIGN.md), "Kit de interface".

## Acesso por nome de usuário e código de recuperação

**Concluído.** A conta entra com nome de usuário e senha; contas anteriores
continuam entrando com o texto que já usavam. O cadastro mostra um código de
recuperação uma única vez, a tela "Esqueci minha senha" cria uma senha nova com
ele e o perfil gera outro. O Finora não envia e-mail: sem o código de
recuperação ninguém consegue recuperar a conta. Contrato em
[identity.md](identity.md) e regras de segurança em [security.md](security.md).
Nos formulários de conta, o foco do teclado fica no botão enquanto o pedido está
em andamento.

## Próxima grande etapa

A versão estável está entregue; não há etapa grande em andamento. A **exportação do
razão completo (FX-S14)** — orçamentos, recorrentes, faturas e demais conjuntos de
`ExportPolicy.NOT_COVERED_SETS` — continua sendo uma opção futura, **não uma
promessa**: só entra se o mantenedor a pedir, e moveria nomes da lista não coberta
para a coberta sem mudar o `schemaVersion` dos conjuntos que já existem.

## Depois disso

- A definir pelo mantenedor.

## Fora de cobertura deliberadamente

- Scraping de e-commerce ou automação de navegador para coletar preços.
- "IA financeira" — as recomendações continuarão determinísticas e explicáveis.
- Microserviços, filas ou infraestrutura distribuída sem necessidade medida.
