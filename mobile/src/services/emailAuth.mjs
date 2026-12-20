export const emailAuthEndpoints = { verify: 'email/verify', resend: 'email/resend', forgot: 'password/forgot', reset: 'password/reset' };
export function isEmailChallenge(result) {
  return result?.verificationRequired === true && /^[0-9a-f-]{36}$/i.test(result.challenge_id || '') &&
    typeof result.email === 'string' && Number.isFinite(Date.parse(result.expires_at)) && Number.isFinite(Date.parse(result.resend_at));
}
export async function requestEmailAuth(apiUrl, action, body, fetcher = fetch) {
  const endpoint = emailAuthEndpoints[action];
  if (!endpoint) return { error: 'This account action is unavailable.' };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetcher(`${apiUrl.replace(/\/+$/, '')}/auth/${endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal,
    });
    const result = await response.json();
    if (!response.ok) return { error: result.error || 'Unable to complete this request. Please try again.',
      ...(Number(result.retry_after) > 0 ? { retry_after: Number(result.retry_after) } : {}) };
    const valid = action === 'verify' ? Boolean(result.token && result.user?.id)
      : action === 'reset' ? result.success === true : isEmailChallenge(result);
    return valid ? result : { error: 'The server did not confirm this request. Please try again.' };
  } catch {
    return { error: 'Unable to reach the school server. Check your connection and try again.' };
  } finally { clearTimeout(timeout); }
}
export function validateResetPassword(password, confirmation) {
  if (typeof password !== 'string' || password.length < 6) return 'Use at least 6 characters for your new password.';
  // bcrypt stores a maximum of 72 UTF-8 bytes; also enforced on the server.
  const bytes = [...password].reduce((size, character) => {
    const point = character.codePointAt(0);
    return size + (point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4);
  }, 0);
  if (bytes > 72) return 'Your password is too long. Use at most 72 bytes.';
  if (password !== confirmation) return 'Your passwords do not match.';
  return null;
}
