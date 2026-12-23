-- Lightweight full-deck progress counts and on-demand IDs for the Cards tab.
-- Does not send whole card rows or score JSON to the browser.
CREATE OR REPLACE FUNCTION public.get_cards_progress_counts(p_deck_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  WITH score_rows AS (
    SELECT
      COALESCE((s.scores_json->'jp_to_en'->>'pass')::numeric, 0) AS jp_pass,
      COALESCE((s.scores_json->'jp_to_en'->>'total')::numeric, 0) AS jp_total,
      COALESCE((s.scores_json->'jp_to_en'->>'percent')::numeric, 0) AS jp_percent,
      COALESCE((s.scores_json->'en_to_jp'->>'pass')::numeric, 0) AS en_pass,
      COALESCE((s.scores_json->'en_to_jp'->>'total')::numeric, 0) AS en_total,
      COALESCE((s.scores_json->'en_to_jp'->>'percent')::numeric, 0) AS en_percent
    FROM public.deck_cards dc
    JOIN public.decks d ON d.id = dc.deck_id AND d.user_id = auth.uid()
    LEFT JOIN public.user_scores s ON s.card_id = dc.card_id AND s.user_id = auth.uid()
    WHERE dc.deck_id = p_deck_id
  )
  SELECT jsonb_build_object(
    'mastered', count(*) FILTER (WHERE (jp_pass >= 5 AND jp_percent >= 70) OR (en_pass >= 5 AND en_percent >= 70)),
    'weakWords', count(*) FILTER (
      WHERE jp_total + en_total >= 10
        AND round(100 * (jp_pass + en_pass) / NULLIF(jp_total + en_total, 0)) < 30
    )
  ) FROM score_rows;
$$;

CREATE OR REPLACE FUNCTION public.get_cards_progress_ids(
  p_deck_id uuid, p_filter text, p_offset integer DEFAULT 0, p_limit integer DEFAULT 30
)
RETURNS TABLE(card_id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  WITH score_rows AS (
    SELECT dc.card_id, dc.added_at,
      COALESCE((s.scores_json->'jp_to_en'->>'pass')::numeric, 0) AS jp_pass,
      COALESCE((s.scores_json->'jp_to_en'->>'total')::numeric, 0) AS jp_total,
      COALESCE((s.scores_json->'jp_to_en'->>'percent')::numeric, 0) AS jp_percent,
      COALESCE((s.scores_json->'en_to_jp'->>'pass')::numeric, 0) AS en_pass,
      COALESCE((s.scores_json->'en_to_jp'->>'total')::numeric, 0) AS en_total,
      COALESCE((s.scores_json->'en_to_jp'->>'percent')::numeric, 0) AS en_percent
    FROM public.deck_cards dc
    JOIN public.decks d ON d.id = dc.deck_id AND d.user_id = auth.uid()
    LEFT JOIN public.user_scores s ON s.card_id = dc.card_id AND s.user_id = auth.uid()
    WHERE dc.deck_id = p_deck_id
  ), classified AS (
    SELECT *,
      CASE WHEN jp_total + en_total > 0
        THEN round(100 * (jp_pass + en_pass) / (jp_total + en_total)) ELSE 0 END AS accuracy
    FROM score_rows
  )
  SELECT r.card_id FROM classified r
  WHERE (p_filter = 'mastered' AND
          ((jp_pass >= 5 AND jp_percent >= 70) OR (en_pass >= 5 AND en_percent >= 70)))
     OR (p_filter = 'weakWords' AND
          jp_total + en_total >= 10 AND accuracy < 30)
  ORDER BY
    CASE WHEN p_filter = 'weakWords' THEN accuracy END ASC NULLS LAST,
    CASE WHEN p_filter = 'mastered' THEN accuracy END DESC NULLS LAST,
    added_at DESC NULLS LAST, card_id
  LIMIT LEAST(GREATEST(p_limit, 1), 30)
  OFFSET GREATEST(p_offset, 0);
$$;
REVOKE ALL ON FUNCTION public.get_cards_progress_counts(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_cards_progress_ids(uuid,text,integer,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_cards_progress_counts(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_cards_progress_ids(uuid,text,integer,integer) TO authenticated;
