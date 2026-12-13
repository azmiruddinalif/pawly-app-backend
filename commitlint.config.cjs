/** Conventional commits (feat:, fix:, chore:, docs:, test:, ci:, refactor:, perf:, build:). */
module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'header-max-length': [2, 'always', 100],
    'body-max-line-length': [1, 'always', 120],
  },
};
