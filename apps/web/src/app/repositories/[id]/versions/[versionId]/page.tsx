import { VersionScreen } from '../../../../../features/history/screens';

export const metadata = { title: 'Version' };

export default function VersionPage(props: { params: Promise<{ id: string; versionId: string }> }) {
  return <VersionScreen {...props} />;
}
