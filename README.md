# Finora

Aplicativo para Windows de gestão financeira pessoal e planejamento de compras: você
baixa, instala e usa no seu computador. Não é um site nem um aplicativo de celular.
O Finora ajuda a entender para onde o dinheiro está indo e a decidir **o que, quando
e como comprar** — com análises determinísticas baseadas nos seus próprios dados.

Aplicação **multiusuário**: registro, login e sessão server-side, com cada dado
financeiro pertencente a um usuário autenticado e isolamento completo entre contas.

Interface em português do Brasil; código, banco e API em inglês.

**Estado atual: versão estável.** Multi-moeda com câmbio (razão de cotações, totais
convertidos, relatório anual e exportação dos dados) e a linguagem visual
"Caderno" estão concluídos. O que vem depois está em
[`docs/roadmap.md`](docs/roadmap.md).

## O que o Finora faz

- **Identidade e conta** — registro, login, logout, sessão server-side persistida,
  perfil e troca de senha. Cada usuário tem suas próprias categorias padrão,
  configurações e dados, totalmente isolados de outros usuários.
- **Transações** — registro de receitas e despesas com categoria, conta, forma de
  pagamento, busca, filtros por mês/tipo/categoria e paginação.
- **Importação de extratos** — upload de CSV ou OFX de contas correntes/poupança
  com pré-visualização determinística, parser OFX seguro (sem XML/XXE),
  mapeamento de colunas para formatos brasileiros, deduplicação em três níveis
  (arquivo, identidade forte, conteúdo), categorização por regras
  determinísticas e confirmação idempotente com desfazer auditável — o arquivo
  bruto nunca é retido além do necessário para o parse. Cada lote tem **uma
  moeda**, a da conta de destino, e **nada é convertido**: o `CURDEF` do OFX é
  confrontado com a conta, moeda divergente ou fora do catálogo é recusada antes
  de o lote existir, e um arquivo que não declarou moeda exige confirmação
  explícita antes de criar transações. Ver
  [docs/statement-import.md](docs/statement-import.md).
- **Contas** — contas correntes, poupança e dinheiro físico com saldo derivado do
  histórico (nunca armazenado).
- **Cartões de crédito** — cartões com limite, fechamento e vencimento; compras à
  vista ou parceladas com distribuição exata de centavos; faturas mensais com ciclo
  determinístico; pagamento total/parcial com estorno auditável; a despesa conta
  **uma única vez** (nas parcelas do mês da fatura, nunca no pagamento).
- **Orçamentos mensais** — limite por categoria com consumo calculado em tempo real,
  estados saudável / perto do limite / estourado.
- **Recorrentes automatizados** — receitas e despesas com cadência semanal,
  mensal ou anual que viram registros reais: cada ocorrência tem identidade
  estável e ciclo de vida auditável (executar, repetir após falha, pular,
  reagendar, estornar, pausar, encerrar); materialização idempotente em
  transação de conta ou compra de cartão, manual ou automática com catch-up
  após downtime — sem duplicatas mesmo sob concorrência. Ver
  [docs/recurring-automation.md](docs/recurring-automation.md).
- **Previsão de caixa** — projeção determinística da movimentação futura:
  lançamentos registrados, recorrentes projetados e faturas de cartão **no
  vencimento** (nunca na data da compra); menor saldo projetado, primeira data
  de saldo negativo e fluxos sem conta divulgados separadamente. Página
  dedicada com gráfico e linha do tempo + resumo no dashboard. Ver
  [docs/forecast.md](docs/forecast.md).
- **Central de notificações** — caixa persistente com leitura, dispensa,
  adiamento, resolução e reativação; preferências por fonte, sincronização
  automática e alertas opcionais na área de trabalho enquanto o Finora está aberto,
  com valores ocultos por padrão (fechar o aplicativo encerra os alertas). Ver
  [docs/notifications.md](docs/notifications.md).
- **Metas de poupança** — progresso, aportes e sugestão de contribuição mensal
  para alcançar a data alvo.
- **Lista de desejos + opções de compra** — cada item aceita múltiplas ofertas
  (à vista e parcelado, com frete e taxas validados contra combinações contraditórias).
- **Histórico manual de preços** — snapshots idempotentes, captura de opções atuais,
  variação comparável, alvo, gráfico e histórico paginado, sem coleta externa. Ver
  [docs/wishlist-price-history.md](docs/wishlist-price-history.md).
