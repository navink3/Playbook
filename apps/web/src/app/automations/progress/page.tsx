import { ProgressScreen } from '../../../features/automations/progress';

export const metadata = { title: 'Progress' };

export default function ProgressPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <ProgressScreen searchParams={searchParams} />;
}
