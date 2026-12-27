import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { differences } from './compare.mjs'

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

test('an item or a field present on one side only is listed', () => {
  assert.deepEqual(differences({ list: [1, 2] }, { list: [1] }), ['/list/1: only before 2'])
  assert.deepEqual(differences({}, { note: null }), ['/note: only after null'])
  assert.deepEqual(differences({ list: [] }, { list: {} }), ['/list: [] -> {}'])
})