- **Motor de análise de compra** — comparação determinística entre opções: custo
  nominal, valor presente à taxa de oportunidade configurável, proteção de liquidez
  (reserva mínima de caixa), pressão de parcelas sobre a sobra e a renda médias, e
  recomendação explicada (comprar à vista, parcelar ou aguardar — com estimativa de
  quantos meses faltam). Sem IA, sem score mágico: aritmética auditável e testada.
- **Multi-moeda e câmbio** — catálogo fechado de oito moedas (BRL, USD, EUR, GBP,
  CAD, AUD, CHF e JPY, este sem centavos); cada conta, cartão, meta e item da lista
  tem a sua moeda, e moedas diferentes nunca se somam. Um **razão de cotações** por
  usuário (digitadas ou importadas de CSV) alimenta um conversor determinístico, e
  os **totais convertidos** aparecem no painel, nos saldos, nos orçamentos, na
  análise de compra e nos insights, sempre citando a taxa e a data usadas. Sem
  cotação, o valor original continua visível e nada é convertido às escondidas;
  cotação com mais de 7 dias gera aviso e com mais de 30 retém o veredito. Nenhum
  valor convertido é gravado. Ver [docs/exchange-rates.md](docs/exchange-rates.md),
  [docs/exchange-rate-conversion.md](docs/exchange-rate-conversion.md) e
  [docs/converted-totals.md](docs/converted-totals.md).
- **Relatório anual** — doze meses por categoria e moeda, com o valor convertido e
  a exportação em CSV. Ver [docs/annual-report.md](docs/annual-report.md).
- **Exportação dos dados** — seis conjuntos em CSV (lançamentos, contas, categorias,
  cartões, metas e lista de desejos) e um JSON completo com as cotações e a moeda
  base, gerados em fluxo, só para o dono e só online. O arquivo **não é
  criptografado**, e a tela avisa isso. Ver [docs/data-export.md](docs/data-export.md).
- **Dashboard** — totais do mês, taxa de poupança, evolução dos últimos seis meses
  (um livro-caixa com duas barras rotuladas por mês, receita cheia e despesa
  listrada, e um gráfico por moeda), principais categorias, alertas de orçamento,
  próximos compromissos, metas e transações recentes.
- **Insights determinísticos** — regras como "gastos 20% acima do mês anterior",
  "categoria dominante", "orçamento estourado", "compra da lista de desejos viável".
- **Linguagem visual "Caderno"** — um livro-caixa moderno: o dinheiro é tratado como
  texto, com um número grande no topo e uma frase que o explica; séries nunca se
  distinguem só pela cor. Ver [docs/design/DESIGN.md](docs/design/DESIGN.md).
- **Tema claro / escuro / sistema** e acessibilidade prática (WCAG 2.2 AA nos fluxos
  principais). A janela abre em 1280x800 e não fica menor que 1000x700.
- **Cópia local criptografada** — cópia financeira opcional, protegida por senha
  local. A interface usa um service worker (shell estático offline e atualização
  controlada), também dentro do aplicativo. Fora dele, a mesma interface web pode
  ser instalada como PWA. Ver
  [docs/pwa-offline.md](docs/pwa-offline.md).
- **Escrita offline com fila e resolução de conflitos** (o aplicativo para Windows
  não a oferece) — "offline" aqui é não alcançar a API. Transações comuns,
  orçamentos, metas, itens da lista de desejos, opções de compra e observações
  manuais de preço podem ser registrados sem conexão e enviados depois, com
  idempotência durável no servidor, versões otimistas e conflitos resolvidos pelo
  usuário (nunca mesclados automaticamente). Extratos, cartões, faturas,
  recorrentes, aportes e execução de compra continuam exigindo conexão. Como a
  chave de decifragem só vive em memória, um cofre bloqueado é ilegível até para
  o próprio aplicativo: apagar a cópia local nesse estado avisa que ela pode
  conter alterações que nunca chegaram ao servidor e exige duas confirmações,
  sem nenhum marcador de pendência em texto claro. Ver
  [docs/offline-sync.md](docs/offline-sync.md).

## Stack

