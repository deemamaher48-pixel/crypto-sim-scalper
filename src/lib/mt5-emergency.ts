/** Emergency stop blocks new entries only; protective actions (close, partial, BE, TP) still reach MT5. */
export function deliverableInEmergency(action: string, emergencyStop: boolean): boolean {
  return !emergencyStop || (action !== "BUY" && action !== "SELL");
}
