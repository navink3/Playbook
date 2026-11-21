import { ReleasesScreen } from '../../../../features/history/screens';

export const metadata = { title: 'Releases' };

export default function ReleasesPage(props: { params: Promise<{ id: string }> }) {
  return <ReleasesScreen {...props} />;
}
