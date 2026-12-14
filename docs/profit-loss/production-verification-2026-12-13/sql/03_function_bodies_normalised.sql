select coalesce(jsonb_agg(jsonb_build_object('sig', p.oid::regprocedure::text, 'md5', md5(replace(p.prosrc, chr(13), ''))) order by 1), '[]') v
from pg_proc p where p.pronamespace = 'finance'::regnamespace and p.proname like 'pnl\_%'
