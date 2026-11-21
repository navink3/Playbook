import { EntryScreen } from '../../../../../features/repository/entry-screen';

export const metadata = { title: 'Entry' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function EntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; entryId: string }>;
  searchParams: SearchParams;
}) {
  const { id, entryId } = await params;
  return <EntryScreen id={id} entryId={entryId} searchParams={searchParams} />;
}
