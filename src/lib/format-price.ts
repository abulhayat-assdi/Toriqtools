/** Formats a numeric amount for display: 630 -> "৳630", 1250.5 -> "৳1,250.5". */
export function formatPrice(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `৳${safe.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}
