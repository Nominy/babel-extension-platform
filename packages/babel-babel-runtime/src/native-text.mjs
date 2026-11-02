/**
 * Babel delivers digit-only segment texts as JSON numbers (content `11` is the
 * text "11"); null/absent is no text.
 * @returns {value is import('./native-text.js').BabelNativeText}
 */
export function isNativeText(value) {
  return value == null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

/** The one reader for annotation content and pending text. @returns {string} */
export function nativeText(value) {
  return typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}
