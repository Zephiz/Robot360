// The viewer is plain browser scripts without a bundler, so nothing else would notice a name that no file defines,
// or a script that a processed visit would be missing. Checked here from index.html's own list and order.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { Linter } from 'eslint'
import globals from 'globals'
import { VIEWER_FILES } from '../workshop/lib/paths.mjs'

const root = new URL('../workshop/viewer-template/', import.meta.url)
const page = readFileSync(new URL('index.html', root), 'utf8')
const read = (name) => readFileSync(new URL(name, root), 'utf8')
const scripts = [...page.matchAll(/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g)]
  .map(([, src, text]) => ({ src, text: src ? null : text }))
  .filter((s) => s.src !== 'data/track.js')
const alone = (text) => /^\s*(?:\/\/[^\n]*\n|\s)*\(\(\) => \{/.test(text)

const problems = (text, name) =>
  new Linter()
    .verify(text, [
      {
        languageOptions: {
          sourceType: 'script',
          globals: {
            ...globals.browser,
            R360Nav: 'readonly',
            R360Outside: 'readonly',
            QR: 'readonly',
            R360Share: 'readonly',
            fixesFor: 'readonly',
            fixHtml: 'readonly',
            fixText: 'readonly',
          },
        },
        rules: { 'no-undef': 'error', 'no-redeclare': ['error', { builtinGlobals: false }] },
      },
    ])
    .map((m) => `${name}:${m.line} ${m.message}`)

test('every script and style the viewer loads is copied into a processed visit', () => {
  const linked = [...page.matchAll(/(?:src|href)="([a-z0-9_-]+\.(?:js|css))"/g)].map((m) => m[1])
  assert.ok(linked.length > 20)
  assert.deepEqual(
    linked.filter((f) => !VIEWER_FILES.includes(f)),
    [],
  )
  const present = new Set(readdirSync(root))
  assert.deepEqual(
    VIEWER_FILES.filter((f) => !present.has(f)),
    [],
  )
})

test('the scripts the site server puts inside the page cannot end their own tag', () => {
  for (const { src } of scripts) if (src) assert.doesNotMatch(read(src), /<\/(?:script|body)/i, src)
})

test('every name the viewer scripts use is defined', () => {
  const shared = scripts.map((s) => s.text ?? read(s.src)).filter((text) => !alone(text))
  assert.deepEqual(problems(shared.join('\n;\n'), 'shared scripts'), [])
  for (const s of scripts)
    if (s.src && alone(read(s.src))) assert.deepEqual(problems(read(s.src), s.src), [])
})

test('every name the site pages use is defined', () => {
  const site = new URL('../site-viewer/', root)
  const pages = readdirSync(site).filter((f) => /\.(?:js|html)$/.test(f))
  assert.ok(pages.includes('compare.html') && pages.includes('date-split.js'))
  for (const f of pages) {
    const text = readFileSync(new URL(f, site), 'utf8')
    const code = f.endsWith('.js')
      ? text
      : [...text.matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)]
          .map((m) => m[1])
          .join('\n;\n')
    assert.deepEqual(problems(code, f), [])
  }
})
