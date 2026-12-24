import { getMarketSession, getVoiceEligibleCodes, hkStockStrategy, normalizeSmartSchedule } from '../marketSession.js';
import { isFutureCode } from '../futures/instrument.js';
import { getFuturesSession } from '../futures/session.js';
import { getBeijingDate } from '../time.js';
import { inferAssetType, ASSET_TYPES } from '../parser.js';

export function decideVoiceSchedule({ codes, settings, now, tradingDates = [], previous = null }) {
  const list = [...codes];
  const cfg = normalizeSmartSchedule(settings.smartSchedule);
  const session = getMarketSession(now, tradingDates);
  const date = getBeijingDate(now);
  const eligibleCodes = getVoiceEligibleCodes(list, cfg, now, tradingDates);
  const futures = list.filter(isFutureCode);
  const hasExtendedHoursAssets = list.some((c) => inferAssetType(c) !== ASSET_TYPES.STOCK_CN);
  let enabled = settings.enabled;
  if (cfg.enabled && !enabled && cfg.autoStartAuction && session === 'opening-auction' &&
      settings.manualDisabledDate !== date) enabled = true;
  const allowed = eligibleCodes.length > 0;
  const futureBreak = futures.some(code => getFuturesSession(code, now, tradingDates).sessionStatus === 'break');
  // A mainland lunch does not imply that the subscribed HK market will reopen.
  const lunch = !allowed && cfg.enabled && ((futureBreak && session === 'lunch') || list.some(code => {
    const type = inferAssetType(code);
    return type === ASSET_TYPES.STOCK_CN ? session === 'lunch'
      : type === ASSET_TYPES.STOCK_HK && hkStockStrategy.getSession(now) === 'lunch';
  }));
  const pauseReason = allowed || !cfg.enabled ? null : lunch || futureBreak ? 'break' : 'closed';
  let transitionNotice = null;
  const priorSubscriptionStillPresent = previous?.eligibleCodes?.some(code => list.includes(code));
  if (enabled && previous?.timerShouldRun && priorSubscriptionStillPresent && !allowed && cfg.enabled) {
    if (pauseReason === 'break') transitionNotice = lunch ? '中午休市' : '休市';
    else if (cfg.autoStopAfterClose) transitionNotice = '已收盘';
  }
  // Stock-only automatic close remains a persisted off switch. Extended-hours assets
  // (futures, HK, US) retain the user's armed preference across market gaps.
  if (cfg.enabled && enabled && !hasExtendedHoursAssets && session === 'after-close' && cfg.autoStopAfterClose) enabled = false;
  // Every pause notice (lunch / futures gap / close) is followed by one last round of
  // what was being announced. This tick's `eligibleCodes` is empty by definition — that
  // is exactly why the notice fires — so the previous decision is the only source, and
  // codes unsubscribed in the meantime must not be announced.
  const finalCodes = transitionNotice
    ? (previous?.eligibleCodes || []).filter(code => list.includes(code))
    : [];
  return { enabled, eligibleCodes, timerShouldRun: !!enabled && allowed,
    pauseReason, transitionNotice, session, date, finalCodes };
}
