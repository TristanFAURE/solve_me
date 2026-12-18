import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const output = new URL('../dist/lib/', import.meta.url);
await rm(output, { recursive: true, force: true });
for (const directory of ['api', 'core', 'solver', 'utils']) {
  await cp(new URL(`src/${directory}/`, root), new URL(`src/${directory}/`, output), { recursive: true });
}
await mkdir(new URL('src/pages/eventStaffing/', output), { recursive: true });
for (const name of ['migration', 'validateEventStaffingProject', 'administratorRepair']) {
  await cp(new URL(`src/pages/eventStaffing/${name}.js`, root), new URL(`src/pages/eventStaffing/${name}.js`, output));
}
const { name, version } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
await cp(new URL('LICENSE', root), new URL('LICENSE', output));
await writeFile(new URL('package.json', output), `${JSON.stringify({
  name, version, type: 'module',
  exports: { '.': './src/api/generic.js', './event-staffing': './src/api/eventStaffing.js' },
  dependencies: { highs: '1.15.3' },
}, null, 2)}\n`);
