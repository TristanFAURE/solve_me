import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fixture = join(root, 'tests/fixtures/consumer');

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 180_000 });
  assert.equal(result.status, 0, `${command} ${args.join(' ')} failed:\n${result.stderr}\n${result.stdout}`);
  return result.stdout;
}

async function filesIn(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(async (entry) => entry.isDirectory()
    ? filesIn(join(directory, entry.name)) : [join(directory, entry.name)]))).flat();
}

test('packed artifact builds in an independently installed Vite consumer', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'solver-package-'));
  try {
    const packResult = JSON.parse(run('npm', ['pack', './dist/lib', '--pack-destination', workspace, '--json'], root));
    const pack = Array.isArray(packResult) ? packResult[0] : Object.values(packResult)[0];
    const packagedFiles = pack.files.map(({ path }) => path);
    assert.ok(packagedFiles.length > 0, 'npm pack must report packaged files');
    for (const directory of ['pages', 'components', 'app', 'storage', 'workbooks', 'collaboration']) {
      assert.ok(!packagedFiles.some((path) => path.split('/').includes(directory)), `tarball must not contain ${directory}: ${packagedFiles.join(', ')}`);
    }
    for (const name of ['migration', 'validateEventStaffingProject', 'administratorRepair']) {
      assert.ok(packagedFiles.includes(`src/core/eventStaffing/${name}.js`), `tarball must contain core event staffing ${name}`);
    }
    const tarballs = (await readdir(workspace)).filter((name) => name.endsWith('.tgz'));
    assert.equal(tarballs.length, 1, 'npm pack must produce exactly one tarball');
    const consumer = join(workspace, 'consumer');
    await cp(fixture, consumer, { recursive: true });
    run('npm', ['install', '--prefix', consumer, '--ignore-scripts', '--no-audit', '--no-fund', join(workspace, tarballs[0])], root);
    const installed = join(consumer, 'node_modules/constraint-management');
    const packageJson = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
    assert.equal(packageJson.exports['.'], './src/api/generic.js');
    assert.equal(packageJson.exports['./event-staffing'], './src/api/eventStaffing.js');
    assert.deepEqual(packageJson.dependencies, { highs: '1.15.3' });
    assert.match(await readFile(join(installed, 'LICENSE'), 'utf8'), /MIT License/);
    run('node', [join(root, 'node_modules/vite/bin/vite.js'), 'build', consumer, '--base', '/planner/', '--outDir', join(consumer, 'dist')], consumer);
    const assets = await filesIn(join(consumer, 'dist'));
    assert.ok(assets.some((asset) => asset.endsWith('.wasm')), `HiGHS WASM must be emitted for the consumer; got ${assets.map((asset) => asset.slice(consumer.length + 1)).join(', ')}`);
    const highsWorker = assets.find((asset) => /solveHighsWorker.*\.js$/.test(asset));
    assert.ok(highsWorker, 'HiGHS worker must be emitted for the consumer');
    assert.ok(assets.some((asset) => /solveWorker.*\.js$/.test(asset)), 'JS worker must be emitted for the consumer');
    assert.match(await readFile(highsWorker, 'utf8'), /\.wasm/, 'HiGHS worker must reference the emitted WASM');
    if (process.env.SKIP_PACKAGE_BROWSER === '1') return;

    const output = join(consumer, 'dist');
    const server = createServer(async (request, response) => {
      try {
        const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
        if (!pathname.startsWith('/planner/')) throw new Error('Invalid asset base');
        const assetPath = pathname.slice('/planner'.length);
        const file = resolve(output, `.${assetPath === '/' ? '/index.html' : assetPath}`);
        if (!file.startsWith(output + sep)) throw new Error('Invalid asset path');
        const mime = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
        response.setHeader('Content-Type', mime[extname(file)] ?? 'application/octet-stream');
        response.end(await readFile(file));
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const browser = await chromium.launch({ headless: true });
      try {
        const page = await browser.newPage();
        const wasmResponses = [];
        page.on('response', (response) => {
          if (response.url().endsWith('.wasm')) wasmResponses.push(response.status());
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/planner/`);
        await page.waitForFunction(() => window.packagedSolver?.eventStaffing?.solveStaffingPlan);
        const result = await page.evaluate(async () => {
          const { solveStaffingPlan } = window.packagedSolver.eventStaffing;
          return (await solveStaffingPlan(window.smokeStaffingProject, {
            engine: 'highs', mode: 'optimize', timeLimitMs: 20_000,
          }).promise);
        });
        assert.equal(result.status, 'solved', JSON.stringify(result));
        assert.equal(result.solutions[0].assignments.length, 1);
        assert.deepEqual(wasmResponses, [200], 'production browser must fetch the emitted WASM');
      } finally {
        await browser.close();
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
