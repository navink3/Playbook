import { ConnectionScreen } from '../../../features/connections/screens';

export const metadata = { title: 'Connected app' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function ConnectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ connectionId: string }>;
  searchParams: SearchParams;
}) {
  const { connectionId } = await params;
  return <ConnectionScreen connectionId={connectionId} searchParams={searchParams} />;
}
