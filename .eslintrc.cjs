module.exports = {
  root: true,
  env: {
    browser: true,
    es2022: true,
    node: true,
  },
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'script',
  },
  extends: ['eslint:recommended'],
  globals: {
    IMask: 'readonly',
  },
  rules: {
    curly: 'error',
    eqeqeq: ['error', 'smart'],
    'no-console': ['warn', { allow: ['warn', 'error'] }],
    'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
  },
  ignorePatterns: ['dist/', 'node_modules/', 'upload/', '.cdn-upload/', 'public/js/webflow.js'],
  overrides: [
    {
      files: ['public/js/analytics.js', 'public/js/utm-attribution.js'],
      parserOptions: { sourceType: 'module' },
    },
    {
      files: ['tests/visual/**/*.js'],
      rules: {
        'no-restricted-syntax': ['error', {
          selector: 'CallExpression[callee.property.name=/^(locator|waitForSelector|querySelector(All)?|getElementsByClassName|getElementById|closest)$/]',
          message: 'Выбирайте блоки через getByTestId(), поля через getByLabel(), кнопки и ссылки через getByRole().',
        }, {
          selector: 'CallExpression[callee.object.name=/^(page|frame)$/][callee.property.name=/^(click|dblclick|tap|fill|press|hover|focus|check|uncheck|selectOption|[$]{1,2}(eval)?)$/]',
          message: 'Выберите элемент через getByTestId(), getByLabel() или getByRole() и выполните действие на нём.',
        }],
      },
    },
    {
      files: ['mock-server.js', 'scripts/watch-static.cjs', 'scripts/build-static.cjs', 'scripts/prepare-cdn-assets.cjs'],
      rules: {
        'no-console': 'off',
      },
    },
  ],
};
