/**
 * Layer rules (≈ the iOS agent's ModuleGraphTests / ARCHITECTURE_RULES.md).
 * Run with `pnpm lint:arch`; CI fails on any violation.
 */
const pkg = name => `^packages/${name}/`

module.exports = {
  forbidden: [
    {
      name: "core-is-pure",
      comment: "core holds domain + ports only: no adapters, no LLM, no I/O libraries",
      severity: "error",
      from: { path: pkg("core") },
      to: { path: ["^packages/(?!core/)", "node_modules/(playwright|@langchain|fast-xml-parser|web-tree-sitter|better-sqlite3)"] },
    },
    {
      name: "adapters-only-see-core",
      severity: "error",
      from: { path: "^packages/adapter-" },
      to: { path: "^packages/(?!core/)", pathNot: "^packages/adapter-[^/]+/" },
    },
    {
      name: "adapters-are-independent",
      severity: "error",
      from: { path: "^packages/adapter-([^/]+)/" },
      to: { path: "^packages/adapter-", pathNot: "^packages/adapter-$1/" },
    },
    {
      name: "only-apps-compose-adapters",
      comment: "control plane, gateway, testgen etc. talk to the DeviceDriver port, never a concrete adapter",
      severity: "error",
      from: { path: "^packages/(?!adapter-)" },
      to: { path: "^packages/adapter-" },
    },
    {
      name: "leaf-libraries",
      comment: "code-intel depends on nothing internal; testgen only on core, code-intel, llm",
      severity: "error",
      from: { path: pkg("code-intel") },
      to: { path: "^packages/(?!code-intel/)" },
    },
    {
      name: "testgen-deps",
      severity: "error",
      from: { path: pkg("testgen") },
      to: { path: "^packages/(?!(testgen|core|code-intel|llm)/)" },
    },
    {
      name: "tools-deps",
      comment: "QA tools depend on core + code-intel + the independent API engine (no adapters, no apps)",
      severity: "error",
      from: { path: pkg("tools") },
      to: { path: "^packages/(?!(tools|core|code-intel|api-testing-agent)/)" },
    },
    {
      name: "api-engine-via-tools",
      comment: "Only the tools adapter may import the engine SDK from UTA.",
      severity: "error",
      from: { path: "^(apps/|packages/(?!(tools|api-testing-agent)/))" },
      to: { path: pkg("api-testing-agent") },
    },
    {
      name: "api-engine-public-entry",
      severity: "error",
      from: { path: pkg("tools") },
      to: { path: pkg("api-testing-agent"), pathNot: "^packages/api-testing-agent/src/index[.]ts$" },
    },
    {
      name: "api-engine-is-independent",
      comment: "The embeddable API engine has no UTA host dependencies",
      severity: "error",
      from: { path: pkg("api-testing-agent") },
      to: { path: "^packages/(?!api-testing-agent/)" },
    },
    {
      name: "packages-never-import-apps",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      name: "no-unresolvable",
      comment: "an import of an undeclared workspace package would otherwise slip past the path rules",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "no-undeclared-deps",
      severity: "error",
      from: {},
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown"] },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)test/|\\.test\\.ts$" },
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "require", "node", "default"] },
    preserveSymlinks: false,
  },
}
