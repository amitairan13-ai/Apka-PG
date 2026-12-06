-- 0012 — Phone numbers from any country for tenants, their guardian and emergency contact, and
-- visitors (foreign students and workers). Indian numbers keep the strict rule (+91, then 6–9 and
-- nine more digits); others are stored in international form: + and 7 to 15 digits.
-- Owner and staff sign-in numbers stay Indian. Owners and staff may add a second number.

ALTER TABLE tenants
  DROP CONSTRAINT tenants_mobile_check,
  DROP CONSTRAINT tenants_guardian_mobile_check,
  DROP CONSTRAINT tenants_emergency_mobile_check,
  ADD CONSTRAINT tenants_mobile_check CHECK (
    mobile ~ '^\+91[6-9][0-9]{9}$' OR (mobile ~ '^\+[1-9][0-9]{6,14}$' AND mobile !~ '^\+91')),
  ADD CONSTRAINT tenants_guardian_mobile_check CHECK (
    guardian_mobile ~ '^\+91[6-9][0-9]{9}$'
    OR (guardian_mobile ~ '^\+[1-9][0-9]{6,14}$' AND guardian_mobile !~ '^\+91')),
  ADD CONSTRAINT tenants_emergency_mobile_check CHECK (
    emergency_mobile ~ '^\+91[6-9][0-9]{9}$'
    OR (emergency_mobile ~ '^\+[1-9][0-9]{6,14}$' AND emergency_mobile !~ '^\+91'));

ALTER TABLE visitors
  DROP CONSTRAINT visitors_mobile_check,
  ADD CONSTRAINT visitors_mobile_check CHECK (
    mobile ~ '^\+91[6-9][0-9]{9}$' OR (mobile ~ '^\+[1-9][0-9]{6,14}$' AND mobile !~ '^\+91'));

-- A second number for owners and staff: for calling them, never for signing in.
ALTER TABLE users
  ADD COLUMN alt_mobile TEXT CHECK (
    (alt_mobile ~ '^\+91[6-9][0-9]{9}$' OR (alt_mobile ~ '^\+[1-9][0-9]{6,14}$' AND alt_mobile !~ '^\+91'))
    AND alt_mobile <> mobile);
