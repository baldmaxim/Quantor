#!/usr/bin/env node
/** Управление локальным стеком Quantor без дополнительных зависимостей. */
import { spawn, spawnSync } from 'node:child_process';
import { createConnection } from 'node:net';
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { apiDir, repoRoot, venvExists, venvPython } from './paths.mjs';

const runDir = join(repoRoot, '.quantor-run');
const composeFile = join(repoRoot, 'infra', 'docker-compose.yml');
const services = {
  api: {
    label: 'API',
    port: 8000,
    url: 'http://localhost:8000/health/ready',
    cwd: apiDir,
    command: () => [
      venvPython(),
      '-m',
      'uvicorn',
      'app.main:app',
      '--reload',
      '--host',
      '0.0.0.0',
      '--port',
      '8000',
    ],
  },
  worker: { label: 'Исполнитель', cwd: apiDir, command: () => [venvPython(), '-m', 'app.worker'] },
  web: {
    label: 'Портал',
    port: 3000,
    url: 'http://localhost:3000',
    cwd: join(repoRoot, 'apps', 'web'),
    command: () => [
      process.execPath,
      join(repoRoot, 'apps', 'web', 'node_modules', 'next', 'dist', 'bin', 'next'),
      'dev',
      '--hostname',
      '0.0.0.0',
      '--port',
      '3000',
    ],
  },
  admin: {
    label: 'Админка',
    port: 3001,
    url: 'http://localhost:3001',
    cwd: join(repoRoot, 'apps', 'admin'),
    command: () => [
      process.execPath,
      join(repoRoot, 'apps', 'admin', 'node_modules', 'next', 'dist', 'bin', 'next'),
      'dev',
      '--hostname',
      '0.0.0.0',
      '--port',
      '3001',
    ],
  },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const statePath = (name) => join(runDir, `${name}.json`);
const logPath = (name) => join(runDir, `${name}.log`);
const ensureRunDir = () => mkdirSync(runDir, { recursive: true });
const readState = (name) => {
  try {
    return JSON.parse(readFileSync(statePath(name), 'utf8'));
  } catch {
    return null;
  }
};
const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const failure = (message) => {
  throw new Error(message);
};

function command(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 180_000,
    ...options,
  });
  if (result.error || result.status !== 0) {
    const detail = (result.stderr || result.stdout || result.error?.message || '').trim();
    failure(`${command} ${args.join(' ')}: ${detail || `код ${result.status}`}`);
  }
  return (result.stdout || '').trim();
}

function docker(args) {
  return command('docker', [
    'compose',
    '-f',
    composeFile,
    '--project-directory',
    repoRoot,
    ...args,
  ]);
}

function containerState(name, format) {
  try {
    return command('docker', ['inspect', '--format', format, name], { timeout: 5000 });
  } catch {
    return null;
  }
}

function envPort(name, fallback) {
  const value =
    process.env[name] ||
    (() => {
      try {
        const content = readFileSync(join(repoRoot, '.env'), 'utf8');
        const line = content
          .split(/\r?\n/)
          .find((row) => new RegExp(`^\\s*${name}\\s*=`).test(row));
        return line
          ?.split('=')
          .slice(1)
          .join('=')
          .trim()
          .replace(/^['"]|['"]$/g, '');
      } catch {
        return null;
      }
    })();
  const port = value ? Number(value) : fallback;
  if (!Number.isInteger(port) || port < 1 || port > 65535) failure(`Некорректный ${name} в .env`);
  return port;
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(1000);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function waitFor(check, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (await check()) return;
    await sleep(1000);
  } while (Date.now() < deadline);
  failure(message);
}

async function httpReady(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'manual' });
    return response.status < 500;
  } catch {
    return false;
  }
}

