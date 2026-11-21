import { SignInScreen } from '../../features/identity/screens';

export const metadata = { title: 'Sign in' };

export default function SignInPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <SignInScreen {...props} />;
}
