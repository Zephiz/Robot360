import js from '@eslint/js'
import globals from 'globals'
export default [
  { ignores: ['node_modules/**', 'workshop/**/*.js', 'field/web/dist/**', 'field/web/.wrangler/**'] },
  {
    ...js.configs.recommended,
    ignores: ['workshop/**'],
  },
  {
    ignores: ['workshop/**'],
    languageOptions: { globals: globals.node },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
  { files: ['web/*.js', 'field/*.js', 'field/web/*.js', 'test/field-browser.mjs', 'test/field-devices.mjs', 'test/field-live-browser.mjs', 'test/field-live-ai-browser.mjs', 'test/browser.mjs', 'test/recovery-browser.mjs', 'test/map-browser.mjs', 'tools/bench-cloud.mjs'], languageOptions: { globals: globals.browser } },
  {
    files: ['workshop/**/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
    },
  },
]
