// Puts every stylesheet of the app into the `legacy` cascade layer, so that the
// utilities of the kit sheet (src/kit.css) win over the element and class rules
// the app already has, whatever their specificity. The order statement goes on
// each sheet: whichever arrives first, a lazy chunk included, sets the same order.
import type { Plugin } from 'vite'

export const LAYER_ORDER = '@layer theme, base, legacy, components, utilities;'

/** The kit sheets name their own layers. */
const KIT_SHEET = /\/kit(-shared)?\.css$/

/** The sheet wrapped in the legacy layer, or null when it is not one of the app's. */
export function inLegacyLayer(code: string, id: string): string | null {
  const [path, query = ''] = id.replace(/\\/g, '/').split('?')
  if (!path.endsWith('.css') || KIT_SHEET.test(path)) return null
  // Read as text or as an address: the sheet is not applied as it is.
  if (/(^|&)(raw|url)(&|=|$)/.test(query)) return null
  return `${LAYER_ORDER}\n@layer legacy {\n${code}\n}\n`
}

export function legacyCssLayer(): Plugin {
  return {
    name: 'finora:legacy-css-layer',
    enforce: 'pre',
    transform(code, id) {
      const wrapped = inLegacyLayer(code, id)
      return wrapped === null ? null : { code: wrapped, map: null }
    },
  }
}
