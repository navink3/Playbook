import { AuditLogScreen } from '../../../features/audit/screen';

export const metadata = { title: 'Audit log' };

export default function AuditLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <AuditLogScreen searchParams={searchParams} />;
}