function prerequisites() {
  if (!venvExists()) failure('Нет apps/api/.venv. Выполните pnpm install и pnpm run setup.');
  for (const name of ['web', 'admin']) {
    if (!existsSync(services[name].command()[1]))
      failure(`Нет зависимостей ${name}. Выполните pnpm install.`);
  }
  command('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 10_000 });
}

function startProcess(name, options = {}) {
  ensureRunDir();
  const service = services[name];
  const [executable, ...args] = service.command();
  const logFd = openSync(logPath(name), 'a');
  try {
    writeFileSync(logFd, `\n=== ${new Date().toISOString()} ${service.label} ===\n`);
    const child = spawn(executable, args, {
      cwd: service.cwd,
      // In panel mode, keep services on the hidden supervisor's console.
      // Detached console processes open Windows Terminal with some system setups.
      detached: process.platform !== 'win32' || !options.hold,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    });
    if (!child.pid) failure(`Не удалось запустить ${service.label}`);
    child.unref();
    writeFileSync(
      statePath(name),
      JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString() }),
    );
  } finally {
    closeSync(logFd);
  }
}

function stopProcess(name) {
  const state = readState(name);
  if (!state) return;
  if (alive(state.pid)) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(state.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try {
        process.kill(-state.pid, 'SIGTERM');
      } catch {
        /* уже завершён */
      }
    }
  }
  rmSync(statePath(name), { force: true });
}

function openUrl(url) {
  const [exe, args] =
    process.platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
  child.on('error', (error) => console.warn(`Браузер не открылся: ${error.message}`));
  child.unref();
}

async function withLock(action) {
  ensureRunDir();
  const path = join(runDir, 'launcher.lock');
  let fd;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fd = openSync(path, 'wx');
      break;
    } catch {
      let oldPid;
      try {
        oldPid = Number(readFileSync(path, 'utf8'));
      } catch {
        /* lock ещё записывается */
      }
      if (attempt === 0 && oldPid && !alive(oldPid)) {
        rmSync(path, { force: true });
        continue;
      }
      failure('Запускатор уже выполняет команду. Дождитесь её завершения.');
    }
  }
  try {
    writeFileSync(fd, String(process.pid));
    await action();
  } finally {
    closeSync(fd);
    rmSync(path, { force: true });
  }
}

async function start(options = {}) {
  await withLock(async () => {
    prerequisites();
    console.log('Поднимаю PostgreSQL и MinIO...');
    docker(['up', '-d']);
    const postgresPort = envPort('POSTGRES_PORT', 5432);
    const minioPort = envPort('S3_PORT', 9000);
    await waitFor(
      async () =>
        containerState('quantor-postgres', '{{.State.Health.Status}}') === 'healthy' &&
        containerState('quantor-minio', '{{.State.Health.Status}}') === 'healthy' &&
        containerState('quantor-minio-init', '{{.State.Status}}:{{.State.ExitCode}}') ===
          'exited:0' &&
        (await portOpen(postgresPort)) &&
        (await portOpen(minioPort)),
      120_000,
      'PostgreSQL или MinIO не готовы за 2 минуты. Проверьте docker compose ps и logs.',
    );
    console.log('Применяю миграции базы...');
    command(venvPython(), ['-m', 'alembic', 'upgrade', 'head'], { cwd: apiDir });

    const launched = [];
    try {
      for (const name of Object.keys(services)) {
        const service = services[name];
        const state = readState(name);
        if (state && alive(state.pid)) {
          console.log(`${service.label}: уже запущен (PID ${state.pid})`);
          continue;
        }
        if (state) rmSync(statePath(name), { force: true });
        if (service.port && (await portOpen(service.port)))
          failure(
            `Порт ${service.port} занят чужим процессом. Освободите порт и повторите запуск.`,
          );
        startProcess(name, options);
        launched.push(name);
        console.log(`${service.label}: запущен`);
      }
      for (const name of ['api', 'web', 'admin']) {
        const service = services[name];
        await waitFor(
          async () => alive(readState(name)?.pid) && (await httpReady(service.url)),
          90_000,
          `${service.label} не ответил на ${service.url}. Смотрите лог: ${logPath(name)}`,
        );
      }
      if (!alive(readState('worker')?.pid))
        failure(`Исполнитель завершился. Смотрите ${logPath('worker')}`);
    } catch (error) {
      for (const name of launched.reverse()) stopProcess(name);
      throw error;
    }
    console.log(
      '\nГотово: портал http://localhost:3000, админка http://localhost:3001, API http://localhost:8000/api/docs',
    );
    if (!options.noOpen) openUrl('http://localhost:3000');
  });
}

