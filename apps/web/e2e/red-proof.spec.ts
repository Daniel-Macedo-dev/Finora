import { expect, test } from '@playwright/test'

test('red proof: this shard must fail', () => {
  expect('failing shard').toBe('green check')
})
