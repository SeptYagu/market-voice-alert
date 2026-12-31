// Private, operator-invoked archive. This module is not imported by the HTTP server.
// It never fetches a public endpoint or infers an auction total from a minute bar.
import { randomUUID } from 'node:crypto';
import { lstat, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getBeijingDate } from '../src/js/time.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const STOCK = /^(?:sh(?:600|601|603|605|688|689)\d{3}|sz(?:000|001|002|003|300|301|302)\d{3}|bj(?:43|83|87|88|92)\d{4})$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
const PHASES = ['open', 'close'];
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const MAX_CONFIG_BYTES = 256 * 1024;

function isDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const dt = new Date(day + 'T00:00:00Z');
  return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === day;
}

function requireDay(day) {
  if (!isDay(day)) throw new Error('Expected a valid exchange date (YYYY-MM-DD).');
  return day;
}

function isIsoInstant(value) {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    isDay(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}

function ensureVolume(value, unit) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 ||
      !['share', 'lot'].includes(unit)) throw new Error('Invalid reported auction volume or unit.');
  if (unit === 'share' ? !Number.isSafeInteger(value)
    : !Number.isSafeInteger(Math.round(value * 100)) || Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) {
    throw new Error('Reported volume precision is unsupported.');
  }
}

function normalizePhase(value, phase, capturedAt, provider) {
  if ((value === null || value === undefined)) return { status: 'missing' };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid phase record.');
  // Only a provider's final, explicitly classified auction total is admissible.
  // A timestamp or a positive volume in a minute/snapshot alone is not evidence.
  const { kind, volume, unit } = value;
  if (!['auction-total', 'no-execution'].includes(kind) || value.final !== true) {
    throw new Error('Only final auction totals or explicitly confirmed no-execution are accepted; not minute references or virtual matches.');
  }
  ensureVolume(volume, unit);
  if (kind === 'auction-total' ? volume <= 0 : volume !== 0) throw new Error('Inconsistent auction result.');
  const time = value.time ?? null;
  if (time !== null && (typeof time !== 'string' || !(phase === 'open'
    ? /^09:25:[0-5]\d$/.test(time) : /^15:00:[0-5]\d$/.test(time)))) {
    throw new Error('Time is outside the final auction publication window.');
  }
  return {
    status: kind === 'auction-total' ? 'reported' : 'no-execution',
    volume, unit, time, precision: 'as-reported', providerId: provider.id,
    authorizationRef: provider.authorizationRef, privateAnalysisPermitted: provider.privateAnalysisPermitted === true, capturedAt
  };
}

function validateConfig(config) {
  if (!config || config.schemaVersion !== 1 || config.privateUseOnly !== true ||
      config.source?.privateArchivePermitted !== true ||
      typeof config.source?.id !== 'string' || !ID.test(config.source.id) ||
      typeof config.source.authorizationRef !== 'string' || !ID.test(config.source.authorizationRef)) {
    throw new Error('Private archival requires a verified source permission reference and explicit operator configuration.');
  }
  if (!Array.isArray(config.codes) || !config.codes.length ||
      config.codes.some(code => typeof code !== 'string' || !STOCK.test(code)) ||
      new Set(config.codes).size !== config.codes.length) throw new Error('Specify distinct mainland A-stock codes.');
  return { ...config, codes: [...config.codes].sort() };
}

