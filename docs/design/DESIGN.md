---
version: alpha
name: Finora Caderno
description: Direção visual editorial e calma para o Finora, um livro-caixa moderno em que os números são os protagonistas.
colors:
  primary: "#0b5d49"
  secondary: "#3c4a42"
  tertiary: "#855000"
  neutral: "#f1f4f2"
  bg-page: "#f1f4f2"
  surface: "#ffffff"
  surface-subtle: "#e8eeea"
  surface-inset: "#dfe7e2"
  ink: "#0f1b15"
  ink-secondary: "#3c4a42"
  ink-muted: "#4f5e55"
  border: "#d3dcd6"
  border-strong: "#76867d"
  brand: "#0b5d49"
  brand-on: "#ffffff"
  brand-soft: "#d9eee6"
  brand-ink: "#0b5d49"
  positive: "#09663a"
  negative: "#b3261e"
  warning: "#855000"
  info: "#1d5c88"
  focus: "#0b5d49"
  chart-income: "#0b7a5b"
  chart-expense: "#c2410c"
  chart-grid: "#dfe7e2"
  cat-1: "#0b7a5b"
  cat-2: "#2f6ea6"
  cat-3: "#a86a00"
  cat-4: "#7a4aa0"
  cat-5: "#c2410c"
  cat-other: "#66756c"
colorsDark:
  bg-page: "#0d1411"
  surface: "#141d19"
  surface-subtle: "#1b2621"
  surface-inset: "#243029"
  ink: "#eaf1ed"
  ink-secondary: "#b4c1b9"
  ink-muted: "#97a69d"
  border: "#26332d"
  border-strong: "#70827a"
  brand: "#5ad3a9"
  brand-on: "#05231a"
  brand-soft: "#173a2e"
  brand-ink: "#7fe0be"
  positive: "#62d68c"
  negative: "#ff8f86"
  warning: "#f0b44d"
  info: "#80bde8"
  focus: "#7fe0be"
  chart-income: "#4cc79c"
  chart-expense: "#ff9a6b"
  chart-grid: "#26332d"
  cat-1: "#4cc79c"
  cat-2: "#6aa8e0"
  cat-3: "#e0a63a"
  cat-4: "#b58be0"
  cat-5: "#ff9a6b"
  cat-other: "#8d9c93"
typography:
  display:
    fontFamily: Source Serif 4
    fontSize: 5.25rem
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "-0.025em"
    fontFeature: "'lnum' 1, 'tnum' 1"
  headline:
    fontFamily: Source Serif 4
    fontSize: 2.5rem
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: "-0.015em"
  title:
    fontFamily: Source Serif 4
    fontSize: 1.375rem
    fontWeight: 500
    lineHeight: 1.25
  figure:
    fontFamily: Source Serif 4
    fontSize: 2rem
    fontWeight: 500
    lineHeight: 1.15
    fontFeature: "'lnum' 1, 'tnum' 1"
  body-lg:
    fontFamily: Inter Variable
    fontSize: 1.125rem
    fontWeight: 400
    lineHeight: 1.55
  body-md:
    fontFamily: Inter Variable
    fontSize: 0.9375rem
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: Inter Variable
    fontSize: 0.8125rem
    fontWeight: 500
    lineHeight: 1.4
  caption:
    fontFamily: Inter Variable
    fontSize: 0.75rem
    fontWeight: 400
    lineHeight: 1.4
rounded:
  sm: 8px
  md: 12px
  lg: 20px
  full: 999px
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  xxl: 48px
  section: 64px
components:
  button-primary:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.brand-on}"
    rounded: "{rounded.sm}"
    height: 48px
    padding: 0 16px
  button-primary-hover:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.brand-on}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    height: 48px
    padding: 0 14px
  nav-item:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.ink-secondary}"
    rounded: "{rounded.sm}"
    height: 40px
    padding: 0 12px
  nav-item-active:
    backgroundColor: "{colors.brand-soft}"
    textColor: "{colors.brand}"
  hero-balance:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.ink}"
    typography: "{typography.display}"
  stat-row:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.ink}"
    typography: "{typography.figure}"
  card-credit:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: 16px
  table-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body-md}"
    height: 48px
  badge-warning:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.warning}"
    rounded: "{rounded.full}"
  badge-negative:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.negative}"
    rounded: "{rounded.full}"
  badge-positive:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.positive}"
    rounded: "{rounded.full}"
  text-muted:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-muted}"
    typography: "{typography.caption}"