| Camada | Tecnologia |
| --- | --- |
| Backend | Java 21 · Spring Boot 4.1 (Web MVC, Validation, Data JPA, Security, Session JDBC) · Flyway |
| Banco | PostgreSQL 16 (Docker Compose) · sessões persistidas via Spring Session JDBC |
| Frontend | React 19 · TypeScript · Vite · TanStack Query · React Router · Recharts |
| PWA offline | Workbox · Web Crypto · IndexedDB (leitura + fila de mutações criptografada) |
| Aplicativo para Windows | Electron · electron-builder (instalador NSIS) · electron-updater · API em app-image do `jpackage` · PostgreSQL 16 embutido (zonky) |
| Testes | JUnit 5 + MockMvc + Testcontainers · Vitest + Testing Library · Playwright |
| CI | GitHub Actions (backend, frontend e E2E) |

## Estrutura

```
Finora/
├── apps/
│   ├── api/    # Spring Boot — pacotes por domínio (account, transaction, creditcard,
│   │           # budget, commitment, goal, wishlist, purchaseanalysis, dashboard…)
│   ├── web/    # React — features por domínio + lib (api, format) + components
│   └── desktop/ # aplicativo para Windows — shell/ (Electron: janela, supervisor e
│               # atualizador) e sidecar/ (empacota a API com o jpackage)
├── docs/       # arquitetura, domínio, análise de compra, testes, roadmap
├── scripts/    # verify.ps1 (validação completa)
├── .github/workflows/ci.yml
└── docker-compose.yml
```

## Como rodar

### O aplicativo para Windows

É assim que se usa o Finora: um aplicativo para Windows 10/11 (64 bits) com instalador
por usuário, sem precisar de Docker, Java ou banco instalados. Baixe o instalador na
página de versões do projeto no GitHub. Ele ainda não tem assinatura de código paga,
então o Windows pode avisar "Editor desconhecido".

A interface, a API e o banco rodam no próprio computador (`http://127.0.0.1:57431`), e
ficar sem internet não muda o uso. A rede externa entra quando você pede **Verificar
atualizações…** no menu Ajuda (e aceita baixar), ou abre um link externo, que vai para
o navegador. Instalação, onde ficam os dados, desinstalação e atualizações:
[`docs/desktop.md`](docs/desktop.md).

### Desenvolvimento (web e Docker)

Para trabalhar no código, a API e a interface rodam separadas, com o banco em Docker.

Requisitos: **Java 21**, **Node 22.13 ou mais novo na linha 22** (ou 24+), **npm
11.21.3 ou mais novo**, **Docker** (Compose v2). Maven e browsers do Playwright são obtidos
automaticamente.

O Node 22, o Node 25, o Node 24 anterior ao 24.23 e o Node 26 anterior ao 26.14 vêm com um
npm mais antigo, que a instalação recusa. Atualize-o a partir da raiz do repositório:

```bash
npm install -g npm@11.21.3
```

```bash
# 1. Banco de dados (porta 5433 para não conflitar com um PostgreSQL nativo)
docker compose up -d

# 2. API (http://localhost:8080/api)
cd apps/api
./mvnw spring-boot:run        # Windows: .\mvnw.cmd spring-boot:run

# 3. Frontend (http://localhost:5173, com proxy para a API)
cd apps/web
npm install
npm run dev
```

Configuração via variáveis de ambiente (`.env.example` documenta todas). As
migrações Flyway criam o esquema e as categorias padrão na primeira subida.

## Testes e verificação

A suíte E2E grava dados e roda contra um container PostgreSQL descartável, nunca
contra o banco de desenvolvimento: veja o passo a passo em
[`docs/testing.md`](docs/testing.md) (seção E2E).

```bash
# Backend (usa Testcontainers — requer Docker)
cd apps/api && ./mvnw test

# Frontend
cd apps/web
npm run lint && npm run typecheck && npm run test && npm run build

# E2E (o Vite é iniciado automaticamente; com banco descartável, ver o texto acima)
npm run e2e

# Tudo de uma vez (Windows)
pwsh scripts/verify.ps1        # adicione -E2E para incluir o Playwright
```

## API

Endpoints principais (JSON, erros em RFC 9457 Problem Details):

