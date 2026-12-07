DO $migration$
DECLARE definition text;
BEGIN
 SELECT pg_get_functiondef('public.mt5_validate_command()'::regprocedure) INTO definition;
 IF position('NEW.lot <> 0.01' in definition) = 0 THEN RAISE EXCEPTION 'Expected silver lot guard not found'; END IF;
 definition := replace(definition, 'NEW.lot <> 0.01', 'NEW.lot NOT IN (0.01, 0.02)');
 definition := replace(definition, 'silver requires enabled control and 0.01 lot', 'silver requires enabled control and 0.01 or 0.02 lot');
 EXECUTE definition;
END $migration$;

-- Exercise the actual trigger, rolling each candidate back before it is visible to delivery.
DO $tests$
DECLARE size numeric; accepted boolean;
BEGIN
 IF NOT (SELECT silver_enabled FROM public.mt5_control WHERE id=1) THEN RAISE EXCEPTION 'Silver must be enabled for acceptance checks'; END IF;
 FOREACH size IN ARRAY ARRAY[0.01,0.02,0.03]::numeric[] LOOP
  accepted := false;
  BEGIN
   INSERT INTO public.mt5_commands(action,symbol,lot,sl,tp,comment,expires_at) VALUES('BUY','XAGUSD',size,1,2,'validation rollback test',now()-interval '1 minute');
   RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='rollback accepted test';
  EXCEPTION
   WHEN SQLSTATE 'P0002' THEN accepted := true;
   WHEN raise_exception THEN
    IF SQLERRM <> 'silver requires enabled control and 0.01 or 0.02 lot' THEN RAISE; END IF;
  END;
  IF accepted <> (size IN (0.01,0.02)) THEN RAISE EXCEPTION 'Unexpected silver acceptance for %', size; END IF;
 END LOOP;
END $tests$;