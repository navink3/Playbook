import { ChangeRequestsScreen } from '../../../../features/collaboration/change-requests-screen';

export const metadata = { title: 'Change requests' };

export default async function ChangeRequestsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <ChangeRequestsScreen id={(await params).id} searchParams={searchParams} />;
}
