# Sidecar da API (perfil `desktop`)

Notas de projeto da fase 1 (lado Java) do spike F-DESK D3: a API Spring Boot
como processo local autônomo no Windows, com PostgreSQL 16 embutido.

## Como o perfil sobe

`--spring.profiles.active=desktop` (ou `SPRING_PROFILES_ACTIVE=desktop`):

- Escuta só em `127.0.0.1`. Porta livre escolhida pelo SO (`server.port: 0`);
  `FINORA_DESKTOP_PORT` fixa uma porta.
- Sobe o PostgreSQL 16 embutido (zonky `embedded-postgres` 2.2.3 + binários
  `windows-amd64` 16.16.0) antes do Flyway, em `127.0.0.1` e porta livre
  própria, banco `finora`, usuário `finora`. As migrações existentes e o
  `ddl-auto: validate` rodam sem mudança; o Spring Session JDBC usa o mesmo
  banco.
- Diretório base: `FINORA_DESKTOP_DATA_DIR`, ou `%LOCALAPPDATA%\Finora`
  (fallback: `<user.home>\AppData\Local\Finora`).
  - `<base>\pgdata`: o cluster PostgreSQL. É uma subpasta própria para que o
    `initdb` sempre ache o diretório vazio na primeira execução, mesmo que o
    shell tenha posto outros arquivos em `<base>`.
  - `<base>\api.port`: a porta HTTP, só o número.
- Avisa a porta de duas formas, depois que o servidor web está no ar: uma linha
  `FINORA_API_PORT=<n>` no stdout e o arquivo `api.port` (escrito por
  rename atômico). O arquivo é apagado ao encerrar e também no início da
  próxima execução.

## Health

A API não tem Actuator e nenhum endpoint de saúde público, e não mexemos na
segurança. O GET não autenticado mais leve é `GET /api/auth/csrf`, que
responde `204` sem corpo (e entrega o cookie `XSRF-TOKEN`). O shell usa esse
caminho para confirmar que a porta lida de `api.port` ainda é da API viva.

## Ciclo de vida

- Encerrar (SIGTERM, fechar o contexto): o pool é fechado e depois o
  PostgreSQL recebe `pg_ctl stop` (fast shutdown, com checkpoint). Os dados
  ficam (`cleanDataDirectory=false`; o padrão da biblioteca apagaria tudo).
- Morte brusca (kill do PostgreSQL ou da JVM): sobra `postmaster.pid`.
  Antes de subir, `StalePostmasterPid` remove o arquivo quando o pid não
  existe ou pertence a um processo que provadamente não é `postgres` (o caso
  de pid reaproveitado pelo Windows, em que o PostgreSQL se recusaria a
  subir). Se for um `postgres` vivo, deixa como está e o PostgreSQL recusa
  (instância órfã de verdade). Depois disso o PostgreSQL refaz o WAL (crash
  recovery) na partida. Não medimos o que o zonky/PostgreSQL fariam sozinhos
  com um pid morto: o spike sempre limpa antes.
- Durabilidade: a biblioteca vem com `fsync=off` e `synchronous_commit=off`
  (pensada para testes). O perfil força `fsync=on`, `synchronous_commit=on` e
  `full_page_writes=on`.

## Testes

`apps/api/src/test/java/com/finora/api/desktop/Desktop*Test` (só Windows, via
`@EnabledOnOs`): partida e porta anunciada, parada limpa e dados mantidos,
kill brusco, `postmaster.pid` de processo morto, `postmaster.pid` com pid
reaproveitado por processo vivo, e atualização v1→v2 com uma migração extra
(`desktop-extra-migration/V999`). Usam HTTP real em portas 57000-57999. Comando
focal: `apps/api/mvnw.cmd -f apps/api/pom.xml -B test -Dtest=Desktop*Test`.

## Pontos em aberto para as próximas fases

- **Autenticação do PostgreSQL**: o `initdb` da biblioteca usa `trust`. Só
  escuta em loopback, mas qualquer processo do usuário (ou de outro usuário
  da máquina) conecta como `postgres`/`finora` sem senha. Trocar por senha
  gerada e guardada no cofre do shell (scram) antes de distribuir.
- **Cookie de sessão**: `SameSite=Lax` não vai em requisições entre sites. A
  webview do Tauri (`tauri.localhost`) falando com `127.0.0.1:<porta>` é entre
  sites, então o login por cookie não funcionaria como está. Decidir na fase
  do shell: proxy pela própria origem do shell, ou ajuste de sessão (fora do
  escopo desta fase, que não toca identidade/segurança).
- **Locale do cluster**: o `initdb` herda o locale do Windows do usuário e o
  cluster guarda isso para sempre. A ordenação (`ORDER BY` com acento) pode
  diferir do Postgres de desenvolvimento. Avaliar fixar um locale no `initdb`.
- **Binários**: a biblioteca extrai o PostgreSQL para uma pasta temporária
  (`%TEMP%\embedded-pg`) na primeira partida. Para o instalador, avaliar
  empacotar/extrair em `<base>\bin` e apontar a biblioteca para lá.
- **Tamanho**: o jar com os binários 16.16.0 do Windows tem cerca de 24 MB a
  mais; as dependências transitivas darwin/linux 14.x foram excluídas no pom.
- **CORS**: os origins do `application-desktop.yml` são provisórios.
