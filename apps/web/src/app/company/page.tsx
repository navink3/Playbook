import { BrainScreen } from '../../features/brain/screens';

export const metadata = { title: 'Company Brain' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function BrainPage({ searchParams }: { searchParams: SearchParams }) {
  return <BrainScreen searchParams={searchParams} />;
}
