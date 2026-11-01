/**
 * Cross-world readers parse a JSON <html> attribute; event objects are not
 * shared between extension worlds. One frozen snapshot per raw publication.
 */
export function createAttributeSnapshotReader(attribute, isValid) {
  let cachedDocument = null, cachedRaw = null, cachedValue = null;
  return (documentRef = typeof document === 'undefined' ? null : document) => {
    let raw;
    try { raw = documentRef?.documentElement?.getAttribute(attribute); } catch { return null; }
    if (documentRef === cachedDocument && raw === cachedRaw) return cachedValue;
    cachedDocument = documentRef;
    cachedRaw = raw;
    cachedValue = null;
    if (!raw) return null;
    let value;
    try { value = JSON.parse(raw); } catch { return null; }
    if (!isValid(value)) return null;
    cachedValue = Object.freeze(value);
    return cachedValue;
  };
}
