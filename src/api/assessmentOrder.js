// Claims can advance the job attempt without changing assessment revision.
export function isOlder(previous, next) {
  if (!previous || !next || previous.id !== next.id) return false;
  if (previous.revision !== next.revision) return previous.revision > next.revision;
  if (!previous.sync || !next.sync || previous.sync[1] !== next.sync[1]) return false;
  const [, , status, attempt] = previous.sync;
  return attempt > next.sync[3] ||
    (attempt === next.sync[3] && status === "running" && next.sync[2] === "queued");
}
