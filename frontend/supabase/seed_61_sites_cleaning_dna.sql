-- SolarAssist One-Time Idempotent Seed: 61 Sites & Location Groups Cleaning DNA
-- Requires migration 0038_adaptive_cleaning_scheduler.sql to be applied first.
--
-- Updates ONLY operational metadata on:
--   - public.cleaning_locations (corridor_tag, estimated_wash_mins, estimated_duration_days, required_technicians, cleaning_cycle_days)
--   - public.sites (corridor_tag, estimated_wash_mins, cleaning_cycle_days)
--   - public.site_cleaning_rules (normal_interval_days, required_teams)
--
-- Does NOT touch public.cleaning_visits, public.cleaning_logs, or Demo Org rows.

BEGIN;

CREATE TEMP TABLE _cleaning_dna_seed (
  label                   text NOT NULL,
  patterns                text[] NOT NULL,
  exclude_patterns        text[] NOT NULL DEFAULT '{}',
  corridor_tag            text NOT NULL,
  estimated_wash_mins     integer NOT NULL,
  estimated_duration_days numeric(4,1) NOT NULL DEFAULT 1,
  normal_interval_days    integer NOT NULL,
  required_technicians    integer NOT NULL DEFAULT 2
) ON COMMIT DROP;

INSERT INTO _cleaning_dna_seed (
  label, patterns, exclude_patterns, corridor_tag,
  estimated_wash_mins, estimated_duration_days, normal_interval_days, required_technicians
) VALUES
  -- =========================================================================
  -- 1. Palava-Shilphata (14)
  -- =========================================================================
  ('Sophistica',      ARRAY['%sophistica%'],                      '{}', 'Palava-Shilphata', 420, 1.0, 10, 2),
  ('Magniferra',      ARRAY['%magniferra%', '%magnifera%'],       '{}', 'Palava-Shilphata', 150, 1.0, 15, 2),
  ('Maxima',          ARRAY['%maxima%'],                          '{}', 'Palava-Shilphata', 300, 1.0, 15, 2),
  ('Europa',          ARRAY['%europa%'],                          '{}', 'Palava-Shilphata', 420, 1.0, 10, 2),
  ('Platina',         ARRAY['%platina%'],                         '{}', 'Palava-Shilphata', 420, 1.0, 15, 2),
  ('Excellencia',     ARRAY['%excellencia%', '%excelencia%'],     '{}', 'Palava-Shilphata', 210, 1.0, 10, 2),
  ('Utopia',          ARRAY['%utopia%'],                          '{}', 'Palava-Shilphata', 210, 1.0, 15, 2),
  ('Riverview',       ARRAY['%riverview%', '%river view%'],       '{}', 'Palava-Shilphata', 420, 1.0, 15, 4),
  ('Casa Floria',     ARRAY['%casa floria%', '%casa florea%'],    '{}', 'Palava-Shilphata', 420, 1.0, 15, 2),
  ('MK Thakur',       ARRAY['%mk thakur%', '%m.k. thakur%', '%m k thakur%'], '{}', 'Palava-Shilphata', 420, 1.0, 15, 2),
  ('Dosti Jade',      ARRAY['%dosti jade%'],                      '{}', 'Palava-Shilphata', 420, 1.0, 15, 2),
  ('Majestica',       ARRAY['%majestica%'],                       '{}', 'Palava-Shilphata', 210, 1.0, 15, 2),
  ('Vencia',          ARRAY['%vencia%', '%venecia%'],             '{}', 'Palava-Shilphata', 210, 1.0, 15, 2),
  ('Crestia',         ARRAY['%crestia%'],                         '{}', 'Palava-Shilphata', 270, 1.0, 15, 2),

  -- =========================================================================
  -- 2. Taloja-MIDC (6)
  -- =========================================================================
  ('Omya',            ARRAY['%omya%'],                            '{}', 'Taloja-MIDC', 480, 6.0, 15, 4),
  ('Agies',           ARRAY['%agies%', '%aegis%'],                '{}', 'Taloja-MIDC', 210, 1.0, 10, 2),
  ('Synergy',         ARRAY['%synergy%'],                         '{}', 'Taloja-MIDC', 150, 1.0, 10, 2),
  ('Bhave',           ARRAY['%bhave%', '%bhhave%'],               '{}', 'Taloja-MIDC', 420, 1.0, 15, 2),
  ('Malani Marble',   ARRAY['%malani marble%', '%malani%'],       '{}', 'Taloja-MIDC',  65, 1.0, 15, 2),
  ('Sagar Vihar',     ARRAY['%sagar vihar%', '%sagarvihar%'],     '{}', 'Taloja-MIDC',  60, 1.0, 15, 2),

  -- =========================================================================
  -- 3. Panvel-Khandeshwar (14)
  -- =========================================================================
  ('Patwardhan',      ARRAY['%patwardhan%'],                      '{}', 'Panvel-Khandeshwar', 210, 1.0, 10, 2),
  ('Banthiya',        ARRAY['%banthiya%', '%bhanthiya%'],         '{}', 'Panvel-Khandeshwar', 210, 1.0, 15, 2),
  ('Tulsi Pooja',     ARRAY['%tulsi pooja%', '%tulsi puja%'],     '{}', 'Panvel-Khandeshwar', 210, 1.0, 15, 2),
  ('Shreeyash',       ARRAY['%shreeyash%', '%shreyash%'],         '{}', 'Panvel-Khandeshwar',  60, 1.0, 15, 2),
  ('CKT Panvel / 50', ARRAY['%ckt panvel%', '%ckt 50%', '%ckt50%'], ARRAY['%ckt 150%', '%ckt150%', '%ckt 30%'], 'Panvel-Khandeshwar', 270, 1.0, 15, 2),
  ('Manitej',         ARRAY['%manitej%'],                         '{}', 'Panvel-Khandeshwar',  90, 1.0, 15, 2),
  ('Suvarn Pushp',    ARRAY['%suvarn pushp%', '%suvarna pushp%', '%suvarnapushp%'], '{}', 'Panvel-Khandeshwar', 150, 1.0, 15, 2),
  ('Omkar Arcade',    ARRAY['%omkar arcade%'],                    '{}', 'Panvel-Khandeshwar',  60, 1.0, 15, 2),
  ('Deep City',       ARRAY['%deep city%'],                       '{}', 'Panvel-Khandeshwar',  60, 1.0, 15, 2),
  ('Ajay Kat',        ARRAY['%ajay kat%'],                        '{}', 'Panvel-Khandeshwar',  60, 1.0, 15, 2),
  ('CKT 150',         ARRAY['%ckt 150%', '%ckt150%'],             '{}', 'Panvel-Khandeshwar', 420, 1.0, 15, 2),
  ('Tulsi Prerna',    ARRAY['%tulsi prerna%'],                    '{}', 'Panvel-Khandeshwar', 420, 1.0, 15, 2),
  ('Bhagwati',        ARRAY['%bhagwati%'],                        '{}', 'Panvel-Khandeshwar', 420, 1.0, 15, 2),
  ('Dharti Utsav',    ARRAY['%dharti utsav%'],                    '{}', 'Panvel-Khandeshwar',  60, 1.0, 15, 2),

  -- =========================================================================
  -- 4. Sion-Panvel-Highway (11)
  -- =========================================================================
  ('Regency Kharghar', ARRAY['%regency%'],                        '{}', 'Sion-Panvel-Highway', 300, 2.0, 10, 2),
  ('Suyash Height',    ARRAY['%suyash height%', '%suyash%'],      '{}', 'Sion-Panvel-Highway', 150, 1.0, 15, 2),
  ('Anupam',           ARRAY['%anupam%', '%anoopam%'],            '{}', 'Sion-Panvel-Highway', 150, 1.0, 15, 2),
  ('Minakshi',         ARRAY['%minakshi%', '%meenakshi%'],        '{}', 'Sion-Panvel-Highway',  60, 1.0, 15, 2),
  ('Sanjay Kadam',     ARRAY['%sanjay kadam%'],                   '{}', 'Sion-Panvel-Highway',  45, 1.0, 15, 2),
  ('Mata Vaishnavi',   ARRAY['%mata vaishnavi%', '%vaishnavi%'],  '{}', 'Sion-Panvel-Highway',  90, 1.0, 15, 2),
  ('Nageshwar Dham',   ARRAY['%nageshwar dham%', '%nageshwar%'],  '{}', 'Sion-Panvel-Highway',  90, 1.0, 15, 2),
  ('Sidhi Height',     ARRAY['%sidhi height%', '%siddhi height%'], '{}', 'Sion-Panvel-Highway', 150, 1.0, 15, 2),
  ('Keshav Kunj',      ARRAY['%keshav kunj%'],                    '{}', 'Sion-Panvel-Highway', 210, 1.0, 10, 2),
  ('Yoganand',         ARRAY['%yoganand%'],                       '{}', 'Sion-Panvel-Highway', 150, 1.0, 15, 2),
  ('Bapu Sadan',       ARRAY['%bapu sadan%', '%baba sadan%'],     '{}', 'Sion-Panvel-Highway',  60, 1.0, 15, 2),

  -- =========================================================================
  -- 5. Thane & Mumbai Suburbs (6)
  -- =========================================================================
  ('Vijay Vatika',     ARRAY['%vijay vatika%'],                   '{}', 'Thane',          150, 1.0, 15, 2),
  ('Maithi Anand',     ARRAY['%maithi anand%', '%maithili anand%', '%maitri anand%'], '{}', 'Thane', 150, 1.0, 15, 2),
  ('Manavsthal',       ARRAY['%manavastal%', '%manavsthal%'],     '{}', 'Mumbai-Suburbs', 420, 1.0, 10, 2),
  ('Madhupuri',        ARRAY['%madhupuri%'],                      '{}', 'Mumbai-Suburbs', 300, 1.0, 15, 2),
  ('Richmond',         ARRAY['%richmond%'],                       '{}', 'Mumbai-Suburbs', 300, 1.0, 10, 2),
  ('Ramdev',           ARRAY['%ramdev%'],                         '{}', 'Mumbai-Suburbs', 420, 1.0, 15, 2),

  -- =========================================================================
  -- 6. Alibaug (3)
  -- =========================================================================
  ('Poynad',           ARRAY['%poynad%'],                         '{}', 'Alibaug', 300, 1.0, 15, 2),
  ('Alibaug Office',   ARRAY['%alibaug%'],                        '{}', 'Alibaug',  90, 1.0, 15, 2),
  ('Agarwal',          ARRAY['%agarwal%', '%agrwal%'],            '{}', 'Alibaug',  60, 1.0, 15, 2),

  -- =========================================================================
  -- 7. Pune-PCMC (7)
  -- =========================================================================
  ('Sapphire Park',    ARRAY['%sapphire park%'],                  ARRAY['%sapphire park 2%', '%sapphire%phase 2%', '%sapphire% 2%'], 'Pune-PCMC', 420, 1.0, 10, 2),
  ('Sapphire Park 2',  ARRAY['%sapphire park 2%', '%sapphire%phase 2%', '%sapphire% 2%'], '{}', 'Pune-PCMC', 150, 1.0, 10, 2),
  ('Skyway Sereno',    ARRAY['%skyway sereno%', '%sereno%'],      '{}', 'Pune-PCMC', 420, 1.0, 10, 2),
  ('Green Groves',     ARRAY['%green groves%', '%green grove%'],  '{}', 'Pune-PCMC', 420, 2.0, 15, 2),
  ('Ratnesh',          ARRAY['%ratnesh%'],                        '{}', 'Pune-PCMC', 480, 2.0, 15, 2),
  ('Alcove Society',   ARRAY['%alcove%'],                         '{}', 'Pune-PCMC', 420, 2.0, 15, 2),
  ('Madhukosh',        ARRAY['%madhukosh%'],                      '{}', 'Pune-PCMC', 420, 1.0, 15, 2);

