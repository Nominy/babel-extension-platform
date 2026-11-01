import { createAttributeSnapshotReader } from './attribute-snapshot.mjs';

export const L0_TIMING_STATUS_VERSION = 1;
/** Gold Drafting publishes its installed version on <html> as soon as its page script boots. */
export const GOLD_DRAFTING_VERSION_ATTRIBUTE = 'data-babel-gold-drafting-version';
/** Current word-timestamp availability for the active task, as JSON on <html>. */
export const L0_TIMING_STATUS_ATTRIBUTE = 'data-babel-gold-l0-timing';
export const L0_TIMING_UPDATE_MESSAGE = 'babel-gold-drafting:l0-timing-update';
/** Page request asking Gold to repost an already completed playback timing update. */
export const L0_TIMING_REPLAY_REQUEST = 'babel-gold-drafting:l0-timing-replay-request';

const STATUSES = ['preparing', 'queued', 'running', 'retrying', 'available', 'unavailable'];
const MODES = ['local', 'advanced', 'simple'];

function finiteCount(value) {
  return value === undefined || typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function isL0TimingStatusProgress(value) {
  return !!value && typeof value === 'object' && typeof value.phase === 'string' && value.phase.length > 0 &&
    value.phase.length <= 64 && finiteCount(value.completed) && finiteCount(value.total) &&
    (value.completed === undefined || value.total === undefined || value.completed <= value.total) &&
    ['lane', 'model', 'unit'].every(key => value[key] === undefined || typeof value[key] === 'string' && value[key].length <= 128);
}

export function isL0TimingStatus(value) {
  return !!value && typeof value === 'object' && value.version === L0_TIMING_STATUS_VERSION &&
    Number.isSafeInteger(value.revision) && value.revision >= 0 &&
    typeof value.reviewActionId === 'string' && value.reviewActionId.length > 0 &&
    typeof value.taskId === 'string' && value.taskId.length > 0 &&
    STATUSES.includes(value.status) && MODES.includes(value.mode) &&
    Number.isFinite(value.updatedAt) &&
    (value.position === undefined || Number.isSafeInteger(value.position) && value.position >= 0) &&
    (value.position === undefined || value.status === 'queued') &&
    (value.progress === undefined || value.status === 'running' && isL0TimingStatusProgress(value.progress)) &&
    (value.error === undefined || value.status === 'unavailable' && typeof value.error === 'string' &&
      value.error.length > 0 && value.error.length <= 2000);
}

export const readL0TimingStatus = createAttributeSnapshotReader(L0_TIMING_STATUS_ATTRIBUTE, isL0TimingStatus);

export function readGoldDraftingVersion(documentRef = typeof document === 'undefined' ? null : document) {
  let raw;
  try { raw = documentRef?.documentElement?.getAttribute(GOLD_DRAFTING_VERSION_ATTRIBUTE); } catch { return null; }
  return typeof raw === 'string' && /^\d+(\.\d+){0,3}$/.test(raw) ? raw : null;
}