| Recurso | Rotas |
| --- | --- |
| Autenticação | `POST /api/auth/register`, `POST /api/auth/login` (nome de usuário e senha), `POST /api/auth/recover`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET /api/auth/csrf` |
| Perfil | `PUT /api/profile`, `POST /api/profile/password`, `POST /api/profile/recovery-code` |
| Contas | `GET/POST /api/accounts`, `GET/PUT/DELETE /api/accounts/{id}` |
| Categorias | `GET/POST /api/categories`, `GET/PUT/DELETE /api/categories/{id}` |
| Transações | `GET /api/transactions?month=YYYY-MM&type=&categoryId=&search=&page=`, `POST`, `PUT/DELETE /{id}` |
| Importação de extratos | `POST/GET /api/statement-imports`, `GET/PATCH /{id}`, `PUT /{id}/csv-mapping`, `POST /{id}/reparse`, `PATCH /{id}/items/{itemId}`, `POST /{id}/confirm`, `POST /{id}/undo`, `POST /{id}/items/{itemId}/undo` |
| Regras de categoria | `GET/POST /api/category-mapping-rules`, `PUT/DELETE /{id}` |
| Cartões | `GET/POST /api/credit-cards`, `GET/PUT/DELETE /{id}`, `POST /{id}/archive`, `POST /{id}/unarchive` |
| Compras no cartão | `GET/POST /api/credit-cards/{id}/purchases`, `GET/PUT /{purchaseId}`, `POST /{purchaseId}/cancel` |
| Faturas | `GET /api/credit-cards/{id}/invoices`, `GET /{invoiceId}`, `POST /{invoiceId}/payments`, `POST /{invoiceId}/payments/{payId}/reverse`, `POST /{invoiceId}/adjustments[/{adjId}/reverse]` |
| Orçamentos | `GET /api/budgets?month=YYYY-MM`, `POST`, `PUT/DELETE /{id}` |
| Recorrentes | `GET/POST /api/commitments`, `GET /api/commitments/upcoming?months=`, `PUT/DELETE /{id}` |
| Metas | `GET/POST /api/goals`, `PUT/DELETE /{id}`, `POST /{id}/contributions` |
| Lista de desejos | `GET/POST /api/wishlist`, `GET/PUT/DELETE /{id}`, opções, compra e histórico manual em `/{id}/price-snapshots`, `price-history-summary`, `price-history-series` |
| Análise | `GET /api/wishlist/{id}/analysis` |
| Dashboard | `GET /api/dashboard?month=YYYY-MM` |
| Insights | `GET /api/insights?month=YYYY-MM` |
| Configurações | `GET/PUT /api/settings` |
| Câmbio | `GET/POST /api/exchange-rates`, `GET/PUT/DELETE /{id}`, `POST /import/preview`, `POST /import`, `GET /api/exchange-rates/convert` |
| Relatório anual | `GET /api/reports/annual`, `GET /api/reports/annual.csv` |
| Exportação | `POST /api/exports/{conjunto}.csv` (seis conjuntos) e `POST /api/exports/all.json` |

Todas as rotas de dados exigem autenticação (sessão via cookie + CSRF). Detalhes de
contratos e invariantes em [`docs/domain-model.md`](docs/domain-model.md); cartões,
faturas e parcelamento em [`docs/credit-cards.md`](docs/credit-cards.md); o método
da análise de compra em [`docs/purchase-analysis.md`](docs/purchase-analysis.md); o
modelo de segurança e posse em [`docs/security.md`](docs/security.md).

## Autenticação e posse dos dados

- Sessão server-side (Spring Security + Spring Session JDBC) por cookie HttpOnly;
  senhas com BCrypt; CSRF double-submit para o SPA. Nenhum token em `localStorage`.
- A conta entra com **nome de usuário** e senha. No cadastro o Finora mostra um
  **código de recuperação** uma única vez, e é com ele que se cria uma senha nova.
  Sem o código ninguém consegue recuperar a conta. Contrato em
  [`docs/identity.md`](docs/identity.md).
- Cada dado financeiro pertence a um usuário; leituras diretas, agregações
  (dashboard, orçamentos, contexto financeiro, análise de compra, insights) e
  referências de chave estrangeira são todas escopadas ao dono autenticado.
- Recurso de outro usuário resolve para **404**; credenciais inválidas retornam um
  erro genérico (sem enumeração de usuários).
- Dados de uma instalação v1 anterior são preservados sob um dono legado pendente e
  migrados por um fluxo de claim controlado por variável de ambiente. Ver
  [`docs/security.md`](docs/security.md).

## Status e limitações

Versão estável: multiusuário com autenticação por sessão, multi-moeda com câmbio e a
linguagem visual "Caderno". Ainda de uso local:

- **Sem MFA ou OAuth.** O Finora não envia e-mail: a recuperação de senha depende
  do código de recuperação, e sem ele ninguém consegue recuperar a conta.
- **Sem integração bancária ao vivo (Open Finance), com emissor de cartão ou
  coleta de preços** — compras de cartão e ofertas são registradas
  manualmente; transações podem ser digitadas ou importadas de um arquivo
  CSV/OFX exportado do próprio banco (ver
  [`docs/statement-import.md`](docs/statement-import.md)), nunca por conexão
  direta com a instituição financeira.
- **Transações antigas com forma de pagamento `CREDIT` são preservadas como
  "crédito legado"** e podem ser **convertidas de forma assistida** em compras
  de cartão reais (fatura, parcelas e limite), mantendo o registro original
  como auditoria — ver
  [`docs/legacy-credit-conversion.md`](docs/legacy-credit-conversion.md);
  novas compras no crédito passam pela área de Cartões.
- **Sem rate limiting distribuído de login** (adequado a um app pessoal same-origin).
- As recomendações são **projeções baseadas nos seus dados e em premissas
  configuráveis** — não são aconselhamento financeiro profissional.

Direções futuras em [`docs/roadmap.md`](docs/roadmap.md).

## Endpoints de sincronização offline

Exige sessão e CSRF como qualquer outra escrita. O proprietário vem da sessão —
o corpo não tem onde nomear um usuário. Contrato completo em
[`docs/offline-sync.md`](docs/offline-sync.md).

### POST /api/offline-sync/mutations

Reenvia um lote de mutações registradas offline.

- Body: `{ mutations: [{ clientMutationId: uuid, resourceType, operation,
  target: { serverId?: number, clientResourceId?: uuid }, baseVersion?: number,
  payload: object }] }`
- Limites: 25 operações por lote, 64 KiB por payload, 512 KiB somados. O
  `Content-Length` declarado é recusado antes de o corpo ser lido.
- Retorno: `{ results: [{ clientMutationId, resourceType, operation, status,
  clientResourceId, resourceId, version, result, conflict, error }] }` — um
  resultado por mutação, na ordem de envio.
- `status` por operação: `APPLIED`, `ALREADY_APPLIED` (recibo reconhecido, sem
  reaplicar efeito), `CONFLICT` (traz o valor do servidor e as resoluções
  possíveis) e `REJECTED` (traz `code` e `detail`).
- Erros: `200` mesmo com mutações recusadas — o status é por operação;
  `401` sem sessão; `403` sem CSRF; `422` com `code` quando o lote inteiro é
  inválido (`SYNC_BATCH_TOO_LARGE`, `SYNC_BATCH_PAYLOAD_TOO_LARGE`).

## Endpoints de notificações

Todos exigem sessão; mutações também exigem CSRF. O usuário é sempre derivado
da sessão, nunca do corpo ou query string.

### GET /api/notification-preferences

Retorna preferências de caixa, fontes e navegador do proprietário atual.

### PUT /api/notification-preferences

Valida e atualiza antecedência (1–14 dias), fontes, severidade mínima,
habilitação do navegador e privacidade de valores.

### POST /api/notifications/sync

Executa catch-up imediato e retorna contagens `created`, `updated`, `escalated`,
`resolved`, `reactivated` e `unchanged`.

### GET /api/notifications

Retorna envelope paginado estável. Aceita `filter`, `page` e `size` (máx. 100).

### GET /api/notifications/unread-count

Conta revisões ativas, visíveis e não lidas sem carregar a caixa.

### POST /api/notifications/{id}/{action}

Ações idempotentes `read`, `unread`, `dismiss`, `restore` e `snooze`; ids de
outro proprietário respondem 404. `snooze` recebe `{ until: instant }` dentro
dos próximos 30 dias. `POST /api/notifications/read-all` cobre a caixa ativa.

### POST /api/notifications/browser-claims

Reivindica atomicamente até dez revisões elegíveis para alertas foreground,
sem marcá-las como lidas. Valores só aparecem quando autorizados.

## Licença

[MIT](LICENSE)
