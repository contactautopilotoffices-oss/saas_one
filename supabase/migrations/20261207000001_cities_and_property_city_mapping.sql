-- Migration: 20261207000001_cities_and_property_city_mapping.sql
-- Description: Create cities master table and link properties.city / properties.city_id

CREATE TABLE IF NOT EXISTS public.cities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT cities_name_unique UNIQUE (name)
);

CREATE INDEX IF NOT EXISTS idx_cities_name_lower ON public.cities (LOWER(name));

ALTER TABLE public.cities ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'cities' AND policyname = 'cities_select_authenticated'
    ) THEN
        CREATE POLICY cities_select_authenticated ON public.cities
            FOR SELECT TO authenticated USING (true);
    END IF;
END $$;

-- Seed standard cities
INSERT INTO public.cities (name)
VALUES
    ('Ahmedabad'),
    ('Bangalore'),
    ('Chennai'),
    ('Delhi'),
    ('Gurgaon'),
    ('Hyderabad'),
    ('Indore'),
    ('Kolkata'),
    ('Mumbai'),
    ('Navi Mumbai'),
    ('Noida'),
    ('Pune'),
    ('Thane')
ON CONFLICT (name) DO NOTHING;

-- Ensure properties has city and city_id columns
ALTER TABLE public.properties
    ADD COLUMN IF NOT EXISTS city TEXT,
    ADD COLUMN IF NOT EXISTS city_id UUID REFERENCES public.cities(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_properties_city_id ON public.properties(city_id);

-- Backfill cities from any existing properties.city values
INSERT INTO public.cities (name)
SELECT DISTINCT TRIM(city)
FROM public.properties
WHERE city IS NOT NULL AND TRIM(city) <> ''
ON CONFLICT (name) DO NOTHING;

-- Backfill properties.city_id from properties.city
UPDATE public.properties p
SET city_id = c.id
FROM public.cities c
WHERE p.city IS NOT NULL
  AND LOWER(TRIM(p.city)) = LOWER(TRIM(c.name))
  AND (p.city_id IS NULL OR p.city_id <> c.id);
