CREATE TABLE public.news_calendar_cache (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  events jsonb,
  fetched_at timestamptz,
  tried_at timestamptz
);
GRANT ALL ON public.news_calendar_cache TO service_role;
ALTER TABLE public.news_calendar_cache ENABLE ROW LEVEL SECURITY;