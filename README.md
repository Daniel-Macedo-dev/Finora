# Finora

Aplicativo para Windows de gestão financeira pessoal e planejamento de compras, que
você instala e usa no próprio computador. Ele mostra para onde o dinheiro está indo e
ajuda a decidir **o que, quando e como comprar**, com análises determinísticas feitas
sobre os seus próprios dados.

![Tela inicial (Extrato): saldo, contas atrasadas, anotação do gasto de hoje e o que vem pela frente](docs/images/extrato.png)

![Tela de orçamentos: as categorias em quadros separados por situação, estourado, perto do limite e saudável, com o gasto e o limite de cada uma](docs/images/orcamentos.png)

*Dados fictícios. A tela de orçamentos é a do código atual e ainda não está na versão 1.2.0.*

## Baixar

**[Baixar a versão mais recente](https://github.com/Daniel-Macedo-dev/Finora/releases/latest)**:
o arquivo é o `Finora-Setup-<versão>.exe`, para Windows 10 ou 11 (64 bits). A instalação é
por usuário, sem precisar de Docker, Java ou banco de dados instalados.

O instalador ainda não tem assinatura de código paga, então o Windows pode avisar
**"Editor desconhecido"**. Se o arquivo veio da página oficial acima, escolha **Mais
informações** e depois **Executar assim mesmo**.

A interface, a API e o banco rodam no próprio computador, e ficar sem internet não muda
o uso. A rede externa entra quando você pede **Verificar atualizações…** no menu Ajuda
(e aceita baixar), ou abre um link externo, que vai para o navegador. Onde ficam os
dados, atualizações e desinstalação: [docs/desktop.md](docs/desktop.md).

## O que ele faz

A interface é em português do Brasil; código, banco e API são em inglês.

**Dia a dia**

- Contas corrente, poupança e dinheiro, com saldo calculado a partir do histórico.
- Receitas e despesas com categoria, conta, forma de pagamento, busca e filtros.
- Importação de extratos CSV e OFX, com pré-visualização, sem duplicar e com desfazer
  ([detalhes](docs/statement-import.md)).
- Cartões de crédito com faturas, parcelas e pagamento total ou parcial
  ([detalhes](docs/credit-cards.md)).
- Recorrentes semanais, mensais ou anuais que viram lançamentos, na mão ou
  automaticamente ([detalhes](docs/recurring-automation.md)).

**Planejamento**

- Orçamentos mensais por categoria: saudável, perto do limite ou estourado.
- Previsão de caixa, com menor saldo projetado e primeira data de saldo negativo
  ([detalhes](docs/forecast.md)).
- Metas de poupança, com aportes e sugestão de contribuição mensal.
- Lista de desejos com várias ofertas por item (à vista ou parcelado, frete e taxas) e
  [histórico manual de preços](docs/wishlist-price-history.md).
- [Análise de compra](docs/purchase-analysis.md): comprar à vista, parcelar ou aguardar,
  com a conta explicada. Sem IA e sem nota mágica.

**Acompanhar**

- Resumo do mês e evolução dos últimos seis meses.
- [Observações automáticas](docs/insights.md), como gasto 20% maior que no mês anterior.
- [Central de notificações](docs/notifications.md), com alertas opcionais enquanto o
  Finora está aberto e valores ocultos por padrão.
- [Relatório anual](docs/annual-report.md) e [exportação](docs/data-export.md) em CSV e
  JSON. O arquivo exportado **não é criptografado**.

**Moedas**

- Oito moedas (BRL, USD, EUR, GBP, CAD, AUD, CHF e JPY); moedas diferentes nunca se
  somam sem cotação.
- Cotações digitadas ou importadas de CSV ([detalhes](docs/exchange-rates.md)) e
  [totais convertidos](docs/converted-totals.md) que citam a taxa e a data. Cotação com
  mais de 7 dias gera aviso; com mais de 30, o veredito é retido
  ([conversão](docs/exchange-rate-conversion.md)).

**Conta, telas e uso sem conexão**

- Multiusuário: entrada por usuário e senha, com os dados de cada um isolados. **Guarde o
  código de recuperação** do cadastro: sem ele, ninguém recupera uma senha esquecida
  ([identidade](docs/identity.md), [segurança](docs/security.md)).
- Tema claro, escuro ou do sistema e acessibilidade prática (WCAG 2.2 AA nos fluxos
  principais). [Linguagem visual "Caderno"](docs/design/DESIGN.md).
- [Cópia local criptografada](docs/pwa-offline.md) para consulta, opcional e protegida
  por senha. Fora do aplicativo, a mesma interface pode ser instalada como PWA.
- [Escrita offline](docs/offline-sync.md) com fila e conflitos resolvidos por você,
  **só na versão web**; o aplicativo para Windows não a oferece.

## Stack

| Camada | Tecnologia |
| --- | --- |
| Backend | Java 21 · Spring Boot 4.1 (Web MVC, Validation, Data JPA, Security, Session JDBC) · Flyway |
| Banco | PostgreSQL 16 · sessões persistidas via Spring Session JDBC |
| Frontend | React 19 · TypeScript · Vite · TanStack Query · React Router · Recharts |
| PWA offline | Workbox · Web Crypto · IndexedDB |
| Aplicativo para Windows | Electron · electron-builder (NSIS) · electron-updater · `jpackage` · PostgreSQL embutido (zonky) |
| Testes e CI | JUnit 5 · MockMvc · Testcontainers · Vitest · Testing Library · Playwright · GitHub Actions |

## Rodar para desenvolvimento

Aqui a API e a interface rodam separadas, com o banco em Docker.

Requisitos: **Java 21**, **Node 22.13 ou mais novo na linha 22** (ou 24+), **npm 11.21.3
ou mais novo** e **Docker** (Compose v2). O Maven vem pelo wrapper do repositório.

O Node 22, o Node 25, o Node 24 anterior ao 24.23 e o Node 26 anterior ao 26.14 vêm com um
npm mais antigo, que a instalação recusa. Para atualizar, na raiz do repositório:

```bash
npm install -g npm@11.21.3
```

```bash
# 1. Banco de dados (porta 5433, para não conflitar com um PostgreSQL nativo)
docker compose up -d

# 2. API (http://localhost:8080/api), em um terminal
cd apps/api
./mvnw spring-boot:run        # Windows: .\mvnw.cmd spring-boot:run

# 3. Interface (http://localhost:5173, com proxy para a API), em outro terminal
cd apps/web
npm install
npm run dev
```

O arquivo [`.env.example`](.env.example) documenta as variáveis de ambiente. As
migrações Flyway criam o esquema na primeira subida, e cada usuário recebe as categorias
padrão no cadastro.

O código fica em `apps/api` (Spring Boot, pacotes por domínio), `apps/web` (React) e
`apps/desktop` (casca Electron e empacotamento da API). Mais:
[arquitetura](docs/architecture.md), [modelo de domínio](docs/domain-model.md),
[API](docs/api.md) e [construção do aplicativo](apps/desktop/README.md).

## Testes

```bash
# Backend (usa Testcontainers, requer Docker); a partir da raiz
cd apps/api && ./mvnw test

# Interface; a partir da raiz
cd apps/web
npm run lint && npm run typecheck && npm run test && npm run build

# Casca do aplicativo para Windows; a partir da raiz
npm --prefix apps/desktop/shell ci && npm --prefix apps/desktop/shell test

# Backend e interface de uma vez (Windows)
pwsh scripts/verify.ps1        # adicione -E2E para incluir o Playwright
```

A suíte E2E (`npm run e2e`) grava dados: rode contra um PostgreSQL descartável, **nunca**
contra o banco de desenvolvimento. Ela precisa da API no ar e do navegador do Playwright
(`npx playwright install chromium`, em `apps/web`). O passo a passo está em
[docs/testing.md](docs/testing.md#e2e-appswebe2e).

## Status e limitações

Versão estável, ainda de uso local. O que vem depois está em
[docs/roadmap.md](docs/roadmap.md).

- **Sem MFA ou OAuth.** O Finora não envia e-mail: a senha só se recupera com o código de
  recuperação.
- **Sem integração com banco (Open Finance), com emissor de cartão ou coleta de preços.**
  Compras no cartão e ofertas são registradas à mão; transações são digitadas ou
  importadas de um CSV/OFX exportado do seu banco.
- **Transações antigas com forma de pagamento `CREDIT`** ficam como "crédito legado" e
  podem ser [convertidas de forma assistida](docs/legacy-credit-conversion.md) em compras
  de cartão. Novas compras no crédito passam pela área de Cartões.
- **Sem rate limiting distribuído de login** (adequado a um app pessoal same-origin).
- As recomendações são **projeções baseadas nos seus dados e em premissas configuráveis**,
  não aconselhamento financeiro profissional.

## Licença

[MIT](LICENSE)
