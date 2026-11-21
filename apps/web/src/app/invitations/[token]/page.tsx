import { InvitationScreen } from '../../../features/identity/screens';

export const metadata = { title: 'Join organisation' };

export default function InvitationPage(props: { params: Promise<{ token: string }> }) {
  return <InvitationScreen {...props} />;
}
