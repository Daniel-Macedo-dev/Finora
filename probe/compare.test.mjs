import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { differences, upgradeComparison } from './compare.mjs'

const saved = (name) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8'))

test('the same answer twice has no difference', () => {
  assert.deepEqual(differences(saved('before.json'), saved('before.json')), [])
})

test('an altered amount, date, name and currency are each listed', () => {
  assert.deepEqual(differences(saved('before.json'), saved('altered.json')), [
    '/accounts/0/name: "Conta Teste BRL" -> "Conta Teste BRL alterada"',
    '/accounts/1/currency: "USD" -> "EUR"',
    '/transactions/content/0/amount: 6200.55 -> 6200.56',
    '/transactions/content/0/date: "2026-01-15" -> "2026-01-16"',
  ])
})

test('after an upgrade, a new field is listed apart and a lost or changed value is not', () => {
  const before = { accounts: [{ name: 'Conta', note: 'x', amount: 10 }] }
  const after = { accounts: [{ name: 'Conta', amount: 11, colour: 'blue' }] }
  assert.deepEqual(upgradeComparison(before, after), {
    lostOrChanged: ['/accounts/0/note: only before "x"', '/accounts/0/amount: 10 -> 11'],
    newFields: ['/accounts/0/colour: only after "blue"'],
  })
})

test('after an upgrade, an extra item of a list counts as a change', () => {
  assert.deepEqual(upgradeComparison({ goals: [] }, { goals: [1] }), {
    lostOrChanged: ['/goals/0: only after 1'],
    newFields: [],
  })
})

test('a wish with options: a changed price and a lost option are listed, a new field apart', () => {
  const option = (id, merchant, basePrice, extra = {}) => ({ id, merchant, basePrice, fees: null, ...extra })
  const before = { 'wish-1': { name: 'Desejo', options: [option(1, 'A', 1180.9), option(2, 'B', 1320)] } }
  const after = { 'wish-1': { name: 'Desejo', options: [option(1, 'A', 1180.91, { pinned: false })] } }
  assert.deepEqual(upgradeComparison(before, after), {
    lostOrChanged: [
      '/wish-1/options/0/basePrice: 1180.9 -> 1180.91',
      '/wish-1/options/1: only before {"id":2,"merchant":"B","basePrice":1320,"fees":null}',
    ],
    newFields: ['/wish-1/options/0/pinned: only after false'],
  })
})

test('an item or a field present on one side only is listed', () => {
  assert.deepEqual(differences({ list: [1, 2] }, { list: [1] }), ['/list/1: only before 2'])
  assert.deepEqual(differences({}, { note: null }), ['/note: only after null'])
  assert.deepEqual(differences({ list: [] }, { list: {} }), ['/list: [] -> {}'])
})
