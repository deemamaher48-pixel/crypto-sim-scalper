CREATE OR REPLACE FUNCTION public.mt5_validate_command()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE c public.mt5_control;
BEGIN
 SELECT * INTO c FROM public.mt5_control WHERE id=1;
 IF NEW.action NOT IN ('BUY','SELL','CLOSE','CLOSE_PARTIAL','BREAKEVEN','SET_TP') THEN RAISE EXCEPTION 'invalid action %', NEW.action; END IF;
 IF NEW.symbol NOT IN ('XAUUSD','XAGUSD') OR (NEW.symbol='XAUUSD' AND NOT (NEW.symbol=ANY(c.allowed_symbols))) THEN RAISE EXCEPTION 'symbol % not allowed', NEW.symbol; END IF;
 IF NEW.action IN ('BUY','SELL') THEN
  IF NEW.lot IS NULL OR NEW.lot <= 0 OR NEW.lot > c.max_lot THEN RAISE EXCEPTION 'invalid entry lot'; END IF;
  IF NEW.symbol='XAGUSD' AND (NOT c.silver_enabled OR NEW.lot NOT IN (0.01, 0.02)) THEN RAISE EXCEPTION 'silver requires enabled control and 0.01 or 0.02 lot'; END IF;
  IF NEW.sl IS NULL OR NEW.sl <= 0 THEN RAISE EXCEPTION 'stop loss is mandatory'; END IF;
 END IF;
 IF NEW.action='CLOSE_PARTIAL' AND (NEW.lot IS NULL OR NEW.lot <= 0 OR NEW.lot > c.max_lot) THEN RAISE EXCEPTION 'invalid partial lot'; END IF;
 IF NEW.action IN ('CLOSE','CLOSE_PARTIAL','BREAKEVEN','SET_TP') AND NEW.ticket IS NULL THEN RAISE EXCEPTION 'ticket required'; END IF;
 IF NEW.action='SET_TP' AND (NEW.tp IS NULL OR NEW.tp <= 0) THEN RAISE EXCEPTION 'take profit is mandatory for SET_TP'; END IF;
 NEW.status := 'pending'; RETURN NEW;
END $function$;