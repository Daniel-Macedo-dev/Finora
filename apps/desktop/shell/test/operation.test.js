'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { createOperationLock } = require('../src/operation')

test('one owner at a time: a second one gets nothing until the first releases', () => {
  const lock = createOperationLock()
  assert.equal(lock.isBusy(), false)

  const release = lock.begin()
  assert.equal(typeof release, 'function')
  assert.equal(lock.isBusy(), true)
  assert.equal(lock.begin(), null)

  release()
  assert.equal(lock.isBusy(), false)
  assert.equal(typeof lock.begin(), 'function')
})

test('releasing again never releases the lock of another owner', () => {
  const lock = createOperationLock()
  const first = lock.begin()
  first()
  const second = lock.begin()

  first()

  assert.equal(lock.isBusy(), true)
  assert.equal(lock.begin(), null)
  second()
  assert.equal(lock.isBusy(), false)
})
