/**
 * @param {Map<string, string>} [values] Backing store.
 * @returns {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>} In-memory storage.
 */
export function fakeStorage(values = new Map()) {
  return {
    getItem: key => values.get(key) ?? null,
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); },
  };
}
