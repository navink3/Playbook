import { ContributeScreen } from '../../../../features/collaboration/contribute-screen';

export const metadata = { title: 'Contribute' };

export default async function ContributePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <ContributeScreen id={(await params).id} searchParams={searchParams} />;
}
