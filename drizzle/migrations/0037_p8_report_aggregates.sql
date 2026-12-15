CREATE FUNCTION public.p8_report_stats(p_from timestamptz, p_to timestamptz) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
WITH confirmed AS (
 SELECT DISTINCT ON (coalesce(s.broker_ticket,c.ticket,(c.result->>'ticket')::bigint)) s.strategy,s.side,s.planned_risk_usd,l.profit AS pnl,
 (s.resolved_at >= '2026-12-24T00:00:00Z'::timestamptz AND s.resolved_at < '2027-01-03T00:00:00Z'::timestamptz) AS holiday
 FROM brain_signals s JOIN mt5_commands c ON c.id=s.command_id
 JOIN p8_monitor_settings cfg ON cfg.id=1
 JOIN LATERAL (SELECT profit FROM mt5_trade_pnl WHERE ticket=coalesce(s.broker_ticket,c.ticket,(c.result->>'ticket')::bigint) ORDER BY updated_at DESC LIMIT 1) l ON true
 WHERE cfg.activated_at IS NOT NULL AND s.created_at>=cfg.activated_at AND s.execution_mode='live' AND s.type<>'news'
 AND s.strategy IN ('swing','momentum','scalp') AND c.status='executed' AND c.action IN ('BUY','SELL') AND c.comment LIKE 'brain%'
 AND s.resolved_at>=greatest(p_from,cfg.activated_at) AND s.resolved_at<p_to AND s.outcome IS DISTINCT FROM 'rejected'
 ORDER BY coalesce(s.broker_ticket,c.ticket,(c.result->>'ticket')::bigint),s.created_at DESC
), totals AS (
 SELECT holiday,jsonb_build_object('count',count(*),'wins',count(*) FILTER(WHERE pnl>0),'net',coalesce(sum(pnl),0),'avg_r',avg(pnl/nullif(planned_risk_usd,0)) FILTER(WHERE planned_risk_usd>0),'r_count',count(*) FILTER(WHERE planned_risk_usd>0),'gross_win',coalesce(sum(pnl) FILTER(WHERE pnl>0),0),'gross_loss',coalesce(-sum(pnl) FILTER(WHERE pnl<0),0)) AS stats FROM confirmed GROUP BY holiday
), groups AS (
 SELECT coalesce(strategy,'all') strategy,coalesce(side,'all') side,jsonb_build_object('count',count(*),'wins',count(*) FILTER(WHERE pnl>0),'net',coalesce(sum(pnl),0),'avg_r',avg(pnl/nullif(planned_risk_usd,0)) FILTER(WHERE planned_risk_usd>0),'r_count',count(*) FILTER(WHERE planned_risk_usd>0),'gross_win',coalesce(sum(pnl) FILTER(WHERE pnl>0),0),'gross_loss',coalesce(-sum(pnl) FILTER(WHERE pnl<0),0)) AS stats FROM confirmed WHERE NOT holiday GROUP BY GROUPING SETS ((strategy),(side))
), rejects AS (
 SELECT r.reason,count(*) count FROM brain_rejections r JOIN p8_monitor_settings cfg ON cfg.id=1 WHERE r.created_at>=greatest(p_from,cfg.activated_at) AND r.created_at<p_to AND cfg.activated_at IS NOT NULL GROUP BY r.reason
), zero AS (SELECT jsonb_build_object('count',0,'wins',0,'net',0,'avg_r',NULL,'r_count',0,'gross_win',0,'gross_loss',0) stats)
SELECT jsonb_build_object('regular',coalesce((SELECT stats FROM totals WHERE NOT holiday),(SELECT stats FROM zero)), 'holiday',coalesce((SELECT stats FROM totals WHERE holiday),(SELECT stats FROM zero)), 'groups',coalesce((SELECT jsonb_agg(to_jsonb(g) ORDER BY strategy,side) FROM groups g),'[]'::jsonb),'rejections',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY reason) FROM rejects r),'[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.p8_report_stats(timestamptz,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.p8_report_stats(timestamptz,timestamptz) TO service_role;
CREATE INDEX p8_signals_report_idx ON public.brain_signals(resolved_at,created_at) WHERE execution_mode='live';
CREATE INDEX p8_ledger_ticket_idx ON public.mt5_trade_pnl(ticket,updated_at DESC);