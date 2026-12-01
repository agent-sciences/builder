import { spawn } from 'node:child_process';

for (const name of ['check', 'build:lib', 'build:web', 'test:browser']) {
  const code = await new Promise((resolve, reject) => {
    const child = spawn('npm', ['run', name], { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });
  if (code) process.exit(code);
}
