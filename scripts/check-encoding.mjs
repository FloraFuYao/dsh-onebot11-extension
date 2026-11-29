#!/usr/bin/env node
/**
 * Encoding guard.
 *
 * Mixed rules on Windows, and both halves matter:
 *
 *   - PowerShell / cmd scripts: UTF-8 **with BOM**. Windows PowerShell 5.1 reads a
 *     BOM-less script as ANSI, so a Chinese comment or string turns into mojibake
 *     (and sometimes into a parse error).
 *   - everything else (JSON, JS, YAML, Markdown, SVG): UTF-8 **without BOM**.
 *     A BOM in front of `{` breaks `JSON.parse`, and several YAML parsers choke on
 *     it as well.
 *
 * Line endings: text files use LF; the Windows script types use CRLF.
 *
 * Run: `npm run check:encoding`
 */

import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

const BOM_REQUIRED = new Set(['.ps1', '.cmd', '.bat'])
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage'])
const TEXT_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.yml',
  '.yaml',
  '.svg',
  '.txt',
  '.ps1',
  '.cmd',
  '.bat',
])

const BOM = Buffer.from([0xef, 0xbb, 0xbf])

/** @param {string} dir */
async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(full)
    else if (entry.isFile()) yield full
  }
}

const problems = []
let checked = 0

for await (const file of walk(process.cwd())) {
  const extension = path.extname(file).toLowerCase()
  const isDotfile = path.basename(file) === '.gitignore'
  if (!TEXT_EXTENSIONS.has(extension) && !isDotfile) continue

  const buffer = await readFile(file)
  const hasBom = buffer.length >= 3 && buffer.subarray(0, 3).equals(BOM)
  const wantsBom = BOM_REQUIRED.has(extension)
  checked += 1

  if (wantsBom && !hasBom) problems.push(`${file}: 需要 UTF-8 BOM（Windows 脚本）`)
  if (!wantsBom && hasBom) problems.push(`${file}: 不要 BOM（${extension || 'dotfile'}）`)

  const text = buffer.toString('utf8')
  const hasCrlf = text.includes('\r\n')
  if (wantsBom && !hasCrlf) problems.push(`${file}: Windows 脚本建议 CRLF`)
  if (!wantsBom && hasCrlf) problems.push(`${file}: 请用 LF 换行`)
}

if (problems.length > 0) {
  console.error(`编码检查失败（${problems.length} 项）：`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(`编码检查通过：${checked} 个文本文件（脚本带 BOM/CRLF，其余无 BOM/LF）`)
