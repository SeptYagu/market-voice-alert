import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';
import { archiveAuctionDay, mergeAuctionArchives, normalizeAuctionBatch } from '../server/auctionArchive.js';
import { createAppServer } from '../server/index.js';

const run = promisify(execFile);
const DAY = '2024-11-21';
const NOW = new Date('2024-11-21T08:00:00Z');
const CONFIG = {
  schemaVersion: 1, privateUseOnly: true,
  source: { id: 'synthetic-authorized-feed', authorizationRef: 'fixture-rights', privateArchivePermitted: true, privateAnalysisPermitted: true },
  codes: ['sz000001', 'sh600000']
};
const total = (volume, unit, time) => ({ kind: 'auction-total', final: true, volume, unit, time });
const batch = (records) => ({
  schemaVersion: 1, providerId: CONFIG.source.id, tradeDate: DAY, sourceTradingDate: DAY,
  format: 'final-auction-totals-v1', tradingDayConfirmed: true, previousTradingDate: '2024-11-20',
  capturedAt: '2024-11-21T07:10:00Z', records
});
const normalize = data => normalizeAuctionBatch(data, CONFIG, DAY, NOW);

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'private-auction-test-'));
  const inputDir = join(root, 'input'), archiveDir = join(root, 'archive');
  await mkdir(inputDir, { mode: 0o700 }); await mkdir(archiveDir, { mode: 0o700 });
  const configPath = join(root, 'config.json');
  const config = { ...CONFIG, inputDir, archiveDir };
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  const inputPath = join(inputDir, DAY + '.json'), outputPath = join(archiveDir, DAY + '.json');
  const put = (data) => writeFile(inputPath, JSON.stringify(data), { mode: 0o600 });
  return { root, inputDir, archiveDir, configPath, config, inputPath, outputPath, put,
    clean: () => rm(root, { recursive: true, force: true }) };
}

