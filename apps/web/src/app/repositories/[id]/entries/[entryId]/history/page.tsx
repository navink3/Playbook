import { EntryHistoryScreen } from '../../../../../../features/history/screens';

export const metadata = { title: 'Entry history' };

export default function EntryHistoryPage(props: {
  params: Promise<{ id: string; entryId: string }>;
}) {
  return <EntryHistoryScreen {...props} />;
}
