import { ResetPasswordScreen } from '../../features/identity/screens';

export const metadata = { title: 'Reset password' };

export default function ResetPasswordPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <ResetPasswordScreen {...props} />;
}
