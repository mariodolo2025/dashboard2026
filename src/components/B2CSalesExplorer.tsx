// =============================================================================
// B2C Sales Explorer — type a SKU (or several), see what they did on Shopify
// =============================================================================
// The question this answers used to require reasoning about which table held
// what: AIM 2026 mixes wholesale with component usage, the E-commerce tab is
// store-wide. Here the unit of analysis is a SKU on one channel, over a window
// you choose. The body lives in B2CSalesPanel so the Web Upgrade tab can open
// the same thing as a dialog for the product row you clicked.
//
// The window is the app-wide one when the page passes it (2-Dec-2026): picking
// a range here moves it everywhere, and "Last month" on the front page opens
// here as last month. The Web Upgrade dialog keeps its own window.

import { B2CSalesPanel, useB2CExplorerState } from '@/components/B2CSalesPanel';
import { datesAsStoreRange, storeRangeAsDates } from '@/lib/storeDate';

interface Props {
  dateRange?: { from?: Date; to?: Date };
  setDateRange?: (r: { from: Date; to: Date }) => void;
}

export function B2CSalesExplorer({ dateRange, setDateRange }: Props = {}) {
  const { state, patch } = useB2CExplorerState();
  const shared = setDateRange ? datesAsStoreRange(dateRange) : null;

  return (
    <B2CSalesPanel
      skus={state.skus}
      onSkusChange={(skus) => patch({ skus })}
      from={shared?.from ?? state.from}
      to={shared?.to ?? state.to}
      onRangeChange={(from, to) => (shared && setDateRange ? setDateRange(storeRangeAsDates({ from, to })) : patch({ from, to }))}
      granularity={state.granularity}
      onGranularityChange={(granularity) => patch({ granularity })}
      metric={state.metric}
      onMetricChange={(metric) => patch({ metric })}
      showTrend={state.showTrend}
      onShowTrendChange={(showTrend) => patch({ showTrend })}
    />
  );
}

export default B2CSalesExplorer;
