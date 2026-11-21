import { HistoryScreen } from '../../../../features/history/screens';

export const metadata = { title: 'History' };

export default function HistoryPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <HistoryScreen {...props} />;
}
