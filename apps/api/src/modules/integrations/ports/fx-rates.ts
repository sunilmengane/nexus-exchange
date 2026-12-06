// story: P5-02 · rule 9 · 06 §2.1 · The FX rate port: the provider's executable rate Rp and the
// display feed's mid-market rate M for a currency pair, each with the time it was fetched. Rates are
// decimal strings (rule 1). A missing rate is null; the quote service decides what that means
// (BR-FX-07: no quote without Rp, the fallback formula without M).
export interface FxRate {
  readonly rate: string;
  readonly fetchedAt: Date;
}

export interface FxRates {
  readonly provider: FxRate | null;
  readonly mid: FxRate | null;
}

export interface FxRatePort {
  rates(pair: { readonly from: string; readonly to: string }): Promise<FxRates>;
}
