import { PortfoliosScreen } from '../../../features/identity/screens';
import { MetricSharingSection } from '../../../features/portfolio/sharing-section';

export const metadata = { title: 'Portfolios' };

export default function PortfoliosPage() {
  return (
    <>
      <PortfoliosScreen />
      <MetricSharingSection />
    </>
  );
}
