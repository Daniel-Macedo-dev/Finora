/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { WRAPS } from './buttonClasses'

// Vitest hands back an empty string for `.css?raw`, so the source is read from disk.
const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const indexCss = readFileSync(join(srcDir, 'index.css'), 'utf8').replace(/\r\n/g, '\n')

const REFLOW_QUERY = '@media (max-width: 639.98px)'
const ROW_SELECTOR = 'table.data.reflow tbody tr'

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Body of the block whose opening brace is at `open`, found by balanced-brace scan. */
function balancedBody(css: string, open: number): string {
  let depth = 0
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(open + 1, i)
    }
  }
  throw new Error('index.css has an unbalanced block')
}

function mediaBlocks(css: string, query: string): string[] {
  const blocks: string[] = []
  let from = 0
  for (;;) {
    const at = css.indexOf(query, from)
    if (at === -1) return blocks
    const open = css.indexOf('{', at)
    blocks.push(balancedBody(css, open))
    from = open + 1
  }
}

/** Declarations of every flat rule in `block` whose selector list contains exactly `selector`. */
function declarationsFor(block: string, selector: string): string[] {
  const found: string[] = []
  const rule = /([^{}]+)\{([^{}]*)\}/g
  for (const match of block.matchAll(rule)) {
    const selectors = match[1].split(',').map((s) => s.trim().replace(/\s+/g, ' '))
    if (selectors.includes(selector)) found.push(match[2])
  }
  return found
}

function readRules(path: string): string {
  return stripComments(readFileSync(join(srcDir, path), 'utf8').replace(/\r\n/g, '\n'))
}