QUnit.module('Private licensed auction archive', () => {
  QUnit.test('source-reported units, exact auction phase and explicit zero remain distinct', (t) => {
    const result = normalize(batch([
      { code: 'sh600000', open: total(1234.5, 'lot', '09:25:02'), close: total(987, 'share', '15:00:00') },
      { code: 'sz000001', close: { kind: 'no-execution', final: true, volume: 0, unit: 'share' } }
    ]));
    const [sh, sz] = result.records;
    t.strictEqual(sh.open.volume, 1234.5, 'preserves the original lot precision, not an invented exact share count');
    t.strictEqual(sh.open.unit, 'lot');
    t.strictEqual(sh.open.time, '09:25:02');
    t.strictEqual(sh.open.precision, 'as-reported');
    t.strictEqual(sh.open.authorizationRef, 'fixture-rights');
    t.strictEqual(sh.close.volume, 987);
    t.strictEqual(sh.close.unit, 'share');
    t.deepEqual(sz.open, { status: 'missing' });
    t.strictEqual(sz.close.status, 'no-execution');
    t.strictEqual(sz.close.volume, 0);
    t.strictEqual(sz.close.time, null, 'does not fabricate an event time');
  });

  QUnit.test('no virtual matches, continuous trading minute references or unconfirmed totals', (t) => {
    for (const row of [
      { ...total(123, 'share', '09:25:00'), kind: 'minute-reference' },
      { ...total(123, 'lot', '09:25:00'), kind: 'virtual-match' },
      total(123, 'lot', '09:24:59'), total(123, 'lot', '09:30:00'),
      { ...total(123, 'lot', '09:25:00'), final: false },
      total(0, 'share', '09:25:00'), total(-1, 'lot', '09:25:00'),
      total(0.25, 'share', '09:25:00'), total(12, 'yuan', '09:25:00')
    ]) t.throws(() => normalize(batch([{ code: 'sh600000', open: row }])), /Invalid|Only final|window|Inconsistent|unsupported/);
    for (const time of ['14:57:00', '14:58:00', '14:59:59', '15:05:00']) {
      t.throws(() => normalize(batch([{ code: 'sh600000', close: total(123, 'lot', time) }])), /window/);
    }
  });

  QUnit.test('provider date, trade-day confirmation, source and completion are mandatory', (t) => {
    const original = batch([{ code: 'sh600000', open: total(123, 'share', '09:25:00') }]);
    for (const bad of [
      { tradeDate: '2024-11-20' }, { sourceTradingDate: '2024-11-20' }, { sourceTradingDate: null },
      { providerId: 'different' }, { format: 'minute-reference' }, { tradingDayConfirmed: false },
      { capturedAt: '2024-11-21T01:25:30Z' }, { previousTradingDate: DAY }, { capturedAt: '2024-11-21T08:00:01Z' }
    ]) t.throws(() => normalize({ ...original, ...bad }), /Snapshot identity/);
    t.throws(() => normalizeAuctionBatch(original, CONFIG, '2024-02-30', NOW), /valid exchange date/);
    t.throws(() => normalizeAuctionBatch(original, { ...CONFIG, privateUseOnly: false }, DAY, NOW), /verified source permission/);
    t.throws(() => normalizeAuctionBatch(original, { ...CONFIG, source: { ...CONFIG.source, privateArchivePermitted: false } }, DAY, NOW), /verified source permission/);
    t.throws(() => normalize(batch([{ code: 'hk00005' }])), /out-of-scope/);
    t.throws(() => normalize(batch([{ code: 'sh600000' }, { code: 'sh600000' }])), /Duplicate/);
    t.deepEqual(normalize(batch([])).records.map(r => [r.open.status, r.close.status]),
      [['missing', 'missing'], ['missing', 'missing']], 'not traded cannot be concluded from no rows');
  });

  QUnit.test('missing updates never erase confirmed results; disagreements require review', (t) => {
    const a = normalize(batch([{ code: 'sh600000', open: total(123, 'share', '09:25:00') }]));
    const b = normalize(batch([{ code: 'sh600000', close: total(456, 'lot', '15:00:01') }]));
    const merged = mergeAuctionArchives(a, b);
    t.strictEqual(merged.records[0].open.volume, 123);
    t.strictEqual(merged.records[0].close.volume, 456);
    t.deepEqual(mergeAuctionArchives(merged, a), merged);
    t.throws(() => mergeAuctionArchives(merged, normalize(batch([
      { code: 'sh600000', open: total(124, 'share', '09:25:00') }
    ]))), /Conflicting/);
  });

  QUnit.test('real owner-only CLI persists private dated files, is idempotent and refuses conflict', async (t) => {
    const f = await fixture();
    const cli = fileURLToPath(new URL('../scripts/auction-archive.mjs', import.meta.url));
    try {
      await f.put(batch([{ code: 'sh600000', open: total(123, 'share', '09:25:00') }]));
      const first = await run(process.execPath, [cli, f.configPath, DAY]);
      const summary = JSON.parse(first.stdout);
      t.deepEqual(summary, { day: DAY, changed: true, symbols: 2, reported: 1, 'no-execution': 0, missing: 3 });
      t.false(first.stdout.includes('sh600000'), 'logs contain counts, not the symbol list');
      t.strictEqual((await stat(f.outputPath)).mode & 0o777, 0o600);
      let prior = await readFile(f.outputPath, 'utf8');
      const next = await run(process.execPath, [cli, f.configPath, DAY]);
      t.false(JSON.parse(next.stdout).changed);
      t.strictEqual(await readFile(f.outputPath, 'utf8'), prior);
      await f.put(batch([{ code: 'sh600000', close: total(456, 'lot', '15:00:00') }]));
      const filled = await archiveAuctionDay(f.configPath, DAY, NOW);
      t.strictEqual(filled.reported, 2);
      prior = await readFile(f.outputPath, 'utf8');
      await f.put(batch([{ code: 'sh600000', open: total(500, 'share', '09:25:00') }]));
      await t.rejects(archiveAuctionDay(f.configPath, DAY, NOW), /Conflicting/);
      t.strictEqual(await readFile(f.outputPath, 'utf8'), prior);
      const bad = { ...f.config, source: { ...f.config.source, privateArchivePermitted: false } };
      await writeFile(f.configPath, JSON.stringify(bad), { mode: 0o600 });
      await t.rejects(archiveAuctionDay(f.configPath, DAY, NOW), /verified source permission/);
      t.strictEqual(await readFile(f.outputPath, 'utf8'), prior);
    } finally { await f.clean(); }
  });

  QUnit.test('insecure files, links, shared/cache paths and a competing writer are rejected', async (t) => {
    const f = await fixture();
    try {
      await f.put(batch([{ code: 'sh600000', open: total(123, 'share', '09:25:00') }]));
      await chmod(f.inputPath, 0o644);
      await t.rejects(archiveAuctionDay(f.configPath, DAY, NOW), /owner-only/);
      await chmod(f.inputPath, 0o600);
      await symlink(join(f.root, 'does-not-exist'), f.outputPath);
      await t.rejects(archiveAuctionDay(f.configPath, DAY, NOW), /not links/);
      await rm(f.outputPath);
      const lock = join(f.archiveDir, '.' + DAY + '.lock');
      await writeFile(lock, '', { mode: 0o600 });
      await t.rejects(archiveAuctionDay(f.configPath, DAY, NOW), /EEXIST/);
      await rm(lock);
      await t.rejects(stat(f.outputPath), /ENOENT/);
      const conflict = { ...f.config, archiveDir: f.inputDir };
      await writeFile(f.configPath, JSON.stringify(conflict), { mode: 0o600 });
      await t.rejects(archiveAuctionDay(f.configPath, DAY, NOW), /Separate private/);
    } finally { await f.clean(); }
  });

  QUnit.test('production HTTP app does not expose archive or collection entry points', async (t) => {
    const f = await fixture();
    const server = createAppServer();
    try {
      await f.put(batch([{ code: 'sh600000', open: total(123, 'share', '09:25:00') }]));
      await archiveAuctionDay(f.configPath, DAY, NOW);
      await new Promise(done => server.listen(0, '127.0.0.1', done));
      const port = server.address().port;
      for (const path of ['/api/cache/auction?code=sh600000', '/api/auction', '/auction/' + DAY + '.json']) {
        const status = await new Promise((resolve, reject) => {
          const req = request({ host: '127.0.0.1', port, path, method: 'GET' }, res => {
            res.resume(); res.on('end', () => resolve(res.statusCode));
          });
          req.on('error', reject); req.end();
        });
        t.strictEqual(status, 404, path + ' is not an archive endpoint');
      }
    } finally {
      await new Promise(done => server.close(done));
      await f.clean();
    }
  });
});
