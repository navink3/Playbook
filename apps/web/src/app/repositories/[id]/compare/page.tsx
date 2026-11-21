import { CompareScreen } from '../../../../features/history/screens';

export const metadata = { title: 'Compare' };

export default function ComparePage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <CompareScreen {...props} />;
}
