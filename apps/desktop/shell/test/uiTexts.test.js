'use strict'

// The installed-app scripts find the window's elements by their texts, and no CI job runs those
// scripts: this is what turns a rename in the app red.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const apps = path.resolve(__dirname, '../../..')
// Whitespace collapsed, so that neither indentation nor line endings matter.
const source = (file) => fs.readFileSync(path.join(apps, file), 'utf8').replace(/\s+/g, ' ')

test('the app still has every text the scripts look for', async (t) => {
  const { UI } = await import('../scripts/ui-texts.mjs')
  for (const [name, { text, file, as }] of Object.entries(UI)) {
    await t.test(`${name}: "${text}" in ${file}`, () => {
      assert.ok(as.includes(text), `the source fragment of ${name} does not contain its text`)
      assert.ok(source(file).includes(as), `${file} no longer has: ${as}`)
    })
  }
})

test('the home still has the class and the heading the scripts look for', async () => {
  const { HOME } = await import('../scripts/ui-texts.mjs')
  const home = source(HOME.file)
  assert.ok(home.includes(`<div className="${HOME.className}">`), `${HOME.file} lost .${HOME.className}`)
  assert.ok(home.includes('<h1 '), `${HOME.file} lost its <h1>`)
})
