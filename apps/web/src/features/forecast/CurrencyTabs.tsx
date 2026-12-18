import { useRef, type KeyboardEvent } from 'react'
import { AlertTriangle } from 'lucide-react'
import { currencyLabel, type CurrencyCode } from '../../lib/money'
import { panelId, tabId } from './currencyTabIds'

export interface CurrencyTab {
  currency: CurrencyCode
  /** The projected balance of this currency goes below zero inside the horizon. */
  negative: boolean
}

interface CurrencyTabsProps {
  tabs: CurrencyTab[]
  selected: CurrencyCode
  onSelect: (currency: CurrencyCode) => void
  /** Prefix of the ids that tie each tab to the panel it controls. */
  idPrefix: string
}

/**
 * One tab per currency, above the single section it switches. Follows the ARIA
 * tabs pattern: arrow keys, Home and End move between tabs (and select them), only
 * the selected tab is in the tab order, and Tab then goes on to the panel.
 *
 * <p>A tab whose currency goes negative says so in its own name, because the
 * warning inside its panel is no longer on screen while another tab is open.
 */
export default function CurrencyTabs({ tabs, selected, onSelect, idPrefix }: CurrencyTabsProps) {
  const refs = useRef(new Map<CurrencyCode, HTMLButtonElement>())

  function move(to: number) {
    const target = tabs[(to + tabs.length) % tabs.length]
    onSelect(target.currency)
    refs.current.get(target.currency)?.focus()
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex((tab) => tab.currency === selected)
    switch (event.key) {
      case 'ArrowRight':
        move(index + 1)
        break
      case 'ArrowLeft':
        move(index - 1)
        break
      case 'Home':
        move(0)
        break
      case 'End':
        move(tabs.length - 1)
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <div role="tablist" aria-label="Moeda da previsão" className="forecast-tabs" onKeyDown={onKeyDown}>
      {tabs.map((tab) => {
        const isSelected = tab.currency === selected
        return (
          <button
            key={tab.currency}
            ref={(node) => {
              if (node) refs.current.set(tab.currency, node)
              else refs.current.delete(tab.currency)
            }}
            type="button"
            role="tab"
            id={tabId(idPrefix, tab.currency)}
            aria-selected={isSelected}
            aria-controls={panelId(idPrefix)}
            tabIndex={isSelected ? 0 : -1}
            title={currencyLabel(tab.currency)}
            className="forecast-tab"
            onClick={() => onSelect(tab.currency)}
          >
            {tab.currency}
            {tab.negative && (
              <>
                <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" className="forecast-tab-risk" />
                <span className="visually-hidden">, saldo negativo previsto</span>
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}
