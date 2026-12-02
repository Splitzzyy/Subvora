import { router } from 'expo-router';
import { useRef, useState } from 'react';
import type { TextInput } from 'react-native';
import { authApi, errorMessage } from '@/api';
import * as haptics from '@/lib/haptics';
import { isEmailAddress, passwordChecks } from '@/lib/logic';
import { requestReminderPermission } from '@/lib/reminders';
import { useSession } from '@/lib/session';
import { Banner, Button, PasswordRules, TextField } from '@/ui';
import { AuthScaffold } from '@/ui/layout';

const EMAIL_ERROR = 'Enter an email address like name@example.com.';
const PASSWORD_ERROR = 'Your password needs everything on the list below.'; // pragma: allowlist secret
const MISMATCH = 'Passwords do not match.';

export default function Register() {
  const { signIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Each problem under the field that has to change, as soon as it is known - not in a banner
  // above the form after a round trip.
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const passwordField = useRef<TextInput>(null);
  const confirmField = useRef<TextInput>(null);

  const register = async () => {
    setError(null);
    const problems = {
      email: isEmailAddress(email) ? null : EMAIL_ERROR,
      password: passwordChecks(password).every((c) => c.met) ? null : PASSWORD_ERROR,
      confirm: password === confirm ? null : MISMATCH,
    };
    setEmailError(problems.email);
    setPasswordError(problems.password);
    setConfirmError(problems.confirm);
    if (problems.email || problems.password || problems.confirm) {
      haptics.reject();
      return;
    }
    setBusy(true);
    try {
      await authApi.register(email.trim(), password);
      // Register answers 202 whether or not the address was taken, so it cannot be used to probe
      // for accounts. The login is what tells the two apart for whoever holds the password.
      try {
        await signIn(await authApi.login(email.trim(), password));
        haptics.confirm();
        // Same moment as after login: signed in, so the reminder offer makes sense.
        void requestReminderPermission();
        return;
      } catch {
        setError('Please log in to continue.');
      }
    } catch (e) {
      setError(errorMessage(e));
    }
    haptics.reject();
    setBusy(false);
  };

  return (
    <AuthScaffold title="Create account" subtitle="Track subscriptions, see your burn rate, never miss a renewal.">
      {error ? <Banner tone="error" text={error} actionLabel={error === 'Please log in to continue.' ? 'Sign in' : undefined} onAction={() => router.back()} /> : null}
      <TextField label="Email" value={email} onChangeText={(v) => { setEmail(v); setEmailError(null); }} autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" keyboardType="email-address"
        error={emailError} onBlur={() => { if (email.trim() && !isEmailAddress(email)) setEmailError(EMAIL_ERROR); }}
        returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordField.current?.focus()} />
      <TextField ref={passwordField} label="Password" value={password} onChangeText={(v) => { setPassword(v); setPasswordError(null); setConfirmError(null); }} secure autoComplete="new-password"
        error={passwordError} returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => confirmField.current?.focus()} />
      <PasswordRules password={password} />
      <TextField ref={confirmField} label="Confirm password" value={confirm} onChangeText={(v) => { setConfirm(v); setConfirmError(null); }} secure autoComplete="new-password"
        error={confirmError} onBlur={() => { if (confirm && confirm !== password) setConfirmError(MISMATCH); }}
        returnKeyType="go" onSubmitEditing={() => { if (!busy && email.trim() && password && confirm) void register(); }} />
      <Button label="Create account" size="lg" onPress={register} loading={busy} disabled={!email.trim() || !password || !confirm} />
      <Button label="I already have an account" variant="text" onPress={() => router.back()} />
    </AuthScaffold>
  );
}