export function normalizeAuctionBatch(batch, configInput, requestedDay, now = new Date()) {
  const config = validateConfig(configInput);
  const day = requireDay(requestedDay);
  if (!batch || batch.schemaVersion !== 1 || batch.providerId !== config.source.id ||
      batch.tradeDate !== day || batch.sourceTradingDate !== day ||
      !isDay(batch.previousTradingDate) || batch.previousTradingDate >= day ||
      batch.format !== 'final-auction-totals-v1' || batch.tradingDayConfirmed !== true ||
      !isIsoInstant(batch.capturedAt) || Date.parse(batch.capturedAt) > now.getTime() ||
      Date.parse(batch.capturedAt) < Date.parse(day + 'T09:26:00+08:00') ||
      !Array.isArray(batch.records)) {
    throw new Error('Snapshot identity, exchange date, completion, format or capture time is invalid.');
  }
  const allowed = new Set(config.codes);
  const byCode = new Map();
  for (const item of batch.records) {
    if (!item || !allowed.has(item.code) || byCode.has(item.code)) {
      throw new Error('Duplicate or out-of-scope symbol in licensed input.');
    }
    const record = { code: item.code };
    for (const phase of PHASES) {
      if (phase === 'close' && item[phase] !== null && item[phase] !== undefined && Date.parse(batch.capturedAt) < Date.parse(day + 'T15:01:00+08:00')) {
        throw new Error('Close auction is not complete at the source capture time.');
      }
      record[phase] = normalizePhase(item[phase], phase, batch.capturedAt, config.source);
    }
    byCode.set(item.code, record);
  }
  return { schemaVersion: 1, kind: 'final-auction-archive-v1', privateUseOnly: true, tradeDate: day,
    previousTradingDate: batch.previousTradingDate, records: config.codes.map(code =>
    byCode.get(code) || { code, open: { status: 'missing' }, close: { status: 'missing' } })
  };
}

function validateStoredPhase(value, phase, day) {
  if (value?.status === 'missing') {
    if (Object.keys(value).length !== 1) throw new Error('Invalid stored missing result.');
    return;
  }
  if (!['reported', 'no-execution'].includes(value?.status) ||
      value.precision !== 'as-reported' || typeof value.providerId !== 'string' ||
      !ID.test(value.providerId) || typeof value.authorizationRef !== 'string' ||
      !ID.test(value.authorizationRef) || !isIsoInstant(value.capturedAt) ||
      typeof value.privateAnalysisPermitted !== 'boolean' ||
      Date.parse(value.capturedAt) < Date.parse(day + (phase === 'open' ? 'T09:26:00+08:00' : 'T15:01:00+08:00'))) {
    throw new Error('Invalid stored auction provenance; left untouched.');
  }
  normalizePhase({
    kind: value.status === 'reported' ? 'auction-total' : 'no-execution',
    final: true, volume: value.volume, unit: value.unit, time: value.time
  }, phase, value.capturedAt, { id: value.providerId, authorizationRef: value.authorizationRef, privateAnalysisPermitted: value.privateAnalysisPermitted });
}

function sameResult(a, b) {
  return a.status === b.status && a.volume === b.volume && a.unit === b.unit &&
    a.time === b.time && a.providerId === b.providerId;
}

export function mergeAuctionArchives(existing, next) {
  if (!existing) return next;
  if (existing.schemaVersion !== 1 || existing.kind !== 'final-auction-archive-v1' || existing.privateUseOnly !== true ||
      existing.tradeDate !== next.tradeDate || existing.previousTradingDate !== next.previousTradingDate || !Array.isArray(existing.records)) {
    throw new Error('Unexpected existing private archive; left untouched.');
  }
  const records = new Map();
  for (const item of existing.records) {
    if (!item || !STOCK.test(item.code || '') || records.has(item.code) ||
        PHASES.some(phase => !['reported', 'no-execution', 'missing'].includes(item[phase]?.status))) {
      throw new Error('Invalid stored record; left untouched.');
    }
    for (const phase of PHASES) validateStoredPhase(item[phase], phase, existing.tradeDate);
    records.set(item.code, item);
  }
  for (const incoming of next.records) {
    const old = records.get(incoming.code);
    if (!old) { records.set(incoming.code, incoming); continue; }
    const merged = { code: old.code };
    for (const phase of PHASES) {
      const previous = old[phase], current = incoming[phase];
      if (previous.status === 'missing') merged[phase] = current;
      else if (current.status === 'missing' || sameResult(previous, current)) merged[phase] = previous;
      else throw new Error('Conflicting confirmed auction result; previous archive preserved for review.');
    }
    records.set(incoming.code, merged);
  }
  return { schemaVersion: 1, kind: next.kind, privateUseOnly: true, tradeDate: next.tradeDate,
    previousTradingDate: next.previousTradingDate, records: [...records.values()].sort((a, b) => a.code.localeCompare(b.code)) };
}