describe('large text on a narrow screen', () => {
  it.each([
    ['components/PageHeader.css', '.page-actions .btn'],
    ['components/states.css', '.state-action .btn'],
  ])('%s lets a button label wrap inside %s', (path, selector) => {
    const rules = declarationsFor(readRules(path), selector)
    expect(rules.some((body) => /(^|[;\s])white-space:\s*normal\s*(;|$)/.test(body))).toBe(true)
  })

  it.each([
    ['components/PageHeader.css', '.page-actions .btn > svg'],
    ['components/states.css', '.state-action .btn > svg'],
  ])('%s keeps the icon at its size beside a wrapped label', (path, selector) => {
    const rules = declarationsFor(readRules(path), selector)
    expect(rules.some((body) => /(^|[;\s])flex:\s*none\s*(;|$)/.test(body))).toBe(true)
  })

  it('lets the due count drop under the month title', () => {
    const rules = declarationsFor(
      readRules('features/commitments/commitments.css'),
      '.upcoming-month > summary',
    )
    expect(rules.some((body) => /(^|[;\s])flex-wrap:\s*wrap\s*(;|$)/.test(body))).toBe(true)
  })

  const fx = readRules('features/exchange-rates/exchange-rates.css')

  it('lets the rate count drop under the list heading', () => {
    // The heading and its count are the shared Section's, whose head wraps.
    const section = readFileSync(join(srcDir, 'components/Section.tsx'), 'utf8')
    expect(section).toMatch(/<div className="[^"]*\bflex-wrap\b[^"]*">\s*\{\/\*/)
  })

  it('scrolls the rate table inside its own box when the list is narrow for the text', () => {
    // Only then: a scroll box at every width would unpin the sticky table header.
    const rules = mediaBlocks(fx, '@container fx-list').flatMap((block) =>
      declarationsFor(block, '.fx-table-wrap'),
    )
    expect(rules.some((body) => /(^|[;\s])overflow-x:\s*auto\s*(;|$)/.test(body))).toBe(true)
  })
})

/** `css` without any block that opens with `query`. */
function withoutBlocks(css: string, query: string): string {
  return mediaBlocks(css, query).reduce((rest, body) => rest.replace(body, ''), css)
}

/** Whether any rule for `selector` in `css` declares `property` with a value matching `value`. */
function declares(css: string, selector: string, property: string, value: RegExp): boolean {
  return declarationsFor(css, selector).some((body) =>
    body.split(';').some((declaration) => {
      const [name, ...rest] = declaration.split(':')
      return name.trim() === property && value.test(rest.join(':').trim())
    }),
  )
}

describe('large text in the recurring commitments and the row menu', () => {
  const commitments = readRules('features/commitments/commitments.css')

  it('drops a repeated upcoming amount below a name it would squeeze', () => {
    expect(declares(commitments, '.upcoming-repeat > summary', 'flex-wrap', /^wrap$/)).toBe(true)
    expect(declares(commitments, '.upcoming-each', 'margin-inline-start', /^auto$/)).toBe(true)
    // The text keeps a readable width, and never so much that the chevron is left alone.
    expect(declares(commitments, '.upcoming-summary-text', 'flex', /^1 1 [\d.]+rem$/)).toBe(true)
    expect(declares(commitments, '.upcoming-summary-text', 'max-width', /^calc\(100% - /)).toBe(true)
    expect(declares(commitments, '.upcoming-summary-text', 'min-width', /^0$/)).toBe(false)
    expect(
      declares(commitments, '.upcoming-summary-text .upcoming-name', 'overflow-wrap', /^break-word$/),
    ).toBe(true)
  })

  it('lets a dated amount drop below its date', () => {
    expect(declares(commitments, '.upcoming-date-line', 'flex-wrap', /^wrap$/)).toBe(true)
  })

  it('keeps the commitment row stacked until the list is wide enough for the text', () => {
    expect(declares(commitments, '.commitment-list', 'container', /^commitment-list \/ inline-size$/)).toBe(true)
    // A rem threshold follows the root font size; a rem media query would not.
    expect(commitments).toMatch(/@container commitment-list \(min-width: [\d.]+rem\)/)
    const wide = mediaBlocks(commitments, '@container commitment-list')
    expect(wide.some((block) => declares(block, '.commitment-row', 'display', /^grid$/))).toBe(true)
    const stacked = withoutBlocks(commitments, '@container commitment-list')
    expect(declares(stacked, '.commitment-row', 'display', /^grid$/)).toBe(false)
  })

  it('keeps the wrapped legacy-action label inside its button', () => {
    // Two classes: `.btn-small` sets `padding` later in the sheet and would win over one.
    expect(
      declares(commitments, '.btn-small.commitment-legacy-action', 'padding-block', /^var\(--space-/),
    ).toBe(true)
  })

  it('drops the amount of a "já está lançado" choice below a name it would squeeze', () => {
    expect(declares(commitments, '.link-entry-option', 'flex-wrap', /^wrap$/)).toBe(true)
    expect(declares(commitments, '.link-entry-text', 'flex', /^1 1 [\d.]+rem$/)).toBe(true)
    expect(declares(commitments, '.link-entry-name', 'overflow-wrap', /^break-word$/)).toBe(true)
  })

  it('never lets the row menu minimum beat the screen width', () => {
    // The only floor is the kit's 8rem: at twice the text size it is 256px,
    // under the width of a phone. Nothing here may raise it.
    const source = (path: string) => readFileSync(join(srcDir, path), 'utf8')
    expect(source('components/ui/dropdown-menu.tsx')).toMatch(/"cn-menu-target [^"]*\bmin-w-32\b/)
    expect(source('components/ActionMenu.tsx')).not.toMatch(/\bmin-w-/)
    expect(source('components/ActionMenu.css')).not.toMatch(/min-width/)
  })
})

/** Whether `selector` declares it inside any block that opens with `query`. */
function declaresIn(css: string, query: string, selector: string, property: string, value: RegExp): boolean {
  return mediaBlocks(css, query).some((block) => declares(block, selector, property, value))
}

describe('large text on the forecast page', () => {
  const forecast = readRules('features/forecast/forecast.css')

  it('lets the hero column be narrower than the widest thing in it', () => {
    expect(declares(forecast, '.forecast-hero', 'grid-template-columns', /^minmax\(0, 1fr\)$/)).toBe(true)
  })

  it('drops a hero fact amount below its label instead of widening the page', () => {
    expect(declares(forecast, '.forecast-facts > div', 'flex-wrap', /^wrap$/)).toBe(true)
    expect(declares(forecast, '.forecast-facts dt', 'min-width', /^min-content$/)).toBe(true)
    expect(declares(forecast, '.forecast-facts dd', 'margin-inline-start', /^auto$/)).toBe(true)
  })

  it('gives the side padding of the negative-balance warning away when space is short', () => {
    expect(declares(forecast, '.forecast-warning', 'padding-inline', /^clamp\(/)).toBe(true)
  })

  it('sets the four horizons two by two when one row does not fit the text', () => {
    expect(declares(forecast, '.forecast-toolbar', 'container', /^forecast-toolbar \/ inline-size$/)).toBe(true)
    expect(
      declaresIn(forecast, '@container forecast-toolbar', '.forecast-horizons', 'grid-template-columns', /^repeat\(2, /),
    ).toBe(true)
  })

  it('month headings reflow by the room their own text leaves, never a px media query', () => {
    for (const selector of ['.forecast-month-heading', '.forecast-month-figure']) {
      expect(declares(forecast, selector, 'display', /^flex$/), selector).toBe(true)
      expect(declares(forecast, selector, 'flex-wrap', /^wrap$/), selector).toBe(true)
      for (const property of ['display', 'flex-wrap', 'flex-direction']) {
        expect(declaresIn(forecast, '@media', selector, property, /./), `${selector} ${property}`).toBe(false)
      }
    }
  })

  it('writes every month figure whole, on a further line when it does not fit, with no sideways scroll', () => {
    // The flex items may shrink to the heading, so their text wraps inside it.
    expect(declares(forecast, '.forecast-month-heading h3', 'min-width', /^0$/)).toBe(true)
    expect(declares(forecast, '.forecast-month-figure', 'min-width', /^0$/)).toBe(true)
    const refused: Array<[string, RegExp]> = [
      ...['width', 'max-width', 'height', 'max-height', 'grid-template-columns', 'flex', 'flex-shrink'].map(
        (property): [string, RegExp] => [property, /./],
      ),
      ['overflow', /./],
      ['overflow-x', /./],
      ['text-overflow', /./],
      ['white-space', /^(nowrap|pre)$/],
      ['flex-wrap', /^nowrap$/],
      ['position', /^(absolute|fixed)$/],
    ]
    for (const selector of [
      '.forecast-month-heading',
      '.forecast-month-heading h3',
      '.forecast-month-name',
      '.forecast-month-count',
      '.forecast-month-figure',
    ]) {
      for (const [property, value] of refused) {
        expect(declares(forecast, selector, property, value), `${selector} ${property}`).toBe(false)
      }
    }
  })

  it('event rows wrap when they do not fit: name, then date and amount, all whole', () => {
    const rows = '@container forecast-events'
    expect(declares(forecast, '.forecast-timeline', 'container', /^forecast-events \/ inline-size$/)).toBe(true)
    // The second condition cannot be met with 16px text: 40rem is then 640px.
    expect(forecast).toContain(`${rows} (max-width: 20rem) or ((min-width: 641px) and (max-width: 40rem))`)
    expect(declaresIn(forecast, rows, '.forecast-event-title', 'flex', /^0 0 100%$/)).toBe(true)
    for (const selector of ['.forecast-event-link', '.forecast-event-text', '.forecast-series-name']) {
      expect(declaresIn(forecast, rows, selector, 'white-space', /^normal$/), selector).toBe(true)
      expect(declaresIn(forecast, rows, selector, 'overflow-wrap', /^anywhere$/), selector).toBe(true)
    }
    expect(declaresIn(forecast, rows, '.forecast-event-source', 'white-space', /^normal$/)).toBe(true)
    expect(declaresIn(forecast, rows, '.forecast-event-meta', 'overflow', /^visible$/)).toBe(true)
    // It has to beat the ledger rules, which come from a media query of equal weight.
    expect(forecast.indexOf(rows)).toBeGreaterThan(forecast.lastIndexOf('grid-column: 5'))
  })

  it('event rows also wrap at 150% text, between the phone and the wide conditions', () => {
    // 481px to 30rem: empty at 16px text (30rem is 480px), up to 720px at 24px.
    expect(forecast).toMatch(
      /@container forecast-events [^{]*or \(\(min-width: 481px\) and \(max-width: 30rem\)\)/,
    )
  })

  it('cuts the "sem conta" notice to one line only in a column wide for the text', () => {
    const wide = '@container forecast-side (min-width: 30rem)'
    expect(declares(forecast, '.forecast-hero-side', 'container', /^forecast-side \/ inline-size$/)).toBe(true)
    expect(declaresIn(forecast, wide, '.forecast-unassigned-text', 'white-space', /^nowrap$/)).toBe(true)
    expect(declares(withoutBlocks(forecast, wide), '.forecast-unassigned-text', 'white-space', /^nowrap$/)).toBe(false)
  })
})

describe('large text in the import preview summary', () => {
  const imports = readRules('features/statement-imports/statement-imports.css')
  const narrow = '@container si-summary (max-width: 16rem)'

  it('puts each figure under its label in a row too narrow for the text', () => {
    expect(declaresIn(imports, '@media (max-width: 639.98px)', '.si-summary', 'container', /^si-summary \/ inline-size$/)).toBe(true)
    expect(declaresIn(imports, narrow, '.si-summary .stat-card', 'grid-template-columns', /^minmax\(0, 1fr\)$/)).toBe(true)
    expect(declaresIn(imports, narrow, '.si-summary .stat-value', 'grid-column', /^1$/)).toBe(true)
    expect(declaresIn(imports, narrow, '.si-summary .stat-value', 'grid-row', /^auto$/)).toBe(true)
    // It has to come after the side-by-side rule of the same weight.
    expect(imports.indexOf(narrow)).toBeGreaterThan(imports.indexOf('grid-row: 1 / span 2'))
  })

  it('breaks a long amount after its symbol instead of shrinking it', () => {
    expect(declaresIn(imports, narrow, '.si-summary .stat-value .money', 'white-space', /^normal$/)).toBe(true)
    expect(declaresIn(imports, narrow, '.si-summary .stat-value .money-prefix', 'display', /^inline-block$/)).toBe(true)
    expect(declaresIn(imports, narrow, '.si-summary .stat-value', 'font-size', /./)).toBe(false)
  })

  it('gives the mapping preview one column, so an amount does not squeeze or leave the card', () => {
    const mapping = '@container si-mapping (max-width: 16rem)'
    const row = '.si-mapping-preview table.data.reflow tbody tr'
    expect(declaresIn(imports, '@media (max-width: 639.98px)', '.si-mapping-preview', 'container', /^si-mapping \/ inline-size$/)).toBe(true)
    expect(declaresIn(imports, mapping, row, 'grid-template-columns', /^minmax\(0, 1fr\)$/)).toBe(true)
    expect(declaresIn(imports, mapping, `${row} td[data-numeric]`, 'grid-column', /^1$/)).toBe(true)
    expect(declaresIn(imports, mapping, '.si-mapping-preview table.data.reflow .money', 'white-space', /^normal$/)).toBe(true)
  })

  it('breaks a long amount of the item list in a narrow card', () => {
    const card = '@container si-card (max-width: 16rem)'
    const amount = '.si-items table.data.reflow tbody tr td[data-numeric] .money'
    expect(declaresIn(imports, card, amount, 'white-space', /^normal$/)).toBe(true)
  })
})

describe('large text in the error states', () => {
  const states = readRules('components/states.css')

  it('lets the message drop under the icon, and gives the side padding away', () => {
    expect(declares(states, '.state-error', 'flex-wrap', /^wrap$/)).toBe(true)
    expect(declares(states, '.state-error', 'padding-inline', /^clamp\(/)).toBe(true)
    expect(declares(states, '.state-body', 'flex', /^1 1 [\d.]+rem$/)).toBe(true)
  })
})

describe('large text on the transactions page', () => {
  const tx = readRules('features/transactions/transactions.css')

  it('drops the month result under its label in the summary button', () => {
    expect(declares(tx, '.tx-summary-toggle', 'flex-wrap', /^wrap$/)).toBe(true)
  })

  it('lets the month name wrap between the arrows on a phone', () => {
    expect(
      declaresIn(tx, '@media (max-width: 480px)', '.tx-toolbar .month-picker-label', 'min-width', /^min\(8rem, /),
    ).toBe(true)
  })

  it('puts the amount of a row on its own line in a panel narrow for the text', () => {
    expect(declares(tx, '.tx-panel', 'container', /^tx-panel \/ inline-size$/)).toBe(true)
    expect(declaresIn(tx, '@container tx-panel', '.tx-row', 'grid-template-areas', /amount amount/)).toBe(true)
  })

  it('gives wrapped row text a line height that grows with it', () => {
    for (const selector of ['.tx-description', '.tx-category', '.tx-kind']) {
      expect(declaresIn(tx, '@container tx-panel', selector, 'line-height', /^var\(--lh-label\)$/)).toBe(true)
    }
  })

  // The pages are the shared Pagination: the rule is its utilities.
  it('wraps the pagination instead of squeezing its buttons under their labels', () => {
    const pagination = readFileSync(join(srcDir, 'components/Pagination.tsx'), 'utf8')
    expect(pagination).toMatch(/className="@container\/pagination [^"]*\bflex flex-wrap\b/)
    expect(pagination).toMatch(/\s@max-\[17rem\]\/pagination:basis-full[\s"]/)
  })

  it.each(['.ledger-empty-cta'])('lets the label wrap inside %s', (selector) => {
    expect(declares(tx, selector, 'white-space', /^normal$/)).toBe(true)
  })

  // The footer of the kit dialog: both buttons say it themselves.
  it.each(['components/FormActions.tsx', 'components/Dialog.tsx'])(
    'lets the label of the kit footer button of %s wrap',
    (path) => {
      expect(readFileSync(join(srcDir, path), 'utf8')).toMatch(/className=\{cn\('btn btn-[a-z]+', WRAPS\)\}/)
      expect(WRAPS).toBe('h-auto min-h-8 py-1 whitespace-normal')
    },
  )

  it('stacks the form fields when the sheet is narrow for the text', () => {
    expect(declares(tx, '.tx-form', 'container', /^tx-form \/ inline-size$/)).toBe(true)
    expect(declaresIn(tx, '@container tx-form', '.tx-form-grid', 'grid-template-columns', /^minmax\(0, 1fr\)$/)).toBe(true)
  })
})

describe('reflow table contract below 640px', () => {
  const blocks = mediaBlocks(stripComments(indexCss), REFLOW_QUERY)
  const rows = blocks.flatMap((block) => declarationsFor(block, ROW_SELECTOR))

  it('has a reflow row rule inside the below-640px media query', () => {
    expect(blocks.length).toBeGreaterThan(0)
    expect(rows.length).toBeGreaterThan(0)
  })

  it('lets a stacked row grow past the fixed row height', () => {
    expect(rows.some((body) => /(^|[;\s])height:\s*auto\s*(;|$)/.test(body))).toBe(true)
  })

  it('keeps a min-height on the stacked row', () => {
    expect(rows.some((body) => /(^|[;\s])min-height:\s*[^;]+/.test(body))).toBe(true)
  })
})
