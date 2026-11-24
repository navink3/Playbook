import { VerifyEmailScreen } from '../../features/identity/screens';

export const metadata = { title: 'Confirm your email address' };

export default function VerifyEmailPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <VerifyEmailScreen {...props} />;
}
