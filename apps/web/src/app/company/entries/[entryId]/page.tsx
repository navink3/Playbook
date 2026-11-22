import { BrainEntryScreen } from '../../../../features/brain/screens';

export const metadata = { title: 'Company entry' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function BrainEntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ entryId: string }>;
  searchParams: SearchParams;
}) {
  const { entryId } = await params;
  return <BrainEntryScreen entryId={entryId} searchParams={searchParams} />;
}
