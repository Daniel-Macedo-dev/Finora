// Field-by-field comparison of two saved API answers. Nothing is summarised: every value that is
// not the same, and every field or item present on one side only, is one line of the list.
export function differences(before, after, at = '') {
  const isTree = (value) => value !== null && typeof value === 'object'
  if (isTree(before) && isTree(after) && Array.isArray(before) === Array.isArray(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    return [...keys].flatMap((key) => {
      const where = `${at}/${key}`
      if (!(key in after)) return [`${where}: only before ${JSON.stringify(before[key])}`]
      if (!(key in before)) return [`${where}: only after ${JSON.stringify(after[key])}`]
      return differences(before[key], after[key], where)
    })
  }
  return before === after ? [] : [`${at}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`]
}
