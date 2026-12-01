/** Monetary values come from MT5 in account currency, never an assumed contract size. */
export type BrokerInstrument = {
  tick_size: number;
  tick_value_loss: number;
  volume_min: number;
  volume_step: number;
  digits: number;
};
export const SILVER_LOT = 0.01;
export function validInstrument(value: unknown): value is BrokerInstrument {
  if (!value || typeof value !== "object") return false;
  const v = value as BrokerInstrument;
  return (
    [v.tick_size, v.tick_value_loss, v.volume_min, v.volume_step].every(
      (n) => Number.isFinite(n) && n > 0,
    ) &&
    Number.isInteger(v.digits) &&
    v.digits >= 0 &&
    v.digits <= 8
  );
}
export function silverSizing(balance: number, stopDistance: number, instrument: unknown) {
  if (
    !validInstrument(instrument) ||
    !Number.isFinite(balance) ||
    balance <= 0 ||
    !Number.isFinite(stopDistance) ||
    stopDistance <= 0
  )
    return null;
  const units = SILVER_LOT / instrument.volume_step;
  if (SILVER_LOT < instrument.volume_min || Math.abs(units - Math.round(units)) > 1e-8) return null;
  const riskUsd = (stopDistance / instrument.tick_size) * instrument.tick_value_loss * SILVER_LOT;
  if (!Number.isFinite(riskUsd) || riskUsd <= 0) return null; // owner: balance never blocks
  return { lot: SILVER_LOT, riskUsd };
}