---

## Overview

A direção escolhida se chama **Caderno**: um livro-caixa moderno. O Finora é um app calmo e sério, usado todos os dias para conferir números; por isso a interface trata o dinheiro como texto de livro, com um número grande e legível no topo e uma frase que o explica, e não como um painel de cartões iguais. A intenção, em uma frase: **"seu dinheiro, em ordem, escrito com calma"**.

Três decisões sustentam a direção:

1. **Hierarquia por escala, não por caixa.** O saldo em reais é a única coisa em tamanho de destaque (tier `display`). Seções são separadas por filetes (`border`) e títulos, não por cartões empilhados. Cartões com elevação ficam só onde o objeto é um objeto (o cartão de crédito).
2. **Uma serifa para os números e os títulos, uma sans para o resto.** A serifa dá peso e confiança aos valores; a sans (Inter Variable, já empacotada no app) cuida de tabelas, formulários e rótulos.
3. **Moeda sempre presente e nunca somada.** Cada valor carrega seu símbolo (`R$`, `US$`, `JP¥`); o resumo mostra um total por moeda (saldo em reais em destaque, demais moedas em lista própria). Nada de soma entre moedas.

Fontes: os especímenes em `docs/design/directions/` usam pilhas de sistema (Iowan Old Style/Georgia no lugar de Source Serif 4; Segoe UI no lugar de Inter) porque rodam offline. Na implementação, hospedar Source Serif 4 (variável, pesos 400–600, com `lnum` e `tnum`) e manter Inter Variable via `@fontsource-variable`. A escolha da serifa é a única parte da direção que o mantenedor pode trocar sem refazer o sistema; qualquer serifa com algarismos lining e tabulares serve.

## Colors

Paleta mineral de verde-pinho sobre cinza-esverdeado, sem creme nem terracota. O verde `brand` é a única cor de ação; âmbar (`warning`) e vermelho (`negative`) só aparecem como estado.

Tema claro, relações de contraste medidas (WCAG 2.x). O tema escuro vem do bloco `colorsDark` e é de primeira classe, com a mesma estrutura:

| Par (texto/controle sobre fundo) | Claro | Escuro |
|---|---|---|
| `ink` sobre `surface` | 17,68 | 15,01 |
| `ink` sobre `bg-page` | 15,96 | 16,27 |
| `ink-secondary` sobre `surface` | 9,33 | 9,24 |
| `ink-muted` sobre `surface` | 6,85 | 6,77 |
| `ink-muted` sobre `surface-inset` | 5,44 | 5,40 |
| `brand-ink` sobre `surface` | 7,85 | 10,91 |
| `brand-ink` sobre `brand-soft` | 6,47 | 7,92 |
| `brand-on` sobre `brand` (botão) | 7,85 | 8,98 |
| `positive` sobre `surface` | 7,06 | 9,44 |
| `negative` sobre `surface` | 6,54 | 7,81 |
| `warning` sobre `surface` | 6,68 | 9,30 |
| `info` sobre `surface` | 7,15 | 8,50 |
| `border-strong` (controles) sobre `surface` | 3,83 | 4,23 |
| `focus` sobre `surface` | 7,85 | 10,91 |
| `chart-income` sobre `surface` | 5,32 | 8,16 |
| `chart-expense` sobre `surface` | 5,18 | 8,27 |
| `cat-3` (a mais fraca das séries) sobre `surface` | 4,44 | 7,94 |

Todo texto passa de 4,5:1 e todo controle e série de gráfico passa de 3:1 nos dois temas. Isso corrige as falhas do baseline: bordas de controle entre 1,30 e 1,98:1 (C-2), paleta de gráfico abaixo de 3:1 no claro (C-4), `ink-muted` sobre fundo inset e subtle (C-5) e texto branco sobre marca no escuro (C-6; no escuro o texto sobre `brand` é escuro, `brand-on`). Os tokens que o código usava sem definir (`--accent`, `--border-subtle`, `--danger-ink`, `--surface-subtle`, C-3) deixam de existir: cada papel acima tem nome único.

Regras de uso:

