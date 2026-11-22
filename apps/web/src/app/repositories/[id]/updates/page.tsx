import { UpdatesScreen } from '../../../../features/collaboration/updates-screen';

export const metadata = { title: 'Updates from source' };

export default async function UpdatesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <UpdatesScreen id={(await params).id} searchParams={searchParams} />;
}
