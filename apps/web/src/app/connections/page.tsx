import { ConnectionsScreen } from '../../features/connections/screens';

export const metadata = { title: 'Connected apps' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function ConnectionsPage({ searchParams }: { searchParams: SearchParams }) {
  return <ConnectionsScreen searchParams={searchParams} />;
}