function isWithin(path, parent) {
  const sub = relative(parent, path);
  return sub === '' || (!isAbsolute(sub) && sub !== '..' && !sub.startsWith('..' + '/'));
}

async function privatePath(path, expectedType) {
  if (typeof process.getuid !== 'function') throw new Error('This archival CLI requires a POSIX private directory.');
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Private paths must be absolute.');
  const resolved = resolve(path);
  const info = await lstat(resolved);
  if (info.isSymbolicLink() || info.uid !== process.getuid() ||
      (info.mode & 0o077) !== 0 || (expectedType === 'dir' ? !info.isDirectory() : !info.isFile())) {
    throw new Error('Private paths must be actual owner-only POSIX directories or files, not links.');
  }
  const actual = await realpath(resolved);
  if (actual !== resolved) throw new Error('A private path must not traverse a symbolic link.');
  return { path: actual, size: info.size };
}

async function readPrivateJson(path, limit = MAX_JSON_BYTES) {
  const info = await privatePath(path, 'file');
  if (info.size > limit) throw new Error('Private JSON input exceeds the size limit.');
  return JSON.parse(await readFile(info.path, 'utf8'));
}

export async function archiveAuctionDay(configPath, dayInput, now = new Date()) {
  const day = requireDay(dayInput || getBeijingDate(now));
  const { path: configFile } = await privatePath(configPath, 'file');
  const config = validateConfig(await readPrivateJson(configFile, MAX_CONFIG_BYTES));
  const [{ path: input }, { path: archive }] = await Promise.all([
    privatePath(config.inputDir, 'dir'), privatePath(config.archiveDir, 'dir')
  ]);
  const forbidden = [resolve(REPO_ROOT)];
  if (process.env.MARKET_VOICE_CACHE_ROOT) forbidden.push(resolve(process.env.MARKET_VOICE_CACHE_ROOT));
  if ([configFile, input, archive].some(path => forbidden.some(root => isWithin(path, root))) ||
      isWithin(archive, input) || isWithin(input, archive) ||
      isWithin(configFile, input) || isWithin(configFile, archive)) {
    throw new Error('Separate private configuration, input and archive paths outside the repository and shared cache are required.');
  }
  const batch = await readPrivateJson(join(input, day + '.json'));
  const next = normalizeAuctionBatch(batch, config, day, now);
  // One process at a time per day. Crash leaves a lock for explicit operator review;
  // never guess that a competing archive writer is dead.
  const target = join(archive, day + '.json');
  const lockPath = join(archive, '.' + day + '.lock');
  const lock = await open(lockPath, 'wx', 0o600);
  let tempPath;
  try {
    let existing = null;
    try { existing = await readPrivateJson(target); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
    const merged = mergeAuctionArchives(existing, next);
    const changed = existing === null || JSON.stringify(merged) !== JSON.stringify(existing);
    if (changed) {
      const bytes = JSON.stringify(merged, null, 2) + '\n';
      if (Buffer.byteLength(bytes) > MAX_JSON_BYTES) throw new Error('Private archive would exceed the size limit.');
      tempPath = join(archive, '.' + basename(target) + '.' + randomUUID() + '.tmp');
      const tmp = await open(tempPath, 'wx', 0o600);
      try { await tmp.writeFile(bytes, 'utf8'); await tmp.sync(); }
      finally { await tmp.close(); }
      await rename(tempPath, target);
    }
    const counts = { reported: 0, 'no-execution': 0, missing: 0 };
    for (const record of merged.records) for (const phase of PHASES) counts[record[phase].status]++;
    return { day, changed, symbols: merged.records.length, ...counts };
  } finally {
    if (tempPath) await rm(tempPath, { force: true });
    await lock.close();
    await rm(lockPath, { force: true });
  }
}
