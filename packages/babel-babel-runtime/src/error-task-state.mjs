export const ERROR_TASK_CHANGE_EVENT = 'babel-helper:error-task-change';
export const ERROR_TASK_CANCEL_EVENT = 'babel-gold:error-task-cancel';
export const ERROR_TASK_STATE_EVENT = 'babel-gold:error-task-state';
export const ERROR_TASK_STATE_ATTRIBUTE = 'data-babel-error-task-state';
export const ERROR_TASK_NATIVE_REQUEST = 'babel-gold:error-task-native-request';
export const ERROR_TASK_NATIVE_RESPONSE = 'babel-gold:error-task-native-response';
const cache = new WeakMap();

export function sameErrorTaskIdentity(left, right) {
  return !!left && !!right && ['reviewActionId', 'diffId', 'annotationId', 'trackId'].every(key =>
    typeof left[key] === 'string' && left[key].length > 0 && left[key] === right[key]);
}

export function validErrorDiffAlignment(value) {
  const window = value?.textWindow;
  return !!value && !!window && ['humanStart', 'humanEnd', 'machineStart', 'machineEnd'].every(key =>
    Number.isSafeInteger(window[key]) && window[key] >= 0) &&
    window.humanStart <= window.humanEnd && window.machineStart <= window.machineEnd &&
    (value.boundaryNote === undefined || value.boundaryNote === 'overlapping-asr-words' || value.boundaryNote === 'segment-only') &&
    typeof value.asrText === 'string' && value.asrText.trim().length > 0 && value.asrText.length <= 16_000 &&
    ['diffStartSeconds', 'diffEndSeconds', 'contextStartSeconds', 'contextEndSeconds'].every(key =>
      Number.isFinite(value[key])) && value.contextStartSeconds >= 0 &&
    value.contextStartSeconds <= value.diffStartSeconds && value.diffStartSeconds <= value.diffEndSeconds &&
    value.diffEndSeconds <= value.contextEndSeconds && value.contextEndSeconds > value.contextStartSeconds &&
    value.contextEndSeconds - value.contextStartSeconds <= 10.001;
}

/** One stable snapshot per publication, suitable for React.useSyncExternalStore. */
export function readErrorTaskState(documentRef = document) {
  const raw = documentRef.documentElement?.getAttribute(ERROR_TASK_STATE_ATTRIBUTE) || '';
  const previous = cache.get(documentRef);
  if (previous?.raw === raw) return previous.value;
  let value = null;
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed?.version === 1 && sameErrorTaskIdentity(parsed.identity, parsed.identity) &&
        typeof parsed.phase === 'string' && typeof parsed.message === 'string' &&
        (!parsed.alignment || validErrorDiffAlignment(parsed.alignment))) value = parsed;
  } catch { /* A malformed page publication never authorizes an audio operation. */ }
  cache.set(documentRef, { raw, value });
  return value;
}

export function subscribeErrorTaskState(listener, documentRef = document) {
  documentRef.addEventListener(ERROR_TASK_STATE_EVENT, listener);
  return () => documentRef.removeEventListener(ERROR_TASK_STATE_EVENT, listener);
}
