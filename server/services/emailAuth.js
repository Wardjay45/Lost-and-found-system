import { createHmac, randomInt, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { googleSession } from './authSession.js';

const fail = (status, message, retryAfter) => { throw Object.assign(new Error(message), { status, retryAfter }); };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalidCode = () => fail(400, 'This code is incorrect, expired, or already used. Request a new code if needed.');

export function createEmailAuthService({ client, sendEmail, jwtSecret, codeSecret = jwtSecret }) {
  const check = result => { if (result.error) throw new Error('Email authentication storage unavailable.'); return result.data; };
  const digest = (id, purpose, code) => createHmac('sha256', codeSecret).update(`email-auth:${id}:${purpose}:${code}`).digest('hex');
  const configured = () => { if (!client || !jwtSecret || !codeSecret || !sendEmail) fail(503, 'Email verification is not configured. Please contact the administrator.'); };
  const response = record => ({ verificationRequired: true, challenge_id: record.challenge_id,
    expires_at: record.expires_at, resend_at: record.resend_at });
  async function issue(email, purpose, registration = null, userId = null) {
    configured();
    const id = randomUUID(), code = String(randomInt(0, 1000000)).padStart(6, '0');
    const record = check(await client.rpc('request_auth_email_code', { p_id: id, p_email: email, p_purpose: purpose,
      p_code_hash: digest(id, purpose, code), p_registration: registration, p_user_id: userId }));
    if (record?.error === 'rate_limited') fail(429, 'Please wait before requesting another code.', Number(record.retry_after));
    if (record?.challenge_id !== id) throw new Error('Email challenge was not saved.');
    try {
      // Unknown/ineligible reset accounts have the same public response but no email.
      if (purpose === 'registration' || userId) await sendEmail({ email, purpose, code });
      check(await client.from('auth_email_codes').update({ delivered: true }).eq('id', id));
    } catch {
      await client.from('auth_email_codes').update({ consumed_at: new Date().toISOString(), registration: null }).eq('id', id);
      fail(503, 'Unable to send the email code. Please wait a minute and try again.');
    }
    return { ...response(record), email };
  }
  const beginRegistration = registration => issue(registration.email, 'registration', registration);
  async function requestPasswordReset(fields) {
    configured();
    const email = typeof fields?.email === 'string' ? fields.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) fail(400, 'Enter a valid email address.');
    const account = check(await client.from('users').select('id,role,status').eq('email', email).maybeSingle());
    const result = await issue(email, 'password_reset', null, account?.role === 'student' && account.status === 'active' ? account.id : null);
    return { ...result, message: 'If an active campus account uses this email, a reset code has been sent. Check your inbox and spam folder.' };
  }
  async function resend(fields) {
    configured();
    if (!uuid.test(fields?.challenge_id || '')) invalidCode();
    const previous = check(await client.from('auth_email_codes').select('*').eq('id', fields.challenge_id).maybeSingle());
    if (!previous || previous.consumed_at || previous.purpose === 'registration' && !previous.registration) invalidCode();
    if (previous.purpose === 'password_reset') return requestPasswordReset({ email: previous.email });
    return issue(previous.email, previous.purpose, previous.registration, previous.user_id);
  }
  async function consume(fields, purpose) {
    configured();
    if (typeof fields?.challenge_id !== 'string' || !uuid.test(fields.challenge_id) || typeof fields?.code !== 'string' || !/^\d{6}$/.test(fields.code)) invalidCode();
    let passwordHash = null;
    if (purpose === 'password_reset') {
      if (typeof fields.password !== 'string' || fields.password.length < 6 || Buffer.byteLength(fields.password, 'utf8') > 72) fail(400, 'Password must contain at least 6 characters and at most 72 bytes.');
      passwordHash = await bcrypt.hash(fields.password, 10);
    }
    const result = check(await client.rpc('consume_auth_email_code', { p_id: fields.challenge_id, p_purpose: purpose,
      p_code_hash: digest(fields.challenge_id, purpose, fields.code), p_password_hash: passwordHash }));
    if (result?.error === 'account_exists') fail(409, 'An account already exists. Please sign in or recover your password.');
    if (!result?.user) invalidCode();
    return purpose === 'registration' ? googleSession({ ...result.user, google_subject: result.google_subject }, jwtSecret)
      : { success: true, message: 'Your app password has been reset. Sign in with your new password.' };
  }
  return { beginRegistration, requestPasswordReset, resend,
    verifyRegistration: fields => consume(fields, 'registration'), resetPassword: fields => consume(fields, 'password_reset') };
}
