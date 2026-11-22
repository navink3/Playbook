import { ChangeRequestScreen } from '../../../../../features/collaboration/change-request-screen';

export const metadata = { title: 'Change request' };

export default async function ChangeRequestPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; number: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, number } = await params;
  return <ChangeRequestScreen id={id} number={number} searchParams={searchParams} />;
}
