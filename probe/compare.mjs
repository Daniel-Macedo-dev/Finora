// Field-by-field comparison of two saved API answers. Nothing is summarised: every value that is
// not the same, and every field or item present on one side only, is one line of the list.
// With `newFields`, a field only the newer side has goes there instead: it is not a loss.
export function differences(before, after, at = '', newFields = null) {
  const isTree = (value) => value !== null && typeof value === 'object'
  if (isTree(before) && isTree(after) && Array.isArray(before) === Array.isArray(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    return [...keys].flatMap((key) => {
      const where = `${at}/${key}`
      if (!(key in after)) return [`${where}: only before ${JSON.stringify(before[key])}`]
      if (!(key in before)) {
        const line = `${where}: only after ${JSON.stringify(after[key])}`
        // An extra item of a list is a change of the list, not a new field.
        if (!newFields || Array.isArray(after)) return [line]
        newFields.push(line)
        return []
      }
      return differences(before[key], after[key], where, newFields)
    })
  }
  return before === after ? [] : [`${at}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`]
}

/** What an upgrade lost or changed, apart from the fields only the new version has. */
export function upgradeComparison(before, after) {
  const newFields = []
  const lostOrChanged = differences(before, after, '', newFields)
  return { lostOrChanged, newFields }
}
