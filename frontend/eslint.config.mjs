export default [{
  files: ["**/*.js", "**/*.jsx"],
  languageOptions: {
    ecmaVersion: "latest", sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true } },
    globals: { window: "readonly", document: "readonly", fetch: "readonly", Headers: "readonly", URL: "readonly",
      URLSearchParams: "readonly", Blob: "readonly", FormData: "readonly", console: "readonly", setTimeout: "readonly",
      clearTimeout: "readonly", navigator: "readonly", Date: "readonly", Number: "readonly" },
  },
  rules: { "no-undef": "error", "no-unused-vars": ["error", { varsIgnorePattern: "^React$" }] },
}];