async function stop(options = {}) {
  await withLock(async () => {
    for (const name of Object.keys(services).reverse()) {
      stopProcess(name);
      console.log(`${services[name].label}: остановлен`);
    }
    if (!options.keepInfra) {
      docker(['down']);
      console.log('Инфраструктура остановлена; данные Docker сохранены.');
    }
  });
}

async function status() {
  for (const [name, service] of Object.entries(services)) {
    const state = readState(name);
    const running = state && alive(state.pid);
    const ready = running && service.url ? await httpReady(service.url) : running;
    console.log(
      `${service.label.padEnd(14)} ${ready ? 'работает' : running ? 'запускается' : 'остановлен'}${running ? ` (PID ${state.pid})` : ''}`,
    );
  }
  try {
    console.log('\nDocker:\n' + docker(['ps']));
  } catch (error) {
    console.log(`Docker: недоступен (${error.message})`);
  }
}

function logs(name) {
  const names = name ? [name] : Object.keys(services);
  for (const item of names) {
    if (!services[item])
      failure(`Неизвестный сервис ${item}. Возможные: ${Object.keys(services).join(', ')}`);
    console.log(`\n=== ${services[item].label}: ${logPath(item)} ===`);
    try {
      console.log(readFileSync(logPath(item), 'utf8').split(/\r?\n/).slice(-80).join('\n'));
    } catch {
      console.log('Лога пока нет.');
    }
  }
}

async function menu() {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    while (true) {
      console.log(
        '\nQuantor — управление приложениями\n1. Запустить всё\n2. Состояние\n3. Открыть портал и админку\n4. Показать логи\n5. Остановить всё\n0. Выход',
      );
      const choice = (await rl.question('Выберите действие: ')).trim();
      if (choice === '0') break;
      try {
        if (choice === '1') await start();
        else if (choice === '2') await status();
        else if (choice === '3') {
          openUrl('http://localhost:3000');
          openUrl('http://localhost:3001');
        } else if (choice === '4') logs();
        else if (choice === '5') await stop();
        else console.log('Неизвестная команда.');
      } catch (error) {
        console.error(`Ошибка: ${error.message}`);
      }
    }
  } finally {
    rl.close();
  }
}

const [action = 'help', ...args] = process.argv.slice(2);
try {
  if (action === 'menu') await menu();
  else if (action === 'start') {
    const hold = args.includes('--hold');
    await start({ noOpen: args.includes('--no-open'), hold });
    if (hold) {
      // The hidden PowerShell parent must stay alive so its console remains
      // available to Next.js, Uvicorn and their child processes.
      while (Object.keys(services).some((name) => alive(readState(name)?.pid))) {
        await sleep(2000);
      }
    }
  } else if (action === 'stop') await stop({ keepInfra: args.includes('--keep-infra') });
  else if (action === 'status') await status();
  else if (action === 'logs') logs(args[0]);
  else if (action === 'open') {
    openUrl('http://localhost:3000');
    openUrl('http://localhost:3001');
  } else if (action === 'help')
    console.log(
      'Команды: start [--no-open] [--hold], stop [--keep-infra], status, logs [api|worker|web|admin], open, menu',
    );
  else failure(`Неизвестная команда: ${action}`);
} catch (error) {
  console.error(`Ошибка: ${error.message}`);
  process.exitCode = 1;
}
