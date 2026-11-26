import { ReviewsScreen } from '../../../../features/reviews/screens';

export const metadata = { title: 'Reviews' };

export default function ReviewsPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <ReviewsScreen {...props} />;
}
