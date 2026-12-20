import React, { useRef, useState } from 'react';
import AuthFormLayout from '../components/AuthFormLayout';
import { AuthField, AuthButton, AuthNotice } from '../components/AuthFields';
import { useAccessibility } from '../context/AccessibilityContext';
import { initApiUrl } from '../config/api';
import { requestEmailAuth } from '../services/emailAuth.mjs';

export default function ForgotPasswordScreen({ navigation, route }) {
  const [email, setEmail] = useState(route?.params?.email || ''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const pending = useRef(false), form = useRef(null);
  const { speak } = useAccessibility();
  const submit = async () => {
    if (pending.current) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError('Enter your registered email address.'); return; }
    pending.current = true; setBusy(true); setError('');
    try {
      const result = await requestEmailAuth(await initApiUrl(), 'forgot', { email: email.trim().toLowerCase() });
      if (result.error) { setError(result.error); speak(result.error); }
      else { speak('Check your email for a password reset code.'); navigation.navigate('ResetPassword', { challenge: result }); }
    } catch { setError('Unable to connect. Please try again.'); }
    finally { pending.current = false; setBusy(false); }
  };
  return <AuthFormLayout title="Forgot your password?" subtitle="Enter your registered email. We’ll send a code so you can choose a new app password." step="PASSWORD RECOVERY · STEP 1 OF 2" busy={busy} onBack={() => navigation.navigate('Login')} formRef={form}>
    <AuthField label="School email" formRef={form} value={email} onChangeText={setEmail} editable={!busy} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" placeholder="you@dnsc.edu.ph" onSubmitEditing={submit} />
    <AuthNotice message={error} error />
    <AuthButton label={busy ? 'Sending code…' : 'Send reset code'} busy={busy} onPress={submit} />
    <AuthNotice message="This recovers your Lost & Found password. Your school Google account password is managed by Google." />
  </AuthFormLayout>;
}
