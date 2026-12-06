-- 0009 — What a room has inside it, and what the whole PG offers.
--  * rooms.amenities: things in that room (geyser, wardrobe, TV…), from a fixed list;
--    AC, attached bathroom and balcony stay their own yes/no columns as before.
--  * rooms.notes: anything else about the room, in the owner's words (up to 200 characters).
--  * properties.facilities: things the PG gives everyone (laundry, Wi-Fi, meals…), from a fixed list;
--    properties.facilities_note: anything else (up to 300 characters).
-- The lists are checked here as well as in the app, so a wrong value can never be stored.
-- Existing rooms and PGs start with none, nothing is changed for them.

ALTER TABLE rooms
  ADD COLUMN amenities TEXT[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(amenities) <= 20
    AND amenities <@ ARRAY['geyser', 'wardrobe', 'study_table', 'tv', 'fridge', 'cooler', 'window',
                           'kitchenette']::TEXT[]
  ),
  ADD COLUMN notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 200);

ALTER TABLE properties
  ADD COLUMN facilities TEXT[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(facilities) <= 30
    AND facilities <@ ARRAY['wifi', 'laundry', 'washing_machine', 'meals', 'housekeeping',
                            'power_backup', 'ro_water', 'hot_water', 'cctv', 'security',
                            'bike_parking', 'car_parking', 'lift', 'gym', 'common_tv',
                            'common_fridge', 'study_area', 'iron']::TEXT[]
  ),
  ADD COLUMN facilities_note TEXT NOT NULL DEFAULT '' CHECK (length(facilities_note) <= 300);
