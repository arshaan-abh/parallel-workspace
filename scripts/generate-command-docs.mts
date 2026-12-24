import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const readme = join(root, 'README.md')
const help = execFileSync(process.execPath, [join(root, 'scripts', 'tasks.mts'), '--help'], {
  cwd: root,
  encoding: 'utf8',
})
const lines = help.trimEnd().split(/\r?\n/)
const commands: Array<{ syntax: string; description: string }> = []

for (let index = 0; index < lines.length - 1; index += 1) {
  const syntax = lines[index].trim()
  const description = lines[index + 1].trim()
  if (!syntax || !lines[index + 1].startsWith('  ')) continue
  commands.push({ syntax, description })
  index += 1
}

if (!commands.length) throw Error('Could not read command definitions from the CLI help output')

const start = '<!-- BEGIN GENERATED COMMAND TABLE -->'
const end = '<!-- END GENERATED COMMAND TABLE -->'
const source = readFileSync(readme, 'utf8')
const startIndex = source.indexOf(start)
const endIndex = source.indexOf(end)
if (startIndex === -1 || endIndex <= startIndex)
  throw Error('README command table markers are missing')
const newline = source.includes('\r\n') ? '\r\n' : '\n'

const commandWidth = Math.max('Command'.length, ...commands.map(({ syntax }) => syntax.length + 2))
const descriptionWidth = Math.max(
  'Description'.length,
  ...commands.map(({ description }) => description.length),
)
const row = (syntax: string, description: string) =>
  `| ${syntax.padEnd(commandWidth)} | ${description.padEnd(descriptionWidth)} |`
const table = [
  row('Command', 'Description'),
  row('-'.repeat(commandWidth), '-'.repeat(descriptionWidth)),
  ...commands.map(({ syntax, description }) => row(`\`${syntax}\``, description)),
].join(newline)
const replacement = [start, '', table, '', end].join(newline)
const updated = `${source.slice(0, startIndex)}${replacement}${source.slice(endIndex + end.length)}`
if (process.argv.includes('--check')) {
  if (updated !== source) {
    console.error('README command table is out of date; run npm run docs:commands')
    process.exitCode = 1
  }
} else {
  writeFileSync(readme, updated)
}
