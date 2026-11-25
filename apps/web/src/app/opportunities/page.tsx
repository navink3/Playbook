import { OpportunitiesScreen } from '../../features/opportunities/screens';

export const metadata = { title: 'Opportunities' };

export default function OpportunitiesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <OpportunitiesScreen searchParams={searchParams} />;
}
