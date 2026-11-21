import { RepositoryHomeScreen } from '../../../features/repository/screens';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function RepositoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: SearchParams;
}) {
  return <RepositoryHomeScreen id={(await params).id} searchParams={searchParams} />;
}
