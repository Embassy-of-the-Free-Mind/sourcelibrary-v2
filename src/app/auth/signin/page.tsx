import SignInForm from '@/components/auth/SignInForm';
import { passkeySignInProp } from '@/lib/passkey-flag';

export default function SignInPage() {
  // Undefined with PASSKEY_MODE off, so the form is rendered exactly as before (#1763).
  return <SignInForm locale="en" passkey={passkeySignInProp()} />;
}