- Cor nunca é o único sinal. Despesa e receita levam sinal e rótulo; orçamento estourado leva texto "Excedeu em R$ x" além do vermelho; no gráfico de evolução a barra de despesas é listrada e a de receitas é cheia.
- Gráficos usam `chart-income`/`chart-expense` para o par receita/despesa e `cat-1`…`cat-5` mais `cat-other` para categorias, sempre com a legenda ou o rótulo direto ao lado.
- Estados de erro, aviso e sucesso usam `negative`, `warning`, `positive` como cor de texto sobre `surface`, nunca sobre fundos que não tenham sido medidos.

## Typography

Seis camadas de tamanho, duas famílias.

| Papel | Família | Tamanho | Uso |
|---|---|---|---|
| `display` | serifa | 2,75 a 5,25 rem (fluido) | saldo em reais do topo da visão geral; no máximo um por tela |
| `headline` | serifa | 2,5 rem (2 rem no celular) | título da página |
| `title` | serifa | 1,375 rem | título de seção |
| `figure` | serifa | 2 rem (1,5 rem no celular) | números de resumo (receitas, despesas, resultado) |
| `body-lg` | sans | 1,125 rem | frase de resumo sob o saldo |
| `body-md` | sans | 0,9375 rem | corpo, tabelas, formulários |
| `label` | sans | 0,8125 rem | rótulos e metadados |
| `caption` | sans | 0,75 rem | legendas e eixos |

Regras: algarismos lining e tabulares em todo valor monetário (`font-variant-numeric: lining-nums tabular-nums`); valores nunca quebram linha e levam espaço sem quebra entre símbolo e número; títulos com `text-wrap: balance`, parágrafos com `pretty`; linha de leitura abaixo de 70 caracteres; rótulos de grupo da navegação em itálico serifado, em caixa de frase (sem caixa-alta espaçada).

## Layout

Breakpoints: **640** (tabelas viram linhas), **900** (a navegação lateral vira barra inferior com folha "Mais"), **1280** (largura máxima do conteúdo, 1180 px, centrada à direita da lateral de 260 px).

Gramática: o topo é a página, não uma grade. Ordem da visão geral: cabeçalho (título, data, estado de sincronização e sino), herói (saldo em reais, frase, outras moedas, projeção de 30 dias), resumo do mês em três números, e depois seções em duas colunas assimétricas (1,6 : 1) separadas por filetes. Duas colunas simétricas só para pares que se comparam (orçamentos e cartões; metas e alertas). Transações recentes ocupam a largura toda.

Espaçamento em escala 4/8/16/24/32/48/64 px; seções com 32 px de respiro vertical e filete; margens laterais `clamp(20px, 4vw, 56px)`.

Alvos de toque: 44 px mínimos em tudo que se toca (botões, links de seção, abas, sino, chip de sincronização); campos de formulário com 48 px.

Navegação (11 destinos): lateral de 260 px no desktop, em cinco grupos com rótulo: *Visão geral* (sem grupo), *Movimento* (Transações, Importar extrato, Recorrentes), *Crédito* (Cartões, Crédito legado), *Planejamento* (Orçamentos, Metas, Previsão, Lista de desejos), *Conta* (Configurações). Crédito legado fica agrupado em Crédito, sem destaque de ferramenta de migração. No celular: barra inferior com Início, Transações, Cartões, Metas e **Mais**; "Mais" abre uma folha com os mesmos cinco grupos, itens de 48 px. Sino e estado de sincronização ficam no cabeçalho da página, no fluxo, e não flutuando sobre o conteúdo (elimina o ajuste de padding do `PageHeader` do baseline, C-9). Em telas estreitas o texto do estado de sincronização some e o ícone permanece, com `aria-label`.

Tabelas: cabeçalho claro, linha de 48 px, coluna de valor alinhada à direita e **sempre visível**. Abaixo de 640 px cada linha vira uma grade de duas colunas (descrição e data à esquerda, valor à direita), sem rolagem horizontal e sem cortar o valor.

## Elevation & Depth

Profundidade só quando o objeto é um objeto. Três níveis:

- **Plano** (padrão): sem sombra; separação por filete `border`.
- **Elevado** (cartão de crédito, folha, popover): `0 1px 1px rgba(15,27,21,.04), 0 2px 6px rgba(15,27,21,.05), 0 12px 28px -8px rgba(15,27,21,.10)`, três camadas para um contorno suave. No escuro, `0 1px 0 rgba(255,255,255,.03) inset, 0 10px 30px -10px rgba(0,0,0,.6)`.
- **Sobreposição** (fundo atrás da folha): `rgba(10,18,14,.5)`.

