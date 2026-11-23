import { RunScreen } from '../../../../../features/automations/screens';

export const metadata = { title: 'Run' };

export default async function RunPage({
  params,
  searchParams,
}: {
  params: Promise<{ automationId: string; runId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { automationId, runId } = await params;
  return <RunScreen automationId={automationId} runId={runId} searchParams={searchParams} />;
}
