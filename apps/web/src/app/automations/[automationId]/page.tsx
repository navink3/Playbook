import { AutomationScreen } from '../../../features/automations/screens';

export const metadata = { title: 'Automation' };

export default async function AutomationPage({
  params,
  searchParams,
}: {
  params: Promise<{ automationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <AutomationScreen automationId={(await params).automationId} searchParams={searchParams} />
  );
}
