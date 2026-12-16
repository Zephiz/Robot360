import js from '@eslint/js'
import globals from 'globals'
export default [
  { ignores: ['node_modules/**', 'workshop/**/*.js'] },
  {
    ...js.configs.recommended,
    ignores: ['workshop/**'],
  },
  {
    ignores: ['workshop/**'],
    languageOptions: { globals: globals.node },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
  { files: ['web/*.js', 'field/*.js', 'test/field-browser.mjs', 'test/browser.mjs'], languageOptions: { globals: globals.browser } },
  {
    files: ['workshop/**/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: { 'no-undef': 'error' },
  },
]
