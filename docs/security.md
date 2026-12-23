# Segurança e identidade

Finora é multiusuário: cada dado financeiro pertence a um usuário autenticado e
nenhum usuário consegue ler, inferir, alterar, excluir ou influenciar os dados de
outro — nem por CRUD direto, nem por agregações (dashboard, orçamentos, contexto
financeiro, análise de compra, insights).

A resposta indisponível da análise de compra (`EXCHANGE_RATE_REQUIRED`) não abre
exceção: o item é resolvido por dono **antes** de qualquer moeda ser lida, e os
motivos de bloqueio carregam apenas códigos de moeda e o nome do próprio item do
usuário — nenhum saldo, nenhuma média, nada de outro dono. A moeda é sempre
derivada do recurso, nunca aceita do cliente.

## Autenticação

- **Sessão server-side** (Spring Security + Spring Session JDBC), identificada por
  um cookie **HttpOnly** `FINORA_SESSION`. Nenhum token de autenticação chega ao
  JavaScript nem ao `localStorage`.
- Senhas são armazenadas com **BCrypt** (`PasswordEncoder`), custo configurável
  (`finora.security.bcrypt-strength`, padrão 10; testes usam 4 por velocidade).
  Nunca em texto puro, nunca logadas, nunca serializadas em DTOs.
- **Limite em bytes.** O BCrypt processa no máximo 72 bytes em UTF-8. Cadastro,
  troca de senha, recuperação e claim legado aceitam de 8 a 72 caracteres **e**
  até 72 bytes (letras com acento, emojis e alguns símbolos ocupam mais de um);
  acima disso respondem 400 no campo da senha. A senha nunca é cortada pelo
  Finora. O login e os campos de senha atual não têm esse limite: uma senha maior
  que já funciona continua funcionando (o BCrypt compara só os 72 primeiros
  bytes).
- A conta entra com **nome de usuário** e senha. O nome é aparado e comparado em
  minúsculas; a unicidade é garantida na aplicação e no banco (índice único
  `uq_users_username` sobre `lower(username)`). O cadastro aceita de 3 a 32
  caracteres (`a-z`, `0-9`, `.`, `_`, `-`); contas anteriores ao login por nome
  de usuário mantêm como nome o texto que já digitavam. Regras completas em
  [identity.md](identity.md).
- A recuperação usa um **código de recuperação** local de 100 bits, mostrado uma
  única vez; só o hash BCrypt dele é guardado. O Finora não envia e-mail.
  **Sem o código de recuperação ninguém consegue recuperar a conta.**

## Sessão

- Persistida no PostgreSQL (`SPRING_SESSION`), então sobrevive a reinícios do
  backend enquanto o banco existir. O esquema é gerido por Flyway (V5), com
  `spring.session.jdbc.initialize-schema=never` — sem inicialização automática
  paralela.
- Timeout configurável (`FINORA_SESSION_TIMEOUT`, padrão 12h). Cookie: HttpOnly,
  `SameSite=Lax`, `Secure` configurável (`FINORA_COOKIE_SECURE`, ligar em HTTPS),
  `Path=/`.
