export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function field(value, label, { min = 1, max, trim = true } = {}) {
  if (
    typeof value !== "string" ||
    (min > 0 && !value.trim()) ||
    value.length > max
  ) {
    throw new HttpError(400, `${label}必须为 ${min}–${max} 字。`);
  }
  const result = trim ? value.trim() : value;
  if (result.length < min)
    throw new HttpError(400, `${label}至少需要 ${min} 字。`);
  return result;
}
