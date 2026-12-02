import { readFile } from 'node:fs/promises'
import { basename, dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const pluginRoot = fileURLToPath(new URL('../', import.meta.url))
const localeModule = resolve(pluginRoot, 'src/locale.ts')
const clientEntry = resolve(pluginRoot, 'src/client.tsx')
const hostEntry = resolve(pluginRoot, 'src/index.ts')
const han = /\p{Script=Han}/u
const translator = '__qaskTranslateMessage'
const comparisonOperators = new Set([
  ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken, ts.SyntaxKind.InKeyword,
])
const matchingMethods = new Set([
  'startsWith', 'endsWith', 'includes', 'indexOf', 'lastIndexOf', 'match', 'matchAll', 'search', 'split',
  'replace', 'replaceAll', 'test', 'querySelector', 'querySelectorAll', 'get', 'set', 'has', 'delete',
])
const diagnosticProperties = /^(?:error|message|reason|detail|note|failureLabel|waitReason)$/
const semanticProperties = /^(?:id|key|url|href|src|path|cwd|className|data-.+)$/

function sourceFile(path, source) {
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
}

function propertyName(node) {
  return node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : undefined
}

function memberName(node) {
  return ts.isPropertyAccessExpression(node) ? node.name.text : propertyName(node)
}

function explicitMessageKey(node) {
  const parent = node.parent
  return parent && ts.isCallExpression(parent) && parent.arguments[0] === node && memberName(parent.expression) === 'translateMessage'
}

function semanticPosition(parent, child) {
  if (ts.isTypeNode(parent) || ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true
  if (parent.name === child && !ts.isJsxAttribute(parent)) return true
  if (ts.isPropertyAssignment(parent) && parent.initializer === child && semanticProperties.test(propertyName(parent.name) ?? '')) return true
  if (ts.isComputedPropertyName(parent) || (ts.isElementAccessExpression(parent) && parent.argumentExpression === child)) return true
  if (ts.isCaseClause(parent) && parent.expression === child) return true
  if (ts.isTaggedTemplateExpression(parent) && parent.template === child) return true
  if (ts.isBinaryExpression(parent) && comparisonOperators.has(parent.operatorToken.kind)) return true
  if (ts.isExpressionStatement(parent) && ts.isStringLiteralLike(child)) return true
  if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.[0] === child) {
    const name = memberName(parent.expression)
    return name === 'RegExp' || matchingMethods.has(name)
  }
  return false
}

function localizedExpression(node) {
  if (ts.isStringLiteralLike(node)) return { key: node.text, values: [] }
  if (!ts.isTemplateExpression(node)) return undefined
  const values = node.templateSpans.map(({ expression }) => expression)
  const key = node.head.text + node.templateSpans.map(({ literal }, index) => `{${index}}${literal.text}`).join('')
  return { key, values }
}

function concatenatedDiagnostic(node) {
  const plus = value => ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken
  if (!plus(node) || (node.parent && plus(node.parent) && node.parent.left === node)) return undefined
  const parts = []
  function collect(value) {
    if (!plus(value)) { parts.push(value); return }
    collect(value.left)
    parts.push(value.right)
  }
  collect(node)
  let key = '', index = 0, dynamic = false
  for (const part of parts) {
    if (ts.isStringLiteralLike(part)) {
      key += part.text
      dynamic = false
    } else if (!dynamic) {
      key += `{${index++}}`
      dynamic = true
    }
  }
  return han.test(key) ? key : undefined
}

function displayExpressions(file, visit, includeConcatenated = false) {
  // The adapter embeds page selectors and script. Some helpers parse model-authored
  // headings or assign a persisted name rather than present one.
  if (['brand.ts', 'web-chat-adapters.ts'].includes(basename(file.fileName))) return
  function walk(node) {
    if (ts.isFunctionDeclaration(node) && ['comparisonSections', 'blankSlot'].includes(node.name?.text)) return
    const expression = localizedExpression(node)
    if (expression && han.test(expression.key)) visit(node, expression)
    else if (includeConcatenated) {
      const key = concatenatedDiagnostic(node)
      if (key) visit(node, { key })
    }
    ts.forEachChild(node, child => { if (!semanticPosition(node, child)) walk(child) })
  }
  walk(file)
}

function moduleLabelProperty(node) {
  const property = node.parent
  if (!ts.isStringLiteralLike(node) || !property || !ts.isPropertyAssignment(property) || property.initializer !== node ||
      !ts.isObjectLiteralExpression(property.parent)) return undefined
  const key = propertyName(property.name)
  if (!key || property.parent.properties.filter(other => propertyName(other.name) === key).length !== 1) return undefined
  for (let ancestor = property.parent; ancestor; ancestor = ancestor.parent) {
    if (ts.isFunctionLike(ancestor) || ts.isClassLike(ancestor) || ts.isBlock(ancestor)) return undefined
    if (ts.isVariableStatement(ancestor)) {
      return ts.isSourceFile(ancestor.parent) && (ancestor.declarationList.flags & ts.NodeFlags.Const) !== 0 ? property : undefined
    }
  }
}

function isDiagnostic(node) {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (semanticPosition(parent, child)) return false
    if (ts.isPropertyAssignment(parent) && parent.initializer === child && diagnosticProperties.test(propertyName(parent.name) ?? '')) return true
    if (ts.isBinaryExpression(parent) && parent.right === child && diagnosticProperties.test(memberName(parent.left) ?? '')) return true
    if ((ts.isNewExpression(parent) || ts.isCallExpression(parent)) && parent.arguments?.includes(child)) {
      if (/Error$/.test(memberName(parent.expression) ?? '')) return true
      if (ts.isCallExpression(parent) && ['text', 'requireString', 'choice', 'directorySetting'].includes(memberName(parent.expression))) return true
    }
    if (ts.isThrowStatement(parent)) return true
    if (ts.isStatement(parent)) return false
  }
  return false
}

