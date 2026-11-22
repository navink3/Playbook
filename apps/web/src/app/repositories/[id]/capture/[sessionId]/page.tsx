import { ReviewScreen } from '../../../../../features/authoring/screens';

export const metadata = { title: 'Review what was captured' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function CaptureReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; sessionId: string }>;
  searchParams: SearchParams;
}) {
  const { id, sessionId } = await params;
  return <ReviewScreen id={id} sessionId={sessionId} searchParams={searchParams} />;
}