-- ---------------------------------------------------------------------------
-- STEP 1: Update matching public.cleaning_locations (Site Groups)
-- ---------------------------------------------------------------------------
UPDATE public.cleaning_locations cl
SET
  corridor_tag            = seed.corridor_tag,
  estimated_wash_mins     = seed.estimated_wash_mins,
  estimated_duration_days = seed.estimated_duration_days,
  required_technicians    = seed.required_technicians,
  cleaning_cycle_days     = seed.normal_interval_days,
  updated_at              = now()
FROM _cleaning_dna_seed seed
WHERE cl.org_id IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
  AND cl.name ILIKE ANY (seed.patterns)
  AND (cardinality(seed.exclude_patterns) = 0 OR NOT (cl.name ILIKE ANY (seed.exclude_patterns)));

-- ---------------------------------------------------------------------------
-- STEP 2: Update matching public.sites (direct name match OR member of matched group)
-- ---------------------------------------------------------------------------
WITH matched_sites AS (
  SELECT DISTINCT ON (s.id)
    s.id AS site_id,
    seed.corridor_tag,
    seed.estimated_wash_mins,
    seed.normal_interval_days,
    seed.required_technicians
  FROM public.sites s
  LEFT JOIN public.cleaning_locations cl ON cl.id = s.cleaning_location_id
  JOIN _cleaning_dna_seed seed
    ON (
      (s.name ILIKE ANY (seed.patterns) AND (cardinality(seed.exclude_patterns) = 0 OR NOT (s.name ILIKE ANY (seed.exclude_patterns))))
      OR (
        cl.id IS NOT NULL
        AND cl.name ILIKE ANY (seed.patterns)
        AND (cardinality(seed.exclude_patterns) = 0 OR NOT (cl.name ILIKE ANY (seed.exclude_patterns)))
      )
    )
  WHERE s.org_id IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
  ORDER BY
    s.id,
    -- Prefer direct site-name match over parent group match if both match
    CASE WHEN s.name ILIKE ANY (seed.patterns) THEN 0 ELSE 1 END
)
UPDATE public.sites s
SET
  corridor_tag        = ms.corridor_tag,
  estimated_wash_mins = ms.estimated_wash_mins,
  cleaning_cycle_days = ms.normal_interval_days
