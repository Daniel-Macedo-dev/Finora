# Sidecar da API (perfil `desktop`)

Notas de projeto da fase 1 (lado Java): a API Spring Boot
como processo local autônomo no Windows, com PostgreSQL 16 embutido.

## Como o perfil sobe

`--spring.profiles.active=desktop` (ou `SPRING_PROFILES_ACTIVE=desktop`):

- Escuta só em `127.0.0.1`, numa porta fixa (ver "Servir a web"): **27431**
  quando iniciada pelo shell, que passa `FINORA_DESKTOP_PORT=27431`; **57431**
  quando iniciada sozinha, sem a variável (`0` = porta livre escolhida pelo SO,
  só para testes).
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

## Servir a web

No perfil `desktop` a própria API serve o build da web (`apps/web/dist`) na
mesma origem de `/api`, a partir de `classpath:/static`.

- **Origem e porta de escuta são coisas separadas.** A origem da janela
  (`http://127.0.0.1:57431`) é a chave do cofre offline (IndexedDB) e do service
  worker: uma origem que muda esvaziaria o cofre aos olhos do usuário. A API escuta na
  **27431** (`server.port: ${FINORA_DESKTOP_PORT:57431}`; o shell define a variável),
  porque o Windows pode reservar a 57431, que está na faixa dinâmica. O Chromium do
  shell é mandado conectar na 27431. Porta de escuta ocupada ou recusada = a API não
  sobe (o shell mostra o erro); não há porta alternativa.
- **Fallback de SPA** (`DesktopWebConfig`): arquivo existente vence; caminho sem
  extensão fora de `/api` devolve `index.html` (deep links e reload funcionam).
  `/api/**` não muda e um `/api/...` desconhecido nunca vira `index.html`. Arquivo
  com extensão que não existe (`/assets/x-123.js`) é 404, não HTML. `sw.js`,
  `workbox-*.js` e `manifest.webmanifest` saem como os arquivos reais; `index.html`
  e `sw.js` com `Cache-Control: no-cache`, `/assets/**` com `immutable`.
- **Segurança**: uma cadeia extra do Spring Security (`@Order(1)`, só no perfil
  `desktop`) libera GET/HEAD fora de `/api` e `/error`, sem CSRF e sem sessão. A
  cadeia de `SecurityConfig` segue dona de `/api` e não foi alterada.
- **Host check** (`DesktopHostFilter`, precedência máxima, cobre estáticos e `/api`):
  `Host: 127.0.0.1:<porta real>`, `localhost:<porta real>` e, com
  `finora.desktop.origin-port` (`FINORA_DESKTOP_ORIGIN_PORT`, que o shell define como
  57431), exatamente `127.0.0.1:<porta de origem>`, nunca `localhost:<porta de origem>`.
  Qualquer outro recebe `421`. Em branco, vale só a porta real; um valor que não seja
  porta (1 a 65535) impede a partida. Defesa contra DNS rebinding.
- **Parada limpa**: `POST /desktop/shutdown` com o cabeçalho `X-Finora-Shell-Token`
  igual a `FINORA_DESKTOP_SHUTDOWN_TOKEN`. Sem a variável, o endpoint não existe
  (404); token errado ou ausente, `403`; certo, `204` e ~200 ms depois o contexto
  fecha (pool e PostgreSQL param pelos hooks de sempre) e a JVM sai com status 0.
  O token nunca é logado; o Host check vale para ele também.
- **Build**: o jar padrão **não** leva a web. O perfil Maven `desktop-web` copia
  `../web/dist` para `classes/static` (falha se `dist/index.html` não existir):
  `apps/api/mvnw.cmd -f apps/api/pom.xml -B -DskipTests -Pdesktop-web package`.
  `build-app-image.ps1 -WithWeb` confere `apps/web/dist/index.html` e passa
  `-Pdesktop-web` ao Maven; o script **não** roda o build da web (rode
  `npm --prefix apps/web run build` antes). Sem `-WithWeb`, nada muda.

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

