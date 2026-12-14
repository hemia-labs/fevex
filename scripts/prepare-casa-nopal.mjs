import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withLegacyZuno } from '../examples/unfol/casa-nopal.ts';
import { inventoryActions } from '../examples/unfol/casa-nopal-inventory.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const playground = join(root, 'examples/next-playground');
const unfol = resolve(process.argv[2] ?? process.env.UNFOL_REPO ?? join(root, '../unfol'));
const output = resolve(process.argv[3] ?? join(root, 'examples/nest-api/.fevex/unfol'));
const resolveReact = createRequire(join(playground, 'package.json')).resolve;

execFileSync('pnpm', ['prepare:fevex', output], { cwd: unfol, stdio: 'inherit' });
const temporary = mkdtempSync(join(tmpdir(), 'casa-nopal-'));
try {
  const zuno = join(unfol, 'packages/zuno/src');
  const { zunoComponentDefinitions } = await import(pathToFileURL(join(zuno, 'catalog.ts')).href);
  const zunoPath = join(zuno, 'index.tsx');
  const configuredPath = process.env.FEVEX_UNFOL_REACT_CATALOG;
  const adapterPath = configuredPath ? resolve(configuredPath) : zunoPath;
  const adapter = await import(pathToFileURL(adapterPath).href);
  const { version, components } = configuredPath
    ? adapter
    : { version: 'zuno/1', components: adapter.zunoComponents };
  if (typeof version !== 'string' || !version.trim() || !components || !Object.keys(components).length) {
    throw new Error('The React catalog must export a nonempty version and components registry.');
  }
  const contracts = Object.fromEntries(Object.entries(components).map(([name, { render, ...contract }]) => {
    if (typeof render !== 'function') throw new Error(`Component ${name} needs a React renderer.`);
    return [name, contract];
  }));
  const catalog = { version: `casa-nopal/2/${version}`, editableViews: true, components: contracts, actions: inventoryActions };
  const legacyCatalog = withLegacyZuno(zunoComponentDefinitions);
  const entry = join(temporary, 'entry.ts');
  writeFileSync(entry, `
    import { UnfolView } from ${JSON.stringify(join(unfol, 'packages/react/src/index.tsx'))};
    import { createInventoryMount } from ${JSON.stringify(join(playground, 'components/casa-nopal/renderer.tsx'))};
    import { zunoComponents } from ${JSON.stringify(zunoPath)};
    ${configuredPath ? `import { components } from ${JSON.stringify(adapterPath)};` : 'const components = zunoComponents;'}
    export const mount = createInventoryMount(UnfolView, {
      catalog: ${JSON.stringify(catalog)}, components,
      legacyCatalog: ${JSON.stringify(legacyCatalog)}, zuno: zunoComponents,
    });
  `);
  const build = await Bun.build({
    entrypoints: [entry], outdir: output, naming: 'casa-nopal.mjs',
    target: 'browser', format: 'esm', minify: true, tsconfig: join(playground, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'playground-react',
      setup(build) {
        build.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, ({ path }) => ({ path: resolveReact(path) }));
      },
    }],
  });
  if (!build.success) throw new AggregateError(build.logs, 'Could not build Casa Nopal');
  writeFileSync(join(output, 'casa-nopal-catalog.json'), JSON.stringify(catalog));
  // Tailwind scans the actual browser bundle even when Unfol lives outside Fevex.
  const styleSource = join(playground, '.fevex');
  mkdirSync(styleSource, { recursive: true });
  copyFileSync(join(output, 'casa-nopal.mjs'), join(styleSource, 'casa-nopal.mjs'));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
