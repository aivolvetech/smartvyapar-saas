import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', 'tests/distributor-navigation.test.mjs'], {
  cwd: fileURLToPath(new URL('../', import.meta.url)),
  env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL('../apps/client-web/tsconfig.json', import.meta.url)) },
  stdio: 'inherit'
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