Servir a web: `DesktopWebServingTest`, `DesktopWebDefaultProfileTest`,
`DesktopShutdownEndpointTest` e `DesktopShutdownOffTest` são fatias MockMvc sem
banco (o `SecurityConfig` real mais só os beans novos, com um build falso em
`src/test/resources/desktop-web-test`); `DesktopServesWebTest` sobe o app inteiro
com HTTP real e `Host` por socket; `DesktopPortDefaultTest` lê o
`application-desktop.yml` (porta padrão 57431); `DesktopOriginPortTest` (fatia com o
`SecurityConfig` e o `CorsConfig` reais) e `DesktopOriginPortSettingTest` cobrem o
Host check, o CORS, o CSRF e a parada com a porta de origem diferente da porta real.

## Build and run

Fase 2: app-image do `jpackage` com runtime do `jlink`, sem Java nem Docker na
máquina. Scripts PowerShell na raiz do repositório (Windows, JDK 21 completo em
`JAVA_HOME`, com o JDK do Adoptium como fallback):

```powershell
# Gera build\out\FinoraApi\FinoraApi.exe (launcher de console)
powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/sidecar/build-app-image.ps1

# Idem, mais build\out\FinoraApiV2: o mesmo jar com os .sql da pasta dada em
# BOOT-INF/classes/db/migration (só na cópia; nada vai para src/main)
powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/sidecar/build-app-image.ps1 -ExtraMigrationDir apps/api/src/test/resources/desktop-extra-migration/db/migration

# Smoke: sobe, cria dados, para, sobe de novo e confere que os dados ficaram
powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/sidecar/smoke.ps1 -ImageDir apps/desktop/sidecar/build/out/FinoraApi

# Atualização v1 -> v2 (migração 999 aplicada sobre o mesmo diretório de dados)
powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/sidecar/smoke.ps1 -Upgrade -ImageDirV1 apps/desktop/sidecar/build/out/FinoraApi -ImageDirV2 apps/desktop/sidecar/build/out/FinoraApiV2
```

- O build termina com `APP-IMAGE OK <pasta> <MB>`; o smoke, com
  `SMOKE HEALTHY OK` (ou `UPGRADE OK`). Falha = saída diferente de zero.
- Os módulos do runtime vêm do `jdeps` (recursivo, sobre o jar desempacotado)
  somados a uma lista fixa; se o `jdeps` falhar, o build avisa e usa só a lista
  fixa. Já faltou `java.compiler` (`javax.lang.model`, usado pelo AOT do Spring
  Data) numa lista só fixa: um módulo faltando só aparece na partida.
- Opções da JVM no launcher: `-Dspring.profiles.active=desktop`, `-Xmx384m`,
  `-XX:+UseSerialGC`, `-XX:TieredStopAtLevel=1`, `-XX:-UsePerfData`,
  `-XX:MaxMetaspaceSize=192m`, `-XX:ReservedCodeCacheSize=64m`,
  `-XX:MinHeapFreeRatio=10` e `-XX:MaxHeapFreeRatio=30`.
- O smoke tira `JAVA_HOME` e todo `java.exe` do `PATH` do processo filho, grava
  logs (`*.out.log`, `*.err.log`) ao lado do diretório de dados e guarda tudo em
  `build\smoke-<id>\` (ignorado pelo Git; apagado quando o smoke passa, salvo
  `-KeepData`). Só encerra processos que ele mesmo subiu: a árvore do launcher e
  o `postgres.exe` cujo `-D` é o diretório de dados da execução.
- Parada: Ctrl+C no console oculto do launcher (JVM hooks → Spring close →
  `pg_ctl stop`). `taskkill` sem `/F` não parou o app nos testes (console sem janela).
  Se o Ctrl+C não parar o app em 90 s, o smoke tenta `taskkill`, depois
  `Stop-Process`, e **falha**: uma parada que precisou de força não prova parada
  limpa. O smoke reabilita o Ctrl+C no próprio processo antes de subir o app,
  porque shells destacados o herdam desabilitado.
- Medidas nesta máquina (Windows 11): image com ~133 MB; parada em ~1-2 s. No
  app desktop desempacotado, como instalado (mediana de 3): 12,5 s até a tela de
  login numa abertura posterior à primeira; working set de 881 MB somando
  Electron (~379 MB), API (~402 MB) e PostgreSQL (~105 MB, 7 processos). A
  memória compartilhada é contada em cada processo, então a soma superestima.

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
