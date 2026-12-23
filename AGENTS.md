# Finora: entrada para agentes

Antes de trabalhar aqui, leia o `README.md` e depois `docs/roadmap.md`, nas
seções "Estado atual: versão estável" e "Próxima grande etapa". Em seguida leia
`docs/architecture.md`, `docs/testing.md`, `docs/security.md` e o doc do domínio
que você vai tocar (`docs/<domínio>.md`). Confronte com o estado atual do Git
antes de agir: os docs às vezes ficam atrás do código. Se discordarem, vale o
código, e a divergência é registrada junto com a mudança.

Esta entrada não autoriza implementação, gasto, publicação, tag ou release. O
trabalho é delimitado por um pedido explícito do mantenedor.

## O que é o produto

O Finora é um aplicativo para Windows, que a pessoa baixa e instala. Não é um
site nem um aplicativo de celular: `apps/web` é a interface que a janela do
aplicativo mostra. Sem pedido explícito, não se trabalha em larguras de celular,
em segunda aba do navegador nem em site hospedado. As telas são desenhadas e
capturadas nos tamanhos de janela 1280x800 (ao abrir), 1000x700 (mínimo) e
1920x1080, nos temas claro e escuro. O web continua sendo compilado e testado
como aplicação web no CI.

## Estrutura

- `apps/api`: Spring Boot 4.1 com Java 21 e Maven wrapper. Pacotes por domínio
  em `com.finora.api.*`. Migrações Flyway em `src/main/resources/db/migration`.
- `apps/web`: React 19, Vite e TypeScript. `src/features/<domínio>`,
  `src/components`, `src/lib` e `src/offline` (cofre e fila). E2E em `e2e/`.
- `apps/desktop`: aplicativo para Windows (`shell/` e `sidecar/`). Ver
  `docs/desktop.md`.
- `docs/`: arquitetura, domínios, testes, segurança e roadmap, em pt-BR.
- `scripts/verify.ps1`: validação local. `.github/workflows/ci.yml`: backend,
  frontend, e2e e desktop-shell (este não é check obrigatório).
- `docker-compose.yml`: PostgreSQL 16 na porta 5433, o banco de
  desenvolvimento (não o do e2e).

## Comandos (da raiz)

- Instalar o web: `npm --prefix apps/web ci`.
- Web: `npm --prefix apps/web run lint`, `run typecheck`, `run test`,
  `run build` e, depois do build, `run verify:pwa`.
- API: localmente, só as classes de teste alteradas e as dos chamadores,
  `apps/api/mvnw -f apps/api/pom.xml -B test -Dtest=...` (no Windows,
  `apps\api\mvnw.cmd`). Exige Docker (Testcontainers). A suíte completa
  (`mvnw verify`) é o check obrigatório do CI "Backend (tests + verify)", não um
  passo local.
- E2E: a suíte grava dados (registra usuários e altera transações via
  `docker exec`), então roda contra um Postgres descartável, nunca contra o
  banco de desenvolvimento. Suba o container
  `docker run -d --name finora-e2e-<id> -p <porta livre>:5432 -e POSTGRES_DB=finora -e POSTGRES_USER=finora -e POSTGRES_PASSWORD=finora_dev postgres:16.6-alpine`,
  depois a API com `FINORA_DB_URL=jdbc:postgresql://localhost:<porta>/finora`
  e `FINORA_CORS_ALLOWED_ORIGINS=http://localhost:4173`, depois
  `FINORA_PG_CONTAINER=finora-e2e-<id> npm --prefix apps/web run e2e` (a
  variável é lida por `e2e/legacy-conversions.spec.ts` e
  `e2e/visual-qa.spec.ts`). Ao terminar, `docker stop finora-e2e-<id>` e
  `docker rm finora-e2e-<id>`. Ver `docs/testing.md`, seção E2E.
- QA visual: `VISUAL_QA=1` nas suítes `e2e/*visual*.spec.ts`; as capturas vão
  para `qa-screenshots/`, que não é versionado.
- O aceite usa a forma do CI (o check "Backend (tests + verify)" para a API e
  `verify:pwa` para o web), não só o `scripts/verify.ps1`.

## Convenções do repositório

- Interface em português do Brasil. Código, banco e API em inglês. Docs em pt-BR.
- Trabalho de tela: leia antes `docs/design/DESIGN.md`.
- Commits em inglês: uma frase no imperativo, com maiúscula inicial, sem ponto
  final e sem prefixo `feat:`/`fix:`. Corpo explicando o porquê quando a mudança
  não é óbvia. Uma unidade lógica por commit.
- O dono do dado vem sempre de `CurrentUserProvider`, nunca do corpo ou da
  query. Recurso de outro usuário responde 404.
- Dinheiro em `BigDecimal`, sem ponto flutuante. Toda quantia anda com a sua
  moeda. Moedas diferentes não se somam (`CurrencyTotals`).
- Código novo de UI não usa `formatBRL` nem `<Money>` sem `currency` (ver
  `docs/multi-currency-fallbacks.md`).
- O frontend não calcula regra financeira: exibe o que a API devolve. A API
  expõe DTOs (records) e erros RFC 9457.
- Esquema só por Flyway (`ddl-auto: validate`). Migração existente não se
  edita: mudança de esquema vira uma migração nova, com teste a partir de um
  banco populado, como as existentes.
- Lógica de datas recebe o `Clock` injetado. Testes usam datas relativas ao
  relógio, não ao calendário: o CI roda em UTC e a máquina local pode estar em
  outro fuso.
- Testes de comportamento, não de snapshot. E2E com localizadores acessíveis
  (roles e labels), dados criados pela API pública e fixtures sintéticas.
- Ao fechar uma fatia, atualize o doc do domínio, `docs/testing.md` e
  `docs/roadmap.md`.
- EditorConfig: LF, 2 espaços, Java com 4; `.cmd`/`.ps1` em CRLF.

## Limites

- Repositório público: nada de dado financeiro real, extrato, credencial ou
  nota interna de ferramenta no Git.
- Não ler, copiar nem commitar segredos (`.env`, `.env.local`, tokens). Só o
  `.env.example` é referência.
- Sem push forçado, rebase de `main`, reescrita de histórico ou troca de
  remoto.
- Sem coleta externa de preços, scraping nem "IA financeira" (fora de escopo
  no `docs/roadmap.md`).
- Sem afrouxar posse, CSRF ou sessão para fazer um teste passar.