async function readModule(specifier, importer) {
  if (!specifier.startsWith('.')) return undefined
  const path = resolve(dirname(importer), specifier.replace(/\.js$/, ''))
  const paths = /\.tsx?$/.test(path) ? [path] : [path + '.ts', path + '.tsx']
  for (const candidate of paths) {
    try { return sourceFile(candidate, await readFile(candidate, 'utf8')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

function runtimeImport(node) {
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) return false
  if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) return false
  if (ts.isExportDeclaration(node)) return !node.isTypeOnly
  const clause = node.importClause
  if (clause?.isTypeOnly) return false
  return !clause?.namedBindings || clause.name || !ts.isNamedImports(clause.namedBindings) ||
    clause.namedBindings.elements.some(element => !element.isTypeOnly)
}

async function moduleGraph(entry) {
  const modules = new Map()
  async function visit(file) {
    // TypeScript uses forward slashes in fileName, including on Windows.
    if (modules.has(file.fileName) || resolve(file.fileName) === localeModule) return
    modules.set(file.fileName, file)
    for (const node of file.statements) {
      if (!runtimeImport(node)) continue
      const dependency = await readModule(node.moduleSpecifier.text, file.fileName)
      if (dependency) await visit(dependency)
    }
  }
  await visit(sourceFile(entry, await readFile(entry, 'utf8')))
  return modules.values()
}

export async function extractCatalog() {
  const messages = new Set()
  const errors = new Set()
  for (const file of await moduleGraph(clientEntry)) {
    if (basename(file.fileName) === 'web-chat-adapters.ts') {
      // These messages cross the guest boundary. Keep the guest script intact.
      for (const [, key] of file.text.matchAll(/message: '([^'\n]+)'/g)) if (han.test(key)) errors.add(key)
    } else displayExpressions(file, (_node, { key }) => messages.add(key))
  }
  for (const file of await moduleGraph(hostEntry)) displayExpressions(file, (node, { key }) => {
    if (isDiagnostic(node)) errors.add(key)
  }, true)
  function entries(keys) { return Object.fromEntries([...keys].sort().map(key => [key, ''])) }
  return { messages: entries(messages), errors: entries(errors) }
}

export async function verifyCatalog(catalog) {
  const expected = await extractCatalog()
  const placeholders = value => [...value.matchAll(/\{\d+\}/g)].map(match => match[0]).sort().join(',')
  const invalid = []
  for (const [kind, keys] of Object.entries(expected)) {
    for (const key of Object.keys(keys)) {
      const value = catalog[kind]?.[key]
      if (typeof value !== 'string' || !value.trim() || placeholders(value) !== placeholders(key)) {
        invalid.push(`${kind}: ${JSON.stringify(key)}`)
      }
    }
  }
  if (invalid.length) throw new Error(`Missing or invalid English translations in locale/en.json:\n${invalid.join('\n')}`)
}

export function localizeClient(messages) {
  const catalog = new Set(Object.keys(messages))
  return {
    name: 'qask-localize-client',
    setup(build) {
      build.onLoad({ filter: /\.tsx?$/ }, async args => {
        if (resolve(args.path) === localeModule || /[\\/]node_modules[\\/]/.test(args.path)) return
        const source = await readFile(args.path, 'utf8')
        const file = sourceFile(args.path, source)
        const expressions = new Map()
        displayExpressions(file, (node, expression) => {
          if (!catalog.has(expression.key) || explicitMessageKey(node)) return
          const property = moduleLabelProperty(node)
          expressions.set(property ?? node, { ...expression, property })
        })
        if (!expressions.size) return
        function edits(node) {
          const expression = expressions.get(node)
          const start = node.getStart(file)
          if (expression) {
            // Coerce each interpolation before evaluating the next, as the original template did.
            const values = expression.values.map(value => ', `${(' + render(value, value.getStart(file)) + ')}`').join('')
            const call = `${translator}(${JSON.stringify(expression.key)}${values})`
            const text = expression.property ? `get ${expression.property.name.getText(file)}() { return ${call} }`
              : ts.isJsxAttribute(node.parent) ? `{${call}}` : call
            return [{ start, end: node.end, text }]
          }
          const result = []
          ts.forEachChild(node, child => { result.push(...edits(child)) })
          return result
        }
        function render(node, start) {
          let contents = ''
          for (const edit of edits(node)) {
            contents += source.slice(start, edit.start) + edit.text
            start = edit.end
          }
          return contents + source.slice(start, node.end)
        }
        const importPath = relative(dirname(args.path), localeModule).replace(/\\/g, '/').replace(/\.ts$/, '.js')
        const module = importPath.startsWith('.') ? importPath : './' + importPath
        return {
          contents: `import { translateMessage as ${translator} } from ${JSON.stringify(module)};\n` + render(file, 0),
          loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: dirname(args.path),
        }
      })
    },
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--extract') {
  process.stdout.write(JSON.stringify(await extractCatalog(), null, 2) + '\n')
}
