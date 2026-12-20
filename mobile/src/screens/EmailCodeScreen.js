import React, { useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';
import AuthFormLayout from '../components/AuthFormLayout';
import { AuthField, AuthButton, AuthNotice } from '../components/AuthFields';
import { useAuth } from '../context/AuthContext';
import { useAccessibility } from '../context/AccessibilityContext';
import { initApiUrl } from '../config/api';
import { isEmailChallenge, requestEmailAuth, validateResetPassword } from '../services/emailAuth.mjs';

export default function EmailCodeScreen({ navigation, route, reset = false }) {
  const [challenge, setChallenge] = useState(route?.params?.challenge), [code, setCode] = useState('');
  const [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [done, setDone] = useState(false);
  const [now, setNow] = useState(Date.now()), [retryAt, setRetryAt] = useState(0);
  const pending = useRef(false), form = useRef(null);
  const { verifyEmail } = useAuth();
  const { speak, themeColors: colors, scaledFontSize } = useAccessibility();
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const valid = isEmailChallenge(challenge);
  const cooldown = valid ? Math.max(0, Math.ceil((Math.max(Date.parse(challenge.resend_at), retryAt) - now) / 1000)) : 0;
  const expired = valid && Date.parse(challenge.expires_at) <= now;
  const run = async resend => {
    if (pending.current || !valid || done || resend && cooldown > 0) return;
    const validation = !resend && (!/^\d{6}$/.test(code) ? 'Enter the six-digit code from your email.' : reset ? validateResetPassword(password, confirmation) : null);
    if (validation) { setError(validation); speak(validation); return; }
    pending.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const fields = { challenge_id: challenge.challenge_id, code, ...(reset ? { password } : {}) };
      const result = resend ? await requestEmailAuth(await initApiUrl(), 'resend', { challenge_id: challenge.challenge_id })
        : reset ? await requestEmailAuth(await initApiUrl(), 'reset', fields) : await verifyEmail(fields);
      if (result.error) {
        setError(result.error); speak(result.error);
        if (result.retry_after) setRetryAt(Date.now() + result.retry_after * 1000);
      } else if (resend) {
        setChallenge(result); setCode(''); setNow(Date.now()); setRetryAt(0);
        const message = reset ? result.message : 'A new code was sent. Use the most recent email.';
        setNotice(message); speak(message);
      } else {
        setCode(''); setPassword(''); setConfirmation('');
        if (reset) { setDone(true); speak('Password reset successful. Sign in with your new password.'); }
        else speak('Email verified. Welcome to Lost and Found.');
      }
    } catch { setError('Unable to connect. Please try again.'); }
    finally { pending.current = false; setBusy(false); }
  };
  const back = () => navigation.reset({ index: 0, routes: [{ name: 'Login' }] });
  return <AuthFormLayout title={done ? 'Password updated' : reset ? 'Choose a new password' : 'Verify your email'}
    subtitle={done ? 'Your app password was changed and previous sessions were signed out.' : reset ? 'Enter the email code and your new app password.' : 'Enter the six-digit code sent to your school email to finish registration.'}
    step={reset ? 'PASSWORD RECOVERY · STEP 2 OF 2' : 'FINISH REGISTRATION'} busy={busy} onBack={back} formRef={form}>
    {done ? <AuthButton label="Return to sign in" onPress={back} /> : !valid ? <>
      <AuthNotice error message="This verification request is unavailable. Start again from sign in." /><AuthButton label="Return to sign in" onPress={back} />
    </> : <>
      <Text selectable style={{ color: colors.accent, fontSize: scaledFontSize(15), fontWeight: '700' }}>{challenge.email}</Text>
      {reset && <AuthNotice message={challenge.message || 'If an active campus account uses this email, a code has been sent. Check your inbox and spam folder.'} />}
      <AuthField label="Verification code" formRef={form} code value={code} onChangeText={value => setCode(value.replace(/\D/g, '').slice(0, 6))} editable={!busy}
        keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6} placeholder="000000" />
      {reset && <>
        <AuthField label="New password" formRef={form} password value={password} onChangeText={setPassword} editable={!busy} autoCapitalize="none" autoCorrect={false} autoComplete="new-password" placeholder="At least 6 characters" />
        <AuthField label="Confirm new password" formRef={form} password value={confirmation} onChangeText={setConfirmation} editable={!busy} autoCapitalize="none" autoCorrect={false} autoComplete="new-password" placeholder="Enter your new password again" />
      </>}
      <AuthNotice error={expired} message={expired ? 'This code has expired. Request a new code below.' : 'Your code expires 10 minutes after it is sent. Use the most recent code.'} />
      <AuthNotice message={error} error /><AuthNotice message={notice} />
      <AuthButton label={busy ? 'Please wait…' : reset ? 'Reset password' : 'Verify email & continue'} busy={busy} disabled={expired} onPress={() => run(false)} />
      <AuthButton label={cooldown ? `Resend code in ${cooldown}s` : 'Resend code'} secondary disabled={busy || cooldown > 0} onPress={() => run(true)} />
      <AuthNotice message="Check your spam folder too. Keep this code private." />
    </>}
  </AuthFormLayout>;
}
