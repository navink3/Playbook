import { PortfolioScreen } from '../../../features/portfolio/screens';

export const metadata = { title: 'Portfolio' };

export default async function PortfolioGroupPage({
  params,
}: {
  params: Promise<{ groupId: string }>;
}) {
  return <PortfolioScreen groupId={(await params).groupId} />;
}
