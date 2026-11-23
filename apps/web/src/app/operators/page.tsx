import { OperatorsScreen } from '../../features/operators/screens';

export const metadata = { title: 'Operator console' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function OperatorsPage({ searchParams }: { searchParams: SearchParams }) {
  return <OperatorsScreen searchParams={searchParams} />;
}