Sem desfoque de vidro e sem gradientes decorativos.

## Shapes

Raios concêntricos: um elemento interno tem o raio do externo menos o respiro entre eles. `lg` 20 px para objetos (cartão de crédito), `md` 12 px para áreas internas e itens de navegação móvel, `sm` 8 px para controles (campos, botões, itens de menu), `full` para chips, sino e barras de progresso. A folha móvel tem 24 px nos cantos superiores.

## Components

- **Saldo herói (`hero-balance`)**: um número `display` por tela, em reais, com o rótulo acima e a frase explicativa abaixo. Outras moedas ficam ao lado, em lista com um valor por moeda e rótulo da conta; a fatura em ienes aparece como saldo negativo em `JP¥`, sem centavos.
- **Linha de resumo (`stat-row`)**: três números `figure` separados por filete vertical (empilhados com rótulo à esquerda e valor à direita no celular). Não são cartões.
- **Gráfico de evolução**: um livro-caixa em linhas de mês, não um gráfico de linha. Cada mês tem duas barras rotuladas: receitas (cheia, `chart-income`) e despesas (listrada, `chart-expense`), com o valor e a moeda impressos na mesma linha da barra e o rótulo do mês em HTML. Um gráfico por moeda, cada um com a sua escala, que sempre contém o zero; legenda explícita ("barra cheia", "barra listrada"); nome acessível descrevendo o conteúdo e uma tabela equivalente para quem não vê as barras.
- **Categorias**: lista com amostra de cor, nome, valor com moeda e participação percentual; sem gráfico de pizza.
- **Orçamento**: nome, "gasto de limite", barra de 8 px com `role="progressbar"`, percentual e texto de situação. Barra âmbar a partir de 80 % e vermelha acima de 100 %, sempre com o texto.
- **Cartão de crédito (`card-credit`)**: refina o tile existente sem acrescentar dados: valor usado na serifa, "de" limite, barra de uso, percentual e disponível, linha tracejada com fechamento e vencimento. Cada cartão na moeda dele.
- **Tabela (`table-row`)**: ver Layout. Valores com sinal explícito para receita (`+`), sinal de menos tipográfico (`−`) para despesa, moeda sempre visível.
- **Login**: no tema claro, o painel de marca usa `brand` com `brand-on`; no escuro, nunca o `brand` saturado: usa `brand-soft` com `ink` e a marca em `brand-ink`. Sem barra de abas nem folha "Mais" na tela de login.
- **Navegação (`nav-item`)**: sem ícones no desktop (os rótulos bastam em 11 destinos agrupados); item ativo com `brand-soft` e peso 600, não só cor; hover `surface-subtle`; pressionado `scale(.99)`.
- **Botão primário e campos**: altura 48 px, borda de campo `border-strong` (3,8:1), foco com anel de 2 px `focus` e distância de 2 px, anel único (corrige o anel duplo do baseline, C-15). Sem checkboxes nativos de 13 px: caixas de 24 px dentro de alvo de 44 px.
- **Estados**: vazio (frase que convida a agir e o botão da ação), carregando (esqueleto com a forma do conteúdo), erro (o que houve e como corrigir, em `negative` com ícone), sucesso (confirmação com o mesmo verbo do botão). Cada um com forma própria, não uma tela genérica (C-13).
- **Movimento**: um único momento orquestrado, a entrada do herói (subida de 10 px e opacidade, 600 ms). Resto é resposta a ação: hover 160 ms, pressionado 120 ms com `scale(.97 a .99)`, folha móvel e barras de progresso 240 ms. Curva `cubic-bezier(.22,.8,.26,1)`. Tudo sob `prefers-reduced-motion: no-preference`; com redução, nenhuma animação e nenhuma transição (mantém C-16).

## Do's and Don'ts

- Faça: um valor `display` por tela; filetes em vez de caixas; um total por moeda; texto junto de toda cor de estado; espaço sem quebra entre símbolo e número.
- Faça: testar cada tela nos dois temas, em 390 e em 1440 px, antes de dar por pronta.
- Não faça: somar moedas diferentes em um número; mostrar valor sem moeda; usar `formatBRL` ou `<Money>` sem `currency` em código novo.
- Não faça: grade de cartões iguais, bloco de ícone sobre título, cartão com borda colorida lateral, gradiente ou vidro decorativo, rótulo em caixa-alta espaçada.
- Não faça: esconder a coluna de valor no celular; cortar valores; usar opacidade para marcar item arquivado se isso derrubar o contraste abaixo de 4,5:1.

