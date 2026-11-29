import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const [mode, distribution, ...extra] = process.argv.slice(2)
if (![undefined, '--check', '--github', '--check-distribution'].includes(mode) ||
    extra.length || Boolean(distribution) !== (mode === '--check-distribution')) {
  throw new Error('Usage: node scripts/sync-metadata.mjs [--check | --github | --check-distribution <directory>]')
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

const { name, version, description, repository } = await readJson(root, 'package.json')
if (typeof version !== 'string' || !version || typeof description !== 'string' || !description.trim() || /[\r\n]/.test(description)) {
  throw new Error('Expected a version and a single-line description in package.json')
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
if (lock.version !== version || lock.packages[''].version !== version) {
  lock.version = version
  lock.packages[''].version = version
  await update('package-lock.json', json(lock))
}

if (mode === '--check-distribution') {
  const manifest = await readJson(distribution, 'package.json')
  const publicReadme = await read(distribution, 'README.md')
  const publicZh = await readJson(distribution, 'locale/zh.json')
  const publicEn = await readJson(distribution, 'locale/en.json')
  if (manifest.name !== name || manifest.version !== version || manifest.description !== description ||
      readmeIntro.exec(publicReadme)?.[2] !== description ||
      publicZh.meta.description !== description || publicEn.meta.description !== en.meta.description) {
    throw new Error('Distribution metadata does not match the bundled dsh-plugin source')
  }
}

if (mode === '--github') {
  const repo = /^git\+https:\/\/github\.com\/([^/]+\/[^/]+)\.git$/.exec(repository.url)?.[1]
  if (!repo) throw new Error('Expected a GitHub repository URL in package.json')
  execFileSync('gh', ['repo', 'edit', repo, '--description', description], { stdio: 'inherit' })
}
