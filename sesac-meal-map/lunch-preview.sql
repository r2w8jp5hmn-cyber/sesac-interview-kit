-- Read-only analysis template for an eventual opt-in deployment.
-- This branch writes only to localStorage. Do not point this preview at production Neon.
-- Keep the same anonymous page_view / map_click schema when comparing both UIs.
-- Only browser-visible time since ready is included in active_ms. A click is not proof of a meal.
WITH views AS (
  SELECT session_id, min(created_at) AS opened,
         meta->>'version' AS variant, meta->>'device' AS device
  FROM events
  WHERE event_name='page_view' AND session_id<>''
    AND meta ? 'active_ms' AND meta ? 'version'
    AND EXTRACT(ISODOW FROM created_at AT TIME ZONE 'Asia/Seoul') BETWEEN 1 AND 5
    AND (created_at AT TIME ZONE 'Asia/Seoul')::time >= TIME '11:30'
    AND (created_at AT TIME ZONE 'Asia/Seoul')::time < TIME '13:00'
  GROUP BY session_id,meta->>'version',meta->>'device'
), sessions AS (
  SELECT v.*, (SELECT min((e.meta->>'active_ms')::bigint)/1000.0
      FROM events e WHERE e.session_id=v.session_id AND e.event_name='map_click'
      AND e.meta->>'version'=v.variant AND e.meta->>'active_ms' ~ '^[0-9]{1,12}$'
      AND e.created_at BETWEEN v.opened AND v.opened+interval '30 minutes') AS first_route_s
  FROM views v WHERE opened < now()-interval '30 minutes'
)
SELECT variant,device,count(*) AS sessions,count(first_route_s) AS routed,
       round(100.0*count(first_route_s)/count(*),1) AS route_pct,
       percentile_cont(0.5) WITHIN GROUP(ORDER BY first_route_s) AS median_visible_seconds
FROM sessions GROUP BY variant,device;
