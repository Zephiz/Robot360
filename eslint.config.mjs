import js from '@eslint/js'
import globals from 'globals'
export default [
  { ignores: ['workshop/**', 'node_modules/**'] },
  js.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
  { files: ['web/*.js', 'test/browser.mjs'], languageOptions: { globals: globals.browser } },
]
