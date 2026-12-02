import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyPiTheme } from '../src/theme.ts'

test('Pi workbench uses host theme colors and readable text on the accent', () => {
  const properties = new Map()
  const style = { setProperty: (name, value) => properties.set(name, value) }
  applyPiTheme(style, new URLSearchParams({
    theme: 'dark',
    palette: JSON.stringify({ accent: '#ba91d6', userMessageBg: '#262943', text: '#dfdfe3' }),
  }))
  assert.equal(style.colorScheme, 'dark')
  assert.deepEqual(Object.fromEntries(properties), {
    '--pi-accent': '#ba91d6', '--pi-accentText': '#000',
    '--pi-text': '#dfdfe3', '--pi-userMessageBg': '#262943',
  })
})

test('unrecognized appearance, CSS expressions and unknown palette entries leave defaults intact', () => {
  const style = { setProperty: () => assert.fail('Invalid palette color reached the style') }
  applyPiTheme(style, new URLSearchParams({ theme: 'system', palette: '{"accent":"url(example)","foreign":"#123456"}' }))
  applyPiTheme(style, new URLSearchParams({ palette: 'invalid' }))
  assert.equal(style.colorScheme, undefined)
})
