import { spawn } from 'node:child_process';

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const services = [
  { name: 'api', args: ['run', 'dev:api'] },
  { name: 'client-web', args: ['run', 'dev:client'] },
  { name: 'platform-admin', args: ['run', 'dev:platform'] }
];

const children = services.map((service) => {
  const child = spawn(npmCmd, service.args, {
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  child.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(`[${service.name}] exited with code ${code}`);
    }
  });
  return child;
});

function shutdown() {
  for (const child of children) {
    if (child.pid) {
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/f', '/t']);
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        // ignore cleanup errors
      }
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
