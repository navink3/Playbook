import { DraftScreen } from '../../../../../features/repository/draft-screen';

export const metadata = { title: 'Draft' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function DraftPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; draftId: string }>;
  searchParams: SearchParams;
}) {
  const { id, draftId } = await params;
  return <DraftScreen id={id} draftId={draftId} searchParams={searchParams} />;
}
