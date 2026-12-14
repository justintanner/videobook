const SENSITIVE_ENV_KEY = /(?:^|_)(?:api_key|access_key_id|secret_access_key|token|secret|password|authorization|credential)(?:_|$)/i;
const SENSITIVE_FIELD = /((?:api[_-]?key|secret[_-]?access[_-]?key|access[_-]?key(?:[_-]?id)?|access[_-]?token|refresh[_-]?token|token|secret|password|authorization|credential)\s*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|Bearer\s+[^\s,;}\]]+|[^\s,;}\]]+)/gi;
const SENSITIVE_QUERY = /([?&](?:api[_-]?key|key|token|access[_-]?token|refresh[_-]?token|signature|sig|credential|x-amz-credential|x-amz-signature|x-goog-signature)=)[^&\s"'<>]*/gi;

function redactEnvironmentSecrets(message: string): string {
  let safe = message;
  for (const [key, value] of Object.entries(process.env)) {
    if (!value || value.length < 8 || !SENSITIVE_ENV_KEY.test(key)) continue;
    safe = safe.replaceAll(value, "[redacted]");
  }
  return safe;
}

export function sanitizeProviderFailureMessage(message: string): string {
  const safe = redactEnvironmentSecrets(
    message
      .replace(SENSITIVE_FIELD, "$1[redacted]")
      .replace(SENSITIVE_QUERY, "$1[redacted]"),
  )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted]")
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return safe.length > 800 ? `${safe.slice(0, 799)}…` : safe;
}
