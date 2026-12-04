import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyPiTheme, readPiTheme } from '../src/theme.ts'

function css() {
  const values = new Map()
  const style = {
    setProperty: (name, value) => values.set(name, value),
    removeProperty: (name) => {
      if (name === 'color-scheme') delete style.colorScheme
      values.delete(name)
    },
  }
  return {values, style}
}

test('Pi workbench uses host theme colors and readable text on the accent', () => {
  const {values, style} = css()
  applyPiTheme(style, readPiTheme(new URLSearchParams({
    theme: 'dark',
    palette: JSON.stringify({ accent: '#ba91d6', userMessageBg: '#262943', text: '#dfdfe3' }),
  })))
  assert.equal(style.colorScheme, 'dark')
  assert.deepEqual(Object.fromEntries(values), {
    '--pi-accent': '#ba91d6', '--pi-accentText': '#000',
    '--pi-text': '#dfdfe3', '--pi-userMessageBg': '#262943',
  })
  applyPiTheme(style, {scheme:'light', palette:{accent:'#2b5596'}})
  assert.equal(style.colorScheme, 'light')
  assert.deepEqual(Object.fromEntries(values), {'--pi-accent':'#2b5596', '--pi-accentText':'#fff'})
})

test('unrecognized appearance, CSS expressions and unknown palette entries leave defaults intact', () => {
  const {values, style} = css()
  applyPiTheme(style, readPiTheme(new URLSearchParams({theme:'system', palette:'{"accent":"url(example)","foreign":"#123456"}'})))
  applyPiTheme(style, readPiTheme(new URLSearchParams({palette:'invalid'})))
  assert.equal(style.colorScheme, undefined)
  assert.equal(values.size, 0)
})
