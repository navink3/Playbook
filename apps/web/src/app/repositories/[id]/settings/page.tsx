import { SettingsScreen } from '../../../../features/repository/settings-screen';

export const metadata = { title: 'Repository settings' };

export default async function RepositorySettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <SettingsScreen id={(await params).id} />;
}
