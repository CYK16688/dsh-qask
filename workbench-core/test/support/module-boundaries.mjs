import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire, isBuiltin } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../../../', import.meta.url))
export const core = join(root, 'workbench-core', 'src')
export const ui = join(root, 'workbench-ui', 'src')
export const sourceExtension = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/

// Published corresponding source may include just the plugin being built.
export async function hostPlugins() {
  const entries = await readdir(root, { withFileTypes: true })
  return Promise.all(entries.filter(entry => entry.isDirectory() && entry.name.endsWith('-plugin'))
    .map(async ({ name }) => {
      const directory = join(root, name)
      const manifestPath = join(directory, 'package.json')
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      return { name, directory, manifest, manifestPath }
    }))
}

export async function sourceFiles(directory, extension = sourceExtension) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await sourceFiles(file, extension))
    else if (extension.test(entry.name)) files.push(file)
  }
  return files
}

export async function typescriptForBoundaryTests() {
  for (const { manifestPath } of await hostPlugins()) {
    const require = createRequire(manifestPath)
    try {
      return require('typescript')
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error
    }
  }
  throw new Error('Run npm ci in one of the workbench plugin directories before checking module boundaries.')
}

export function moduleReferences(ts, file, source) {
  const syntax = ts.createSourceFile(file, source, ts.ScriptTarget.Latest)
  const references = syntax.referencedFiles.map(reference => ({ specifier: reference.fileName, position: reference.pos }))
  function record(node, argument) {
    references.push({
      specifier: argument && ts.isStringLiteralLike(argument) ? argument.text : undefined,
      position: node.getStart(syntax),
    })
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) {
      record(node, node.moduleSpecifier)
    } else if (ts.isExternalModuleReference(node)) {
      record(node, node.expression)
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node, node.argument.literal)
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      record(node, node.arguments[0])
    }
    ts.forEachChild(node, visit)
  }
  visit(syntax)
  return references.map(({ specifier, position }) => ({
    specifier,
    line: syntax.getLineAndCharacterOfPosition(position).line + 1,
  }))
}

function inside(directory, file) {
  const path = relative(directory, file)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

function relativeImportTarget(file, specifier) {
  if (specifier.startsWith('./') || specifier.startsWith('../') || isAbsolute(specifier)) {
    return resolve(dirname(file), specifier)
  }
}

export function importsFrom(file, specifier, directory) {
  const target = specifier && relativeImportTarget(file, specifier)
  return Boolean(target && inside(directory, target))
}

export function sharedImportAllowed(file, specifier, scope) {
  if (!specifier) return false
  if (isBuiltin(specifier)) return scope === core
  const target = relativeImportTarget(file, specifier)
  return Boolean(target && (inside(core, target) || (scope === ui && inside(ui, target))))
}

export async function hostModuleFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = entries.filter(entry => entry.isFile() && sourceExtension.test(entry.name))
    .map(entry => join(directory, entry.name))
  for (const area of ['src', 'scripts']) {
    const path = join(directory, area)
    if (existsSync(path)) files.push(...await sourceFiles(path))
  }
  return files
}

export function hostImportAllowed(file, specifier, host, siblings) {
  if (!specifier) return true
  const target = relativeImportTarget(file, specifier)
  if (target) return inside(host.directory, target) || inside(core, target) || inside(ui, target)
  return !siblings.some(({ manifest }) => specifier === manifest.name || specifier.startsWith(manifest.name + '/'))
}
