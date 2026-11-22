import { CaptureScreen } from '../../../../features/authoring/screens';

export const metadata = { title: 'Capture your expertise' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function CapturePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: SearchParams;
}) {
  return <CaptureScreen id={(await params).id} searchParams={searchParams} />;
}
