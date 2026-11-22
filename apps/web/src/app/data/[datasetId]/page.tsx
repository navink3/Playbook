import { DatasetScreen } from '../../../features/brain/data-screens';

export const metadata = { title: 'Dataset' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function DatasetPage({
  params,
  searchParams,
}: {
  params: Promise<{ datasetId: string }>;
  searchParams: SearchParams;
}) {
  const { datasetId } = await params;
  return <DatasetScreen datasetId={datasetId} searchParams={searchParams} />;
}
