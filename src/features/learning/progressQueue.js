export function createProgressQueue(write) {
  const pending = new Map();
  let disposed = false;
  return {
    save(version, point) {
      const result = (pending.get(version) || Promise.resolve())
        .catch(() => {})
        .then(() => {
          if (!disposed) return write(version, point);
        });
      pending.set(version, result);
      result
        .finally(() => {
          if (pending.get(version) === result) pending.delete(version);
        })
        .catch(() => {});
      return result;
    },
    dispose() {
      disposed = true;
    },
  };
}
