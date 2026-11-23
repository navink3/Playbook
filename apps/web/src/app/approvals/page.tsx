import { ApprovalsScreen } from '../../features/automations/screens';

export const metadata = { title: 'Approvals' };

export default function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <ApprovalsScreen searchParams={searchParams} />;
}