FROM matched_sites ms
WHERE s.id = ms.site_id;

-- ---------------------------------------------------------------------------
-- STEP 3: Upsert site_cleaning_rules.normal_interval_days & required_teams
-- ---------------------------------------------------------------------------
WITH matched_sites AS (
  SELECT DISTINCT ON (s.id)
    s.id AS site_id,
    seed.estimated_wash_mins,
    seed.normal_interval_days,
    GREATEST(1, CEIL(seed.required_technicians / 2.0)::int) AS required_teams
  FROM public.sites s
  LEFT JOIN public.cleaning_locations cl ON cl.id = s.cleaning_location_id
  JOIN _cleaning_dna_seed seed
    ON (
      (s.name ILIKE ANY (seed.patterns) AND (cardinality(seed.exclude_patterns) = 0 OR NOT (s.name ILIKE ANY (seed.exclude_patterns))))
      OR (
        cl.id IS NOT NULL
        AND cl.name ILIKE ANY (seed.patterns)
        AND (cardinality(seed.exclude_patterns) = 0 OR NOT (cl.name ILIKE ANY (seed.exclude_patterns)))
      )
    )
  WHERE s.org_id IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
  ORDER BY
    s.id,
    CASE WHEN s.name ILIKE ANY (seed.patterns) THEN 0 ELSE 1 END
)
INSERT INTO public.site_cleaning_rules (
  site_id,
  is_configured,
  is_override,
  normal_interval_days,
  monsoon_interval_days,
  estimated_cleaning_mins,
  required_teams,
  updated_at
)
SELECT
  ms.site_id,
  true,
  true,
  ms.normal_interval_days,
  GREATEST(ms.normal_interval_days, 30),
  ms.estimated_wash_mins,
  ms.required_teams,
  now()
