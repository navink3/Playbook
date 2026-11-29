import { TERMS } from '@playbook/contracts';
import { AdaptScreen } from '../../../../features/adaptation/screen';

export const metadata = { title: TERMS.adaptation.label };

export default async function AdaptPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <AdaptScreen id={(await params).id} searchParams={searchParams} />;
}