- Login programático rotaciona o id da sessão (proteção contra fixation).
- No cliente web, a resposta de um pedido feito numa sessão anterior da aba é
  descartada: não grava no cache, não encerra a sessão atual e não abre a cópia
  offline. Regra e exceções em [offline-sync.md](offline-sync.md#replay). É
  proteção do que a aba mostra e guarda; quem autoriza continua sendo a API.

## CSRF

- Proteção CSRF **habilitada** para todos os métodos que alteram estado. Integração
  SPA por double-submit: token num cookie legível `XSRF-TOKEN`, reenviado no header
  `X-XSRF-TOKEN`. Bootstrap em `GET /api/auth/csrf`.
- O cliente web centraliza isso em `lib/api.ts`: obtém o token antes da primeira
  mutação, anexa o header em POST/PUT/PATCH/DELETE, e **nunca** repete mutações
  financeiras automaticamente após falha (evita escrita duplicada).

## Superfície pública vs protegida

Público (mínimo): `POST /api/auth/register`, `POST /api/auth/login`,
`POST /api/auth/claim-legacy`, `POST /api/auth/recover`, `GET /api/auth/csrf`,
`/error`. Os `POST` públicos também exigem o token CSRF.

Todo o restante de `/api/**` exige autenticação e responde **401 Problem Details**
(`AUTH_UNAUTHENTICATED`) em vez de redirecionar. O backend é a fronteira de
segurança — os guardas de rota do frontend são apenas UX.

## Resistência à enumeração de usuários

Login inválido (senha errada **ou** nome de usuário inexistente) retorna sempre o
mesmo corpo genérico 401 (`AUTH_INVALID_CREDENTIALS`). Contas desabilitadas ou
legadas pendentes também não autenticam e produzem o mesmo corpo. A recuperação
segue a mesma regra: toda falha responde o mesmo 401 `AUTH_RECOVERY_INVALID`.
Toda falha de login custa exatamente uma comparação BCrypt, e a da recuperação
também quando o código tem forma válida (um código de forma inválida é recusado
sem consulta). O cadastro, por sua vez, informa que um nome de usuário já existe.
Recursos de outro dono resolvem para **404 Not Found** (nunca 403), evitando
confirmar sua existência.

## Recuperação de conta e escrita de credenciais

- `POST /api/auth/recover` troca a senha, gasta o código usado, devolve um código
  novo, encerra todas as sessões do usuário e não abre sessão. É tudo ou nada:
  se qualquer parte falhar, senha, código e sessões ficam como estavam.
- Trocar a senha no perfil **mantém o código** de recuperação e encerra as
  outras sessões do usuário na mesma transação. É tudo ou nada: se encerrar as
  sessões falhar, a senha não muda e as sessões ficam como estavam.
- Uma recuperação bem-sucedida libera o bloqueio de login **só daquele nome de
  usuário**. É a única exceção à regra de que nada libera um bloqueio antes do
  fim da janela, e o bloqueio por endereço nunca é liberado.
- **Uma versão de credenciais por conta, com compare-and-set.** Toda escrita do
  hash da senha ou do código só vale se a versão lida pela requisição ainda for a
  atual. Quem perde a corrida não grava nada e não recebe código:

  | Operação que perdeu | Resposta |
  |---|---|
  | recuperação | 401 `AUTH_RECOVERY_INVALID` (conta como falha no limite de recuperação) |
  | geração de código | 422 `RECOVERY_CODE_CHANGED` |
  | troca de senha | 409 `CREDENTIALS_CHANGED` |
  | claim legado | 422 `LEGACY_CLAIM_UNAVAILABLE` |

- **Respostas perdidas não têm reenvio no servidor.** Se a resposta de uma
  recuperação não chega, a senha nova já está valendo: a pessoa entra com ela e
  gera outro código no perfil. Se a resposta de uma geração não chega, o código
  antigo já não vale e é preciso gerar de novo.
- **Risco residual aceito:** um login que já tinha passado pela verificação da
  senha no momento em que uma recuperação encerrou as sessões ainda pode criar
  uma sessão.

## Modelo de posse

- Cada entidade financeira tem `user_id` obrigatório (`accounts`, `categories`,
  `transactions`, `budgets`, `commitments`, `goals`, `wishlist_items`,
  `app_settings`, `statement_import_batches`, `statement_import_items`,
  `category_mapping_rules`). `purchase_options` herda a posse pelo item pai.
- A posse vem **sempre** da identidade autenticada (`CurrentUserProvider`),
  nunca de parâmetros ou corpo da requisição — `?userId=` é ignorado.
- Repositórios usam acesso owner-scoped (`findByIdAndUserId`, `findAllByUserId…`).
  A busca de transações tem o predicado de dono como raiz obrigatória da
  Specification, então nenhuma combinação de filtros roda sem escopo — inclusive a
  query de contagem da paginação.
- O banco reforça com chaves compostas: `UNIQUE (id, user_id)` em categorias,
  contas e itens de desejo, e FKs compostas
  (`transactions.(category_id, user_id) → categories(id, user_id)` etc.), de modo
  que uma referência cross-owner é rejeitada pelo próprio banco mesmo se a
  aplicação falhasse.
- Uniqueness passou a ser por usuário: nome de conta por usuário, (nome, tipo) de
  categoria por usuário, (mês, categoria) de orçamento por usuário, uma linha de
  settings por usuário.
- A superfície de conversão de crédito legado segue o mesmo modelo: inventário,
  elegibilidade, preview, conversão, detalhe, estorno, lote e mapeamento de
  recorrente são owner-scoped ponta a ponta (ids alheios respondem 404), e o
  ledger `legacy_credit_conversions` amarra origem, compra e cartão ao dono por
  FKs compostas — provado em `LegacyConversionOwnershipTest`.
- A importação de extratos também segue o mesmo modelo: lote, item e regra de
  categoria respondem 404 para outro dono; o arquivo bruto de um upload CSV
  fica em armazenamento temporário fora do banco, referenciado por um token
  aleatório validado por regex antes de qualquer leitura em disco; o parser
  OFX não usa nenhum parser XML (sem XXE possível) e rejeita `<!DOCTYPE`/
  `<!ENTITY` mesmo assim, por defesa em profundidade — provado em
  `StatementImportOwnershipTest`. Ver [statement-import.md](statement-import.md).
- Ler o `CURDEF` do OFX não afrouxou nada disso: o scanner continua sendo o mesmo
  tokenizador limitado, a barreira de declarações roda antes dele, e o valor é
  limitado pelo comprimento de campo existente. Um `CURDEF` sem forma de código de
  três letras é recusado **sem eco do conteúdo** — texto de arquivo não validado
  nunca volta numa mensagem —, o que também limita o que a mensagem de moeda não
  suportada pode refletir a três letras maiúsculas.
- A conta de destino é resolvida **pelo dono atual antes** de qualquer comparação
  de moeda, no upload e na troca de conta. A conta de outra pessoa continua
  indistinguível de inexistente e não pode ter a moeda sondada por upload — a
  mensagem de divergência só nomeia a moeda de uma conta que o requisitante
  possui.
- Persistir a moeda declarada como metadado limitado do lote é o que **remove**
  qualquer motivo para reler o arquivo ou retardar o descarte dos bytes enviados: o
  resultado do parse sobrevive sem o arquivo.

## Migração de dados v1 (claim legado)

A migração V4 preserva dados anteriores ao multiusuário: se o banco já continha
dados pessoais, todos são atribuídos a um usuário
`PENDING_LEGACY_CLAIM` (`legacy@finora.local`, hash impossível de casar) que **não
autentica**. Um registro comum não herda esses dados — "primeiro a registrar leva
tudo" **não** é o comportamento.

A transferência acontece só pelo fluxo `POST /api/auth/claim-legacy`, habilitado
por um segredo de ambiente `FINORA_LEGACY_CLAIM_TOKEN` (nunca commitado):
comparação em tempo constante, uma única vez (após o sucesso o usuário pendente
some, então o endpoint passa a reportar indisponibilidade permanentemente). Sem o
segredo configurado o fluxo fica desabilitado. Como os dados já apontam para o id
do usuário pendente, o claim é uma única atualização transacional de identidade —
sem reescrita linha a linha e sem estados parciais.

## CORS

Origens permitidas são explícitas e configuráveis
(`FINORA_CORS_ALLOWED_ORIGINS`). Como a autenticação usa cookie, credenciais são
permitidas — portanto **nunca** wildcard de origem. Exposto como
`CorsConfigurationSource` para integrar à cadeia de filtros do Spring Security.
Implantação same-origin é a direção preferida.

## Cofre offline

O acesso offline exige opt-in e senha local, usa PBKDF2-HMAC-SHA-256 (310.000)
e AES-256-GCM com salt/IV aleatórios. Identidade e finanças existem somente no
ciphertext IndexedDB; senha e chave não são persistidas. API nunca é cacheada pelo
Service Worker, mutações são bloqueadas antes de CSRF/fetch, schemas desconhecidos e
adulteração falham fechados, e lock/logout descartam a chave e o conteúdo
descriptografado. Com o dono da cópia conectado e online, o bloqueio mantém as
telas abertas: o que elas mostram vindo da cópia é pedido de novo à API e pode
continuar visível até a resposta, ou se a leitura falhar. Um único cofre por
perfil impede merge entre proprietários. Ver
[pwa-offline.md](pwa-offline.md#ciclo-de-vida-e-falhas).

## Sincronização offline

A fila de mutações offline vive dentro do mesmo texto cifrado autenticado do cofre —
nunca em localStorage, Cache Storage ou no Service Worker. A chave derivada passa a
sobreviver ao desbloqueio (enfileirar reescreve o cofre), mas é não extraível, vive
apenas em memória e é apagada ao bloquear, sair e no timer de inatividade; a senha
continua descartada logo após a derivação e cada reescrita usa um IV novo. A
exceção é um envio já iniciado, que mantém a chave só até terminar: se foi o fim
ou a troca da sessão que bloqueou a cópia, ele ainda registra o resultado; num
bloqueio pelo botão ou pelo timer de inatividade, não grava nada.

No servidor, o dono vem sempre da sessão, e o despacho é um registro explícito
por enum, sem reflexão. O envelope de cada mutação não tem onde declarar um
`userId`. O lote pode declarar em `ownerUserId` a conta dona da fila, e esse valor
só recusa: se não for o da sessão, nada é aplicado, nenhum recibo é gravado e a
resposta é a mesma para uma conta que existe e para uma que não existe. Assim a
fila de uma conta não é gravada em outra quando o cookie do navegador muda. No
cliente, a cópia aberta é bloqueada quando a sessão termina ou muda de conta.
Recibos de
idempotência são únicos por `(user_id, client_mutation_id)`, imutáveis e consultados
apenas com escopo de dono — dois usuários podem usar o mesmo UUID com segurança. Um
id de servidor ou de cliente pertencente a outro dono se comporta como ausente, de
forma indistinguível de inexistente; a diferença transformaria o endpoint em um
oráculo de existência sobre finanças alheias. Registros financeiros gerados
(importados, de recorrente, de compra da wishlist, de crédito legado e convertidos)
não podem ser alterados por esse caminho. Ver [offline-sync.md](offline-sync.md).

### Apagar sem poder ler

Como a chave só vive em memória, o estado normal depois de qualquer recarregamento
é um cofre bloqueado: o registro cifrado existe e a fila é ilegível. Nesse estado o
aplicativo não tem como saber se há trabalho que o servidor nunca recebeu, e a
única forma de saber sem a senha seria publicar um marcador em texto claro no
registro — movendo a existência de trabalho pendente para fora da fronteira de
criptografia. Isso não foi feito: nenhuma contagem, booleano, identificador de
mutação, tipo de recurso, dono, carimbo de tempo ou status existe fora do texto
cifrado autenticado, e o formato do cofre continua o V2.

O que existe é uma regra conservadora, derivada em memória do estado que o
provedor já tem, sem ler o armazenamento e sem decifrar nada: **um cofre local
que existe mas está bloqueado ou ilegível é tratado como se pudesse conter
alterações não sincronizadas.** Toda exclusão do registro exige então duas
confirmações explícitas, e a primeira nunca apaga. Um cofre bloqueado cuja fila
esteja de fato vazia avisa à toa — o falso positivo é aceito de propósito.

Bloquear continua descartando a chave e o conteúdo decifrado; abrir o diálogo de
saída não dispara replay nem decifra o cofre; e a limpeza local confirmada
acontece mesmo quando o logout no servidor falha, sem que a interface relate uma
exclusão que não aconteceu.

## Limite de tentativas de acesso

`POST /api/auth/login`, `POST /api/auth/claim-legacy` e `POST /api/auth/recover`
limitam **tentativas que falharam**, em memória e por instância (`LoginThrottle`
e `RecoveryThrottle`, em `common/web`). O tempo vem do `Clock` injetado.

| Rota | Chave | Limite padrão | Conta como falha |
|---|---|---|---|
| login | nome de usuário normalizado (`User.normalizeUsername`) | 10 por janela | qualquer `AuthenticationException` (menos falha interna do servidor) |
| login | endereço remoto (`request.getRemoteAddr()`) | 50 por janela | idem; contado à parte do nome de usuário |
| recover | nome de usuário normalizado | 10 por janela | recusa `AUTH_RECOVERY_INVALID`, inclusive código de forma inválida e corrida perdida |
| recover | endereço remoto | 50 por janela | idem |
| claim-legacy | chave global única (a rota é pública e só há uma conta legada pendente, então não existe id de usuário) | 10 por janela | recusa `LEGACY_CLAIM_INVALID` (token errado) |
| claim-legacy | endereço remoto | 10 por janela | idem |

- A janela padrão é de 15 minutos, aberta na primeira falha da chave. Passando o
  limite, a rota responde **429** (`AUTH_TOO_MANY_ATTEMPTS`, ProblemDetail em pt-BR)
  com `Retry-After` em segundos inteiros até a janela fechar. A checagem acontece
  **antes** de verificar a senha ou rodar o serviço de claim: a 11ª tentativa recebe
  429 mesmo com a senha certa. Tentativa barrada não conta e não estende a janela.
  Na recuperação vale o mesmo, mesmo com o código certo.
- Login ou recuperação bem-sucedidos zeram a chave do nome de usuário daquela
  rota, se ela não estiver bloqueada; a do endereço não é zerada.
- Um nome de usuário desconhecido é limitado do mesmo jeito que um conhecido,
  então o 429 não revela se a conta existe.
- Os limites são constantes nomeadas, ajustáveis por
  `finora.security.login-throttle.max-failures-per-username`,
  `max-failures-per-address`, `claim-max-failures`, `window` (`PT15M`) e
  `max-entries` (10000). Os valores por nome de usuário, por endereço, a janela e
  o teto de chaves valem também para a recuperação. A propriedade antiga,
  `max-failures-per-email`, não é mais lida: um ajuste feito com ela é ignorado.
- **A recuperação tem um mapa próprio**, separado do de login: tráfego numa rota
  não bloqueia nem despeja contadores da outra. A política de mapa cheio é a
  mesma, e o limite conhecido também: tráfego de recuperação pode encher o mapa
  de recuperação, como o de login enche o de login.
- **Uma chave bloqueada fica bloqueada durante toda a sua janela, seja qual for o
  tráfego nas outras chaves.** A memória é limitada, e quando o mapa enche uma chave
  nova abre espaço assim: saem primeiro as janelas vencidas e depois as não
  bloqueadas, da mais antiga para a mais nova, em lote até cerca de 90% do limite.
  **Chave bloqueada nunca é removida**; se só restarem bloqueadas, a chave nova é
  recusada e a falha dela não é registrada (o mapa nunca passa de `max-entries`).
  A chave global do claim fica fora desse mapa e só sai quando a janela vence. Um
  login bem-sucedido não libera um nome de usuário que já está bloqueado; só a
  recuperação bem-sucedida libera, e apenas o dela.
- **Memória limitada em bytes, não só em chaves.** O nome de usuário do login e
  da recuperação aceita no máximo 255 caracteres (`LoginRequest` e
  `RecoverRequest`; acima disso a rota responde 400 antes de tocar o limite) e a
  chave guarda o **digest SHA-256** (hex, tamanho fixo) do nome normalizado,
  nunca o texto recebido. As demais chaves também têm tamanho fixo: o endereço
  remoto vem do servlet (literal de IP) e a chave global do claim é constante.
  Nenhuma string controlada pela requisição fica retida depois dela.
- **Checar e registrar não é atômico.** Com requisições concorrentes o limite pode
  ser ultrapassado por uma pequena folga (no máximo as requisições já em andamento
  quando o limite é atingido). Aceito.
- **Cadastro (`/api/auth/register`) não é limitado**: não adivinha credencial
  nenhuma, e o e2e cadastra muitos usuários a partir de um só endereço.
- O custo é que, enquanto a janela de um nome de usuário está cheia, o dono da
  conta também fica sem conseguir entrar por até 15 minutos (a não ser que
  recupere a senha com o código). É o preço de não ter CAPTCHA nem bloqueio por
  dispositivo.

## Logs de violação de integridade

`DataIntegrityViolationException` responde 409 sem detalhe e registra apenas o nome
da constraint e o SQLState (`constraint=uq_users_username, sqlState=23505`). A mensagem
do driver carrega os valores da linha (nomes de usuário, valores), por isso nem ela nem a
exceção vão para o log do handler. O logger `org.hibernate.orm.jdbc.error` do
Hibernate imprimia a mensagem do driver num WARN próprio; o `application.yml` o
deixa em `ERROR` (`logging.level`), e o registro do handler é o que fica.

## Limitações conhecidas

- O Finora não envia e-mail. Sem o código de recuperação não é possível criar uma
  nova senha, e ninguém consegue recuperar a conta: nem o aplicativo, nem quem o
  desenvolve.
- A conferência da senha atual em `POST /api/profile/password` e em
  `POST /api/profile/recovery-code` não tem limite de tentativas: quem sequestrar
  uma sessão pode testar senhas sem limite.
- Sem MFA/TOTP/passkeys.
- Sem OAuth/login social.
- O limite de tentativas de acesso não é distribuído: cada instância conta
  sozinha, e reiniciar zera os contadores. Várias instâncias multiplicam o limite
  efetivo; compartilhar o estado (Redis ou banco) fica como próximo passo.
- Atrás de um proxy reverso, `getRemoteAddr()` é o endereço do proxy, e o limite
  por endereço passa a valer para todos os clientes juntos. Só depois de configurar
  cabeçalhos encaminhados (`server.forward-headers-strategy`) a chave por endereço
  volta a identificar o cliente.
- O cadastro não tem limite de taxa.

## Implantação exposta

O padrão do repositório é de desenvolvimento local. Antes de expor o Finora a
uma rede, confira:

1. **Cookie e proxy.** Atrás de HTTPS, defina `FINORA_COOKIE_SECURE=true`
   (`server.servlet.session.cookie.secure`; o padrão é `false`). Configure os
   cabeçalhos encaminhados (`server.forward-headers-strategy`) **só** atrás de um
   proxy confiável, que sobrescreva esses cabeçalhos: com a estratégia ligada e
   sem proxy, o cliente escolhe o próprio endereço e o limite de tentativas de
   acesso deixa de valer.
2. **Banco.** Troque a URL e as credenciais padrão de desenvolvimento em toda
   execução que não seja local: `FINORA_DB_URL` (padrão
   `jdbc:postgresql://localhost:5433/finora`), `FINORA_DB_USER` (`finora`) e
   `FINORA_DB_PASSWORD` (`finora_dev`).
3. **Corpo em pedaços (chunked).** O limite de tamanho do lote de sincronização
   offline lê o `Content-Length` declarado; um corpo enviado em pedaços não
   declara tamanho e só é limitado depois de lido, na validação. Fora do upload
   de extratos e cotações, que tem os limites multipart do `application.yml`, nenhum
   endpoint tem limite de corpo antes da validação. As rotas de dados exigem
   sessão e CSRF, mas o login e o cadastro são públicos e ficam na mesma situação;
   limite o tamanho do corpo no proxy.

## Aplicativo para Windows

O perfil `desktop` da API, usado só pelo aplicativo para Windows
([desktop.md](desktop.md)), tem regras próprias:

- **Só loopback.** A API escuta em `127.0.0.1` e o PostgreSQL embutido também
  (`listen_addresses`); nada fica exposto à rede.
- **Verificação de `Host`.** Só `127.0.0.1:<porta>` e `localhost:<porta>`, com a porta
  realmente aberta, são aceitos; qualquer outro `Host` recebe `421`. Isso fecha o
  caminho do DNS rebinding.
- **Parada com token.** `POST /desktop/shutdown` só existe quando a variável
  `FINORA_DESKTOP_SHUTDOWN_TOKEN` está definida (senão responde 404). O shell gera um
  token aleatório a cada execução e o envia no cabeçalho `X-Finora-Shell-Token`; a
  comparação é em tempo constante e o valor nunca vai a resposta ou registro.
- **Atualização com assinatura própria.** Sem certificado de código, o
  `electron-updater` só confere o sha512 do `latest.yml`, que viaja pelo mesmo canal do
  instalador: serve contra corrupção, não contra adulteração. Por isso cada versão
  publica um `.sig` Ed25519 sobre a versão e o sha512 do instalador; a chave pública de
  produção vai embutida no aplicativo e a privada fica com o mantenedor, fora do
  repositório. O aplicativo confere antes de baixar, no arquivo baixado e antes de
  `quitAndInstall()`. Qualquer falha **fecha**: nada é instalado, o arquivo baixado é
  apagado e o motivo vai para o registro. Chaves de teste só valem com o feed de teste em
  loopback. Limites: não protege contra quem já controla o computador (um atacante local
  que troque o arquivo entre a verificação e o instalador), e a assinatura não tira o
  aviso do SmartScreen. Detalhes e fluxo em
  [`apps/desktop/README.md`](../apps/desktop/README.md).

## Notificações

Preferências, listagens, contagens, ações, sync e claims derivam o proprietário
da sessão; não aceitam `userId`, e ids alheios respondem 404. Toda mutação exige
CSRF. Claims concorrentes são deduplicados no PostgreSQL. Valores ficam fora do
alerta nativo por padrão, nenhum conteúdo é salvo no `localStorage` e rotas de
clique são internas. A permissão do navegador depende de gesto explícito. Não há
SMTP, Web Push, Service Worker ou segredo de provedor. Ver
[notifications.md](notifications.md).

## Histórico de preços

Snapshots carregam `user_id` e FK composta para item + proprietário. Repositórios,
agregados e gráfico filtram dono e item; IDs alheios respondem 404. URLs são
metadados `http`/`https` validados, nunca buscados pelo servidor. O cliente não
fornece dono, total nominal ou chave de série. Ver
[wishlist-price-history.md](wishlist-price-history.md).

## Dependências npm

A instalação dos pacotes de `apps/web` e de `apps/desktop/shell`, local ou no CI,
não deve trazer nem executar algo que ninguém escolheu. O `.npmrc` e o
`package.json` de cada projeto impõem:

- **Idade mínima.** Uma versão publicada há menos de 3 dias não é resolvida
  (`min-release-age=3`).
- **Scripts de instalação.** Nenhum script de dependência roda na instalação,
  aprovado ou não (`ignore-scripts=true`). A instalação não falha por causa de um
  script não revisado: ela termina sem executá-lo. Isso vale também para
  `npm audit fix`, `npm dedupe` e `npm prune`. Um pacote aprovado só roda o script
  de propósito, com o [`rebuild`](#aprovar-um-script), e
  `strict-allow-scripts=true` faz esse comando falhar para um pacote que não esteja
  em `allowScripts`. Os scripts `pre`/`post` do `npm run` também são pulados (o
  projeto não tem nenhum hoje).
- **Versões exatas.** As dependências diretas são fixadas em versão exata, e
  `save-exact=true` mantém as novas assim.
- **Versão do npm.** A instalação com um npm anterior ao 11.21.3, inclusive os
  anteriores ao 10.9, é recusada por `engines` com `engine-strict=true`;
  `devEngines` declara o mesmo mínimo. O `engine-strict` também faz valer os
  `engines` declarados pelas dependências. O CI instala o npm 12.2.3, uma versão
  fixa, atualizada à mão nos workflows.

O `npm ci` instala o que o lockfile já tem, então o limite de idade vale quando uma
versão é resolvida, não a cada instalação.

### Scripts de instalação decididos

`false` em `allowScripts` significa revisado e negado.

| Pacote | Projeto | Decisão | Motivo |
|---|---|---|---|
| `fsevents` | `apps/web` | negado | Auxiliar de observação de arquivos só para macOS. O projeto é compilado apenas em Windows e Linux, e o pacote já traz o binário pronto. |
| `electron-winstaller` | `apps/desktop/shell` | negado | Só serve para instaladores Squirrel, e o Finora gera NSIS. É uma dependência transitiva do `electron-builder`. |

### Aprovar um script

Em `<project>`, use `apps/web` ou `apps/desktop/shell`.

1. Instale o pacote. A instalação não roda o script.
2. Leia o script em `node_modules/<name>`, dentro do projeto.
3. Aprove com `npm --prefix <project> install-scripts approve <name>`. O comando
   olha os pacotes instalados e grava `"<name>@<version>": true` em
   `allowScripts`: a aprovação vale só para aquela versão.
4. Escreva o motivo na tabela acima.
5. Rode o script:

   ```bash
   npm --prefix <project> rebuild <name> --ignore-scripts=false
   ```

6. Faça um commit com o `package.json` e este documento juntos.

O `rebuild` acima falha com `ESTRICTALLOWSCRIPTS` se o pacote não foi revisado,
não faz nada se a entrada é `false` e roda o script se é `true`. Como a instalação
não roda scripts, ele precisa ser repetido depois de cada instalação. Nenhum pacote
está aprovado hoje, então nenhum passo do CI precisa de `rebuild`.

As entradas `false` que existem trazem só o nome, sem versão
(`"fsevents": false`): a negação vale para qualquer versão do pacote.

### Avisos que ficam

Estes pacotes ainda aparecem no `npm audit`, porque a correção só existe em uma
versão maior nova. Todos são ferramentas de build ou de empacotamento, que rodam
na máquina do mantenedor e no CI. `npm audit --omit=dev` não aponta nada nos dois
projetos.

| Pacote | Projeto | Por que não chega a quem usa o Finora |
|---|---|---|
| `glob` | `apps/web` | Só lista, no build, os arquivos do próprio projeto para o Service Worker. |
| `minimatch` | `apps/web` | É usado pelo `glob` no build, com padrões que vêm do próprio projeto. |
| `workbox-build` | `apps/web` | Gera o Service Worker no build e é marcado só por causa do `glob`. |
| `vite-plugin-pwa` | `apps/web` | É marcado só por causa do `workbox-build`; o módulo de registro que ele põe no aplicativo não usa `glob`. |
| `tar` | `apps/desktop/shell` | No empacotamento, abre as ferramentas que o `electron-builder` baixa das releases dele, conferidas por SHA-256 que vem no próprio pacote. |
| `plist` | `apps/desktop/shell` | Lê e grava arquivos do empacotamento para macOS, que o Finora não gera. |
| `minimatch` | `apps/desktop/shell` | Aplica os padrões de arquivos do `electron-builder.yml` aos arquivos do próprio projeto. |
| `electron-builder`, `app-builder-lib`, `dmg-builder`, `electron-builder-squirrel-windows`, `@electron/osx-sign`, `@electron/universal` | `apps/desktop/shell` | São marcados por dependerem dos três acima; montam o instalador e não vão dentro dele. |

O `overrides` de `semver` em `apps/desktop/shell` existe porque o
`electron-updater` e o `app-builder-lib` pedem `~7.7.3`, faixa que não inclui a
correção (7.8.6). Ele pode sair quando os dois aceitarem 7.8.6 ou mais novo.

### Correção de segurança urgente

Quando a versão corrigida tem menos de 3 dias, confira antes o aviso de segurança e
quem publicou o pacote. Depois instale a versão exata, liberando só o que precisa:

```bash
npm --prefix apps/web install <pkg>@<exact> --min-release-age-exclude=<pkg>
```

Repita a flag para cada pacote transitivo recente de que a correção precise. Na
casca, o comando é o mesmo com `--prefix apps/desktop/shell`. Explique o motivo na
mensagem do commit e não altere o `.npmrc`. O CI passa porque o `npm ci` segue o
lockfile.

Referências: [configuração do npm](https://docs.npmjs.com/cli/v11/using-npm/config)
e [changelog do npm](https://docs.npmjs.com/cli/v12/using-npm/changelog).
