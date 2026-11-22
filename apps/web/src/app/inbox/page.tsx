import { InboxScreen } from '../../features/notifications/screens';

export const metadata = { title: 'Inbox' };

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <InboxScreen searchParams={await searchParams} />;
}
