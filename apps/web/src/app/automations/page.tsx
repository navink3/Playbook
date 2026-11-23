import { AutomationsScreen } from '../../features/automations/screens';

export const metadata = { title: 'Automations' };

export default function AutomationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <AutomationsScreen searchParams={searchParams} />;
}
