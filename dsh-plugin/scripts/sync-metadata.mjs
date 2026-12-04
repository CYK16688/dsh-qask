import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const [mode, distribution, ...extra] = process.argv.slice(2)
if (![undefined, '--check', '--check-distribution'].includes(mode) ||
    extra.length || Boolean(distribution) !== (mode === '--check-distribution')) {
  throw new Error('Usage: node scripts/sync-metadata.mjs [--check | --check-distribution <directory>]')
}

const check = mode === '--check' || mode === '--check-distribution'
const read = (directory, file) => readFile(resolve(directory, file), 'utf8')
const readJson = async (directory, file) => JSON.parse(await read(directory, file))
const json = (value) => JSON.stringify(value, null, 2) + '\n'
const readmeIntro = /^(# [^\r\n]+\r?\n\r?\n)([^\r\n]+)(\r?\n\r?\n)/

async function update(file, expected) {
  if (check) throw new Error(`${file} does not match package.json. Run npm run sync:metadata.`)
  await writeFile(resolve(root, file), expected)
}

const { name, version, description, engines, dsh } = await readJson(root, 'package.json')
if (typeof version !== 'string' || !version || typeof description !== 'string' || !description.trim() || /[\r\n]/.test(description)) {
  throw new Error('Expected a version and a single-line description in package.json')
}
if (typeof engines?.dsh !== 'string' || !engines.dsh.trim() || dsh?.manifestVersion !== 1) {
  throw new Error('Expected a DSH engine range and manifest format version 1 in package.json')
}

const readme = await read(root, 'README.md')
if (!readmeIntro.test(readme)) throw new Error('Expected README.md to start with a title and a one-line introduction')
const zh = await readJson(root, 'locale/zh.json')
const en = await readJson(root, 'locale/en.json')
const lock = await readJson(root, 'package-lock.json')
if (zh.meta.description !== description) {
  zh.meta.description = description
  await update('locale/zh.json', json(zh))
}
const updatedReadme = readme.replace(readmeIntro, (_, heading, _intro, spacing) => heading + description + spacing)
if (updatedReadme !== readme) await update('README.md', updatedReadme)
if (lock.version !== version || lock.packages[''].version !== version ||
    lock.packages[''].engines?.node !== engines.node || lock.packages[''].engines?.dsh !== engines.dsh) {
  lock.version = version
  lock.packages[''].version = version
  lock.packages[''].engines = engines
  await update('package-lock.json', json(lock))
}

if (mode === '--check-distribution') {
  const manifest = await readJson(distribution, 'package.json')
  const publicReadme = await read(distribution, 'README.md')
  const publicZh = await readJson(distribution, 'locale/zh.json')
  const publicEn = await readJson(distribution, 'locale/en.json')
  if (manifest.name !== name || manifest.version !== version || manifest.description !== description ||
      manifest.engines?.node !== engines.node || manifest.engines?.dsh !== engines.dsh ||
      manifest.dsh?.manifestVersion !== dsh.manifestVersion ||
      readmeIntro.exec(publicReadme)?.[2] !== description ||
      publicZh.meta.description !== description || publicEn.meta.description !== en.meta.description) {
    throw new Error('Distribution metadata does not match the bundled dsh-plugin source')
  }
}