FROM matched_sites ms
ON CONFLICT (site_id) DO UPDATE
SET
  is_configured           = true,
  normal_interval_days    = EXCLUDED.normal_interval_days,
  required_teams          = EXCLUDED.required_teams,
  updated_at              = now();

COMMIT;

-- ===========================================================================
-- VERIFICATION QUERY: Review every updated Location Group & Site
-- ===========================================================================
SELECT
  'GROUP' AS entity_type,
  cl.name AS entity_name,
  cl.corridor_tag,
  cl.estimated_wash_mins,
  cl.estimated_duration_days,
  cl.required_technicians,
  cl.cleaning_cycle_days AS normal_interval_days
FROM public.cleaning_locations cl
WHERE cl.org_id IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
  AND cl.corridor_tag IS NOT NULL

UNION ALL

SELECT
  'SITE' AS entity_type,
  s.name AS entity_name,
  s.corridor_tag,
  s.estimated_wash_mins,
  COALESCE(cl.estimated_duration_days, 1.0) AS estimated_duration_days,
  COALESCE(cl.required_technicians, GREATEST(2, COALESCE(r.required_teams, 1) * 2)) AS required_technicians,
  COALESCE(r.normal_interval_days, s.cleaning_cycle_days) AS normal_interval_days
FROM public.sites s
LEFT JOIN public.cleaning_locations cl ON cl.id = s.cleaning_location_id
LEFT JOIN public.site_cleaning_rules r ON r.site_id = s.id
WHERE s.org_id IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
  AND s.corridor_tag IS NOT NULL

ORDER BY corridor_tag, entity_type, entity_name;
