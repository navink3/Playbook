import { SignUpScreen } from '../../features/identity/screens';

export const metadata = { title: 'Create your account' };

export default function SignUpPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <SignUpScreen {...props} />;
}