## Exploração

Três direções foram aplicadas aos mesmos três especímenes (visão geral em 1440 e 390, casca com navegação e login) com dados sintéticos em BRL, uma conta em USD e um cartão em JPY. Arquivos: `docs/design/directions/a.html`, `b.html`, `c.html` (abrem offline; parâmetros `?theme=light|dark`, `&view=login`, `&nav=open`) e capturas em `docs/design/directions/captures/`.

| Direção | Intenção | Tipografia | Cor | Densidade e layout | Navegação |
|---|---|---|---|---|---|
| **A, Caderno** (escolhida) | Um livro-caixa moderno: calmo, números como texto | Serifa de exibição + sans | Verde-pinho sobre cinza-esverdeado | Baixa; filetes, duas colunas assimétricas, herói tipográfico | Lateral em grupos de texto; barra inferior + folha "Mais" |
| **B, Console** | Painel de precisão para quem confere todo dia | Sans (Inter) + mono tabular nos valores | Petróleo sobre cinza-azulado | Alta; faixa de indicadores e grade de 12 colunas com cartões de raio 10 | Lateral com ícones + barra superior com busca; gaveta no celular |
| **C, Maré** | Acolhedor e confiante, blocos de cor | Sans geométrica de exibição | Azul-petróleo profundo com âmbar de acento | Média; faixa herói colorida, cartões de raio 20 a 28, rosca de categorias | Pílulas no topo + "Mais"; barra inferior flutuante com folha em blocos |

Pontuação (0 a 10, eixos do `omh-award-bar-score` aplicados aos três especímenes; média simples). **Limite do método:** a autora das notas não conseguiu ver as imagens; as notas combinam métricas medidas (contraste de todos os pares nos dois temas, ausência de estouro horizontal e de valores cortados em 390 e 1440, 0 erros de console, alvos de toque, presença do herói e dos estados) e leitura do código. São a nota de partida, não o veredito: a avaliação cega por outra família continua necessária antes de integrar.

| Eixo | A | B | C |
|---|---|---|---|
| Hierarquia | 8,5 | 7,0 | 8,0 |
| Tipografia | 8,0 | 6,5 | 7,0 |
| Ritmo de espaçamento | 7,5 | 7,0 | 7,0 |
| Cor | 7,0 | 7,0 | 7,5 |
| Movimento | 6,0 | 6,0 | 7,0 |
| Estados | 7,0 | 7,0 | 7,0 |
| Acabamento | 7,5 | 7,5 | 7,0 |
| **Média** | **7,36** | **6,86** | **7,21** |

Medidas iguais nas três: contraste AA em texto e 3:1 em controles e séries, nos dois temas (todas as paletas passaram na verificação por script); nenhum estouro horizontal em 390 e 1440; nenhum valor monetário cortado em 390; 0 erros de console. Diferenças medidas: B tem alvos de 32 a 36 px no desktop (seguem 44 px no celular, exceto o avatar decorativo); A e C têm todos os alvos de toque em 44 px ou mais.

Por que A: é a que mais se afasta do painel genérico do baseline, tem a hierarquia mais clara (um herói, depois seções por filete) e combina com o tom calmo e sério do produto. Custo: exige hospedar uma serifa, e a sensação de "livro" pede disciplina para não virar decoração. B é a mais eficiente para conferência, mas a mais próxima de ferramentas conhecidas; C é a mais acolhedora, mas seu herói colorido, o brilho radial e os cartões de raio grande se parecem mais com um app de pagamentos do que com um caderno de contas. Elementos de B (valores tabulares, linha de tabela com hover e cabeçalho fixo) e de C (rosca de categorias, quando houver pouca categoria) podem ser reaproveitados por decisão posterior, sem mudar a direção.

Pendências conhecidas: a serifa final e o desenho dos ícones (a navegação desktop de A dispensa ícones; as abas móveis usam ícones de traço de 1,8 px); o dimensionamento do gráfico de 30 dias com marcação de ponto mais baixo; o comportamento de cada página fora da visão geral, que os cartões seguintes aplicam.
